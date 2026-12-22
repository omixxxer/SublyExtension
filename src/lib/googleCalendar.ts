import { getAuthToken, isExtension } from './chromeAuth'
import { formatYmdLocal } from './renewals'

/**
 * Custom error for Google Calendar API responses.
 * Captures HTTP status code to distinguish auth failures (401/403) from other errors.
 */
export class CalendarApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string = '',
  ) {
    super(message)
    this.name = 'CalendarApiError'
  }
}

export type GoogleCalendarEventLink = {
  calendarId: string
  eventId: string
  syncedAt: string
  lastError?: string
}

async function getCalendarAuthToken(interactive: boolean): Promise<string> {
  if (!isExtension()) throw new Error('Google Calendar sync requires Chrome Extension environment.')
  return await getAuthToken(interactive)
}

async function removeCachedToken(token: string): Promise<void> {
  if (!isExtension()) return
  await new Promise<void>((resolve) => {
    chrome.identity.removeCachedAuthToken({ token }, () => resolve())
  })
}

async function calendarApiRequest<T>(args: {
  token: string
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
}): Promise<T> {
  const url = `https://www.googleapis.com/calendar/v3${args.path}`
  const res = await fetch(url, {
    method: args.method,
    headers: {
      Authorization: `Bearer ${args.token}`,
      ...(args.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: args.body ? JSON.stringify(args.body) : undefined,
  })

  if (res.status === 204) return undefined as T

  const text = await res.text()
  if (!res.ok) {
    const msg = text || `${res.status} ${res.statusText}`
    throw new CalendarApiError(msg, res.status, text)
  }
  return (text ? (JSON.parse(text) as T) : (undefined as T))
}

function getHttpStatus(e: unknown): number | undefined {
  if (e instanceof CalendarApiError) return e.status
  if (!e || typeof e !== 'object') return undefined
  const s = (e as any).status
  return typeof s === 'number' ? s : undefined
}

function shouldPurgeToken(status: number | undefined): boolean {
  // 401/403 are the typical cases for invalid/expired token or missing consent.
  return status === 401 || status === 403
}

/** True when the calendar or event no longer exists (404), or was already deleted (410). */
export function isMissingError(e: unknown): boolean {
  const status = getHttpStatus(e)
  return status === 404 || status === 410
}

export type UpsertRecurringAllDayEventInput = {
  calendarId?: string
  eventId?: string
  // Subscription id stored in the event, so it can be found again if its link is lost.
  sublyId?: string
  summary: string
  description?: string
  startDateYmd: string // YYYY-MM-DD (local)
  recurrence: string // RRULE line; must include startDateYmd
  // Minutes before event start (all-day event start is local midnight).
  // When provided, Subly sets a popup reminder override for the event.
  reminderMinutes?: number
  reminderMethod?: 'popup' | 'email'
  token?: string
  interactive?: boolean
}

function clampReminderMinutes(v: number): number {
  // Google Calendar UI typically supports up to 4 weeks.
  const max = 40320
  if (!Number.isFinite(v)) return 0
  const i = Math.trunc(v)
  if (i < 0) return 0
  if (i > max) return max
  return i
}

/**
 * Create or update a recurring all-day event for a subscription.
 * Uses PATCH when `eventId` exists; creates a new event only when that one is gone.
 * Any other failure is thrown, because creating then would leave a duplicate.
 */
export async function upsertRecurringAllDayEvent(input: UpsertRecurringAllDayEventInput): Promise<GoogleCalendarEventLink> {
  const calendarId = input.calendarId ?? 'primary'
  const interactive = input.interactive ?? true
  let token = input.token

  if (!token) token = await getCalendarAuthToken(interactive)

  const [y, m, d] = input.startDateYmd.split('-').map(Number)
  const start = new Date(y, (m ?? 1) - 1, d ?? 1)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)

  const reminderMinutes = typeof input.reminderMinutes === 'number' ? clampReminderMinutes(input.reminderMinutes) : undefined
  const reminderMethod = input.reminderMethod === 'email' ? 'email' : 'popup'

  const body = {
    summary: input.summary,
    description: input.description,
    start: { date: input.startDateYmd },
    end: { date: formatYmdLocal(end) },
    recurrence: [input.recurrence],
    ...(input.sublyId ? { extendedProperties: { private: { sublyId: input.sublyId } } } : {}),
    ...(reminderMinutes === undefined
      ? {}
      : {
        reminders: reminderMinutes > 0
          ? { useDefault: false, overrides: [{ method: reminderMethod, minutes: reminderMinutes }] }
          : { useDefault: false, overrides: [] as { method: 'popup' | 'email'; minutes: number }[] },
      }),
  }

  try {
    if (input.eventId) {
      try {
        const updated = await calendarApiRequest<{ id: string; status?: string }>({
          token,
          method: 'PATCH',
          path: `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(input.eventId)}`,
          body,
        })
        // Google can still accept changes to a deleted event; it reports it as cancelled.
        if (updated.status !== 'cancelled') {
          return { calendarId, eventId: updated.id, syncedAt: new Date().toISOString() }
        }
      } catch (e) {
        if (!isMissingError(e)) throw e
      }
    }

    const created = await calendarApiRequest<{ id: string }>({
      token,
      method: 'POST',
      path: `/calendars/${encodeURIComponent(calendarId)}/events`,
      body,
    })
    return { calendarId, eventId: created.id, syncedAt: new Date().toISOString() }
  } catch (e) {
    const status = getHttpStatus(e)
    if (shouldPurgeToken(status)) {
      await removeCachedToken(token)
    }
    throw e
  }
}

/**
 * Delete a Calendar event by id. Treats an already deleted event as success.
 */
export async function deleteCalendarEvent(args: { calendarId?: string; eventId: string; token?: string; interactive?: boolean }): Promise<void> {
  const calendarId = args.calendarId ?? 'primary'
  const interactive = args.interactive ?? true
  const token = args.token ?? await getCalendarAuthToken(interactive)
  try {
    await calendarApiRequest<void>({
      token,
      method: 'DELETE',
      path: `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(args.eventId)}`,
    })
  } catch (e) {
    const status = getHttpStatus(e)
    if (isMissingError(e)) return
    if (shouldPurgeToken(status)) {
      await removeCachedToken(token)
    }
    throw e
  }
}

export type CalendarEventSummary = {
  id: string
  summary?: string
  sublyId?: string
}

type EventsListResponse = {
  nextPageToken?: string
  items?: Array<{
    id: string
    status?: string
    summary?: string
    recurringEventId?: string
    extendedProperties?: { private?: { sublyId?: string } }
  }>
}

/** List the (recurring) events of a calendar, without their individual occurrences. */
export async function listCalendarEvents(args: { calendarId: string; token: string }): Promise<CalendarEventSummary[]> {
  const events: CalendarEventSummary[] = []
  let pageToken: string | undefined
  try {
    do {
      const params = new URLSearchParams({
        maxResults: '2500',
        fields: 'nextPageToken,items(id,status,summary,recurringEventId,extendedProperties/private)',
      })
      if (pageToken) params.set('pageToken', pageToken)
      const page = await calendarApiRequest<EventsListResponse>({
        token: args.token,
        method: 'GET',
        path: `/calendars/${encodeURIComponent(args.calendarId)}/events?${params.toString()}`,
      })
      for (const e of page.items ?? []) {
        if (e.status === 'cancelled' || e.recurringEventId) continue
        events.push({ id: e.id, summary: e.summary, sublyId: e.extendedProperties?.private?.sublyId })
      }
      pageToken = page.nextPageToken
    } while (pageToken)
    return events
  } catch (e) {
    if (shouldPurgeToken(getHttpStatus(e))) await removeCachedToken(args.token)
    throw e
  }
}

type CalendarListItem = {
  id: string
  summary?: string
}

type CalendarListResponse = {
  items?: CalendarListItem[]
}

const SUBSCRIPTIONS_CALENDAR_SUMMARY = 'Subly Subscriptions'

/**
 * Ensure a dedicated calendar exists for subscription events and return its id.
 */
export async function ensureSubscriptionsCalendar(args?: { token?: string; interactive?: boolean; summary?: string }): Promise<string> {
  const interactive = args?.interactive ?? true
  const desiredSummary = String(args?.summary || SUBSCRIPTIONS_CALENDAR_SUMMARY).trim() || SUBSCRIPTIONS_CALENDAR_SUMMARY
  let token = args?.token
  if (!token) token = await getCalendarAuthToken(interactive)

  try {
    const list = await calendarApiRequest<CalendarListResponse>({
      token,
      method: 'GET',
      path: `/users/me/calendarList?minAccessRole=writer`,
    })

    const existing = (list.items ?? []).find(it => String(it.summary || '').trim().toLowerCase() === desiredSummary.toLowerCase())
    if (existing?.id) return existing.id

    const created = await calendarApiRequest<{ id: string }>({
      token,
      method: 'POST',
      path: `/calendars`,
      body: { summary: desiredSummary },
    })

    // Best-effort: ensure it appears in the user's calendar list.
    try {
      await calendarApiRequest<void>({
        token,
        method: 'POST',
        path: `/users/me/calendarList`,
        body: { id: created.id },
      })
    } catch {
      // Ignore; owned calendars typically appear automatically.
    }

    return created.id
  } catch (e) {
    // Only purge token if it's an auth error; other errors might be temporary.
    const status = getHttpStatus(e)
    if (shouldPurgeToken(status)) {
      await removeCachedToken(token)
    }
    throw e
  }
}

/**
 * Delete the dedicated subscriptions calendar by id. Treats 404 as success.
 */
export async function deleteSubscriptionsCalendar(args?: { calendarId?: string; token?: string; interactive?: boolean }): Promise<void> {
  const calendarId = String(args?.calendarId || '').trim()
  if (!calendarId) throw new Error('Missing calendar id')
  const interactive = args?.interactive ?? true
  let token = args?.token
  if (!token) token = await getCalendarAuthToken(interactive)

  try {
    await calendarApiRequest<void>({
      token,
      method: 'DELETE',
      path: `/calendars/${encodeURIComponent(calendarId)}`,
    })
  } catch (e) {
    const status = getHttpStatus(e)
    // If already gone, treat as success.
    if (status === 404) return
    if (shouldPurgeToken(status)) {
      await removeCachedToken(token)
    }
    throw e
  }
}
