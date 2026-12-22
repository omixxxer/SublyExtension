import { getAuthToken } from './chromeAuth'
import {
  deleteCalendarEvent,
  ensureSubscriptionsCalendar,
  isMissingError,
  listCalendarEvents,
  upsertRecurringAllDayEvent,
  type CalendarEventSummary,
  type GoogleCalendarEventLink,
} from './googleCalendar'
import { logger } from './logger'
import { formatYmdLocal, nextRenewalDate, recurrenceRule } from './renewals'
import type { AppSettings, AppState, Subscription } from './types'

export type CalendarSyncDeps = {
  /** Must return the latest state, not a render snapshot: it is re-read after every request. */
  getState: () => AppState
  /** Applies a change to one subscription; must do nothing if it no longer exists. */
  updateSubscription: (id: string, update: (s: Subscription) => Subscription) => void
  updateSettings: (patch: Partial<AppSettings>) => void
  describeEvent: (s: Subscription) => { summary: string; description: string }
  interactive: boolean
}

export type CalendarSyncResult = {
  ok: number
  fail: number
  /** Subscriptions whose linked event was gone from Calendar and had to be created again. */
  recreated: number
  firstError: string | null
}

export type CalendarSyncProgress = { ok: number; fail: number; total: number }

/** Events already in a calendar, fetched at most once per run. */
type RunContext = { events: Map<string, Promise<CalendarEventSummary[]>> }

const LOCK_NAME = 'subly:calendar-sync'
let queue: Promise<unknown> = Promise.resolve()

/** Only one sync at a time (also across open panels), so two runs can't create the same event. */
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(LOCK_NAME, task) as Promise<T>
  }
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

function reminderFor(s: Subscription, settings: AppSettings) {
  const custom = s.reminder?.enabled ? s.reminder : undefined
  const days = Number(custom ? custom.daysBefore ?? 1 : settings.calendarReminderDaysBefore ?? 1)
  const method = custom ? custom.method : settings.calendarReminderMethod
  return {
    reminderMinutes: Math.max(0, Math.trunc(days)) * 24 * 60,
    reminderMethod: method === 'email' ? ('email' as const) : ('popup' as const),
  }
}

/**
 * Finds an event Subly created earlier whose link was lost, so it is reused instead of duplicated.
 * Events from older versions carry no id, so those are matched by their exact title.
 */
async function findUnlinkedEvent(
  ctx: RunContext,
  deps: CalendarSyncDeps,
  s: Subscription,
  calendarId: string,
  summary: string,
  token: string,
): Promise<string | undefined> {
  let pending = ctx.events.get(calendarId)
  if (!pending) {
    pending = listCalendarEvents({ calendarId, token })
    ctx.events.set(calendarId, pending)
  }
  const events = await pending
  const byId = events.find(e => e.sublyId === s.id)
  if (byId) return byId.id

  const linked = new Set(deps.getState().subscriptions.map(x => x.calendar?.eventId).filter(Boolean))
  return events.find(e => !e.sublyId && e.summary === summary && !linked.has(e.id))?.id
}

async function pushEvent(
  ctx: RunContext,
  deps: CalendarSyncDeps,
  s: Subscription,
  calendarId: string,
  token: string,
): Promise<GoogleCalendarEventLink> {
  const { summary, description } = deps.describeEvent(s)
  const linkedId = s.calendar?.calendarId === calendarId ? s.calendar.eventId : undefined

  return await upsertRecurringAllDayEvent({
    calendarId,
    eventId: linkedId ?? await findUnlinkedEvent(ctx, deps, s, calendarId, summary, token),
    sublyId: s.id,
    summary,
    description,
    startDateYmd: formatYmdLocal(nextRenewalDate(s.startDate, s.period)),
    recurrence: recurrenceRule(s.startDate, s.period),
    ...reminderFor(s, deps.getState().settings),
    token,
  })
}

async function ensureCalendar(deps: CalendarSyncDeps, token: string): Promise<string> {
  const calendarId = await ensureSubscriptionsCalendar({ token })
  deps.updateSettings({ calendarSubscriptionsCalendarId: calendarId })
  return calendarId
}

async function syncOne(ctx: RunContext, deps: CalendarSyncDeps, id: string): Promise<'ok' | 'recreated' | 'gone'> {
  const token = await getAuthToken(deps.interactive)
  const calendarId = deps.getState().settings.calendarSubscriptionsCalendarId || await ensureCalendar(deps, token)

  const s = deps.getState().subscriptions.find(x => x.id === id)
  if (!s) return 'gone'
  const previous = s.calendar

  let link: GoogleCalendarEventLink
  try {
    link = await pushEvent(ctx, deps, s, calendarId, token)
  } catch (e) {
    // Only a calendar that no longer exists justifies starting over. Any other failure
    // (network, quota, server error) must keep the current link, or retries would duplicate.
    if (!isMissingError(e)) throw e
    link = await pushEvent(ctx, deps, s, await ensureCalendar(deps, token), token)
  }

  // Deleted while the request was in flight: don't bring it back, clean up its event.
  if (!deps.getState().subscriptions.some(x => x.id === id)) {
    await deleteCalendarEvent({ calendarId: link.calendarId, eventId: link.eventId, token })
    return 'gone'
  }

  // Merge into the current version, which may have been edited meanwhile.
  deps.updateSubscription(id, current => ({ ...current, calendar: link }))

  if (previous?.eventId && previous.calendarId !== link.calendarId) {
    // The event moved to the dedicated calendar; the new one exists, so drop the old one.
    try {
      await deleteCalendarEvent({ calendarId: previous.calendarId, eventId: previous.eventId, token })
    } catch (e) {
      logger.warn('Could not delete the event from its previous calendar', { context: 'calendarSync', error: e })
    }
    return 'ok'
  }

  return previous?.eventId && previous.eventId !== link.eventId ? 'recreated' : 'ok'
}

function recordError(deps: CalendarSyncDeps, id: string, message: string) {
  deps.updateSubscription(id, s => ({
    ...s,
    calendar: { ...(s.calendar ?? { calendarId: 'primary' }), lastError: message },
  }))
}

/** Creates or updates the Calendar event of each given subscription. Never throws. */
export function syncSubscriptions(
  ids: string[],
  deps: CalendarSyncDeps,
  onProgress?: (progress: CalendarSyncProgress) => void,
): Promise<CalendarSyncResult> {
  return runExclusive(async () => {
    const result: CalendarSyncResult = { ok: 0, fail: 0, recreated: 0, firstError: null }
    const report = () => onProgress?.({ ok: result.ok, fail: result.fail, total: ids.length })
    const fail = (id: string, e: unknown) => {
      const message = logger.getErrorMessage(e)
      result.fail += 1
      result.firstError ??= message
      recordError(deps, id, message)
    }

    report()

    // Ask for access once, instead of prompting again for every subscription.
    try {
      await getAuthToken(deps.interactive)
    } catch (e) {
      for (const id of ids) fail(id, e)
      report()
      return result
    }

    const ctx: RunContext = { events: new Map() }
    for (const id of ids) {
      try {
        const outcome = await syncOne(ctx, deps, id)
        if (outcome !== 'gone') result.ok += 1
        if (outcome === 'recreated') result.recreated += 1
      } catch (e) {
        fail(id, e)
      }
      report()
    }
    return result
  })
}
