import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncSubscriptions, type CalendarSyncDeps } from './calendarSync'
import { DEFAULT_SETTINGS } from './storage'
import type { AppState, Subscription } from './types'

type FakeEvent = { id: string; summary: string; extendedProperties?: { private?: { sublyId?: string } } }

/** Minimal in-memory Google Calendar behind `fetch`. */
function fakeGoogle() {
  const calendars = new Map<string, { summary: string; events: Map<string, FakeEvent> }>()
  let nextId = 0
  const google = {
    calendars,
    /** Runs before each request; may return a status to fail with. */
    intercept: undefined as undefined | ((method: string, path: string) => number | void),
    addCalendar(id: string) {
      calendars.set(id, { summary: 'Subly Subscriptions', events: new Map() })
    },
    names: (id = 'cal') => [...calendars.get(id)!.events.values()].map(e => e.summary).sort(),
    fetch: async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const path = decodeURIComponent(input.replace('https://www.googleapis.com/calendar/v3', '')).split('?')[0]
      const reply = (body: unknown, status = 200) =>
        new Response(status === 204 ? null : JSON.stringify(body), { status })
      await Promise.resolve()
      const failure = google.intercept?.(method, path)
      if (failure) return reply({}, failure)

      if (path === '/users/me/calendarList') {
        return reply({ items: [...calendars].map(([id, c]) => ({ id, summary: c.summary })) })
      }
      if (path === '/calendars') {
        const id = `cal${++nextId}`
        google.addCalendar(id)
        return reply({ id })
      }
      const [, calendarId, eventId] = path.match(/^\/calendars\/([^/]+)\/events(?:\/(.+))?$/)!
      const events = calendars.get(calendarId)?.events
      if (!events) return reply({}, 404)
      if (method === 'POST') {
        const event = { ...JSON.parse(String(init.body)), id: `ev${++nextId}` }
        events.set(event.id, event)
        return reply(event)
      }
      if (!eventId) return reply({ items: [...events.values()] })
      const event = events.get(eventId)
      if (!event) return reply({}, method === 'DELETE' ? 410 : 404)
      if (method === 'DELETE') {
        events.delete(eventId)
        return reply(null, 204)
      }
      Object.assign(event, JSON.parse(String(init.body)))
      return reply(event)
    },
  }
  return google
}

function sub(id: string, extra: Partial<Subscription> = {}): Subscription {
  return { id, name: id.toUpperCase(), price: 10, currency: 'EUR', period: 'monthly', startDate: '2026-01-05', ...extra }
}

function setup(subscriptions: Subscription[], calendarId: string | undefined = 'cal') {
  let state: AppState = {
    subscriptions,
    settings: { ...DEFAULT_SETTINGS, calendarSubscriptionsCalendarId: calendarId },
  }
  const deps: CalendarSyncDeps = {
    getState: () => state,
    updateSubscription: (id, update) => {
      state = { ...state, subscriptions: state.subscriptions.map(s => (s.id === id ? update(s) : s)) }
    },
    updateSettings: (patch) => {
      state = { ...state, settings: { ...state.settings, ...patch } }
    },
    describeEvent: s => ({ summary: s.name, description: '' }),
    interactive: false,
  }
  return {
    deps,
    get: (id: string) => state.subscriptions.find(s => s.id === id),
    getState: () => state,
    setState: (update: (s: AppState) => AppState) => { state = update(state) },
    sync: () => syncSubscriptions(state.subscriptions.map(s => s.id), deps),
  }
}

let google: ReturnType<typeof fakeGoogle>

beforeEach(() => {
  google = fakeGoogle()
  google.addCalendar('cal')
  vi.stubGlobal('fetch', google.fetch)
  vi.stubGlobal('chrome', {
    runtime: {},
    identity: {
      getAuthToken: (_: unknown, cb: (token: string) => void) => cb('token'),
      removeCachedAuthToken: (_: unknown, cb: () => void) => cb(),
    },
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('syncSubscriptions()', () => {
  it('links every subscription and does not duplicate on the next run', async () => {
    const app = setup(['a', 'b', 'c', 'd'].map(id => sub(id)))
    expect(await app.sync()).toMatchObject({ ok: 4, fail: 0 })
    expect(app.getState().subscriptions.every(s => s.calendar?.eventId)).toBe(true)

    await app.sync()
    expect(google.names()).toEqual(['A', 'B', 'C', 'D'])
  })

  it('does not duplicate when two syncs start at once', async () => {
    const app = setup([sub('a'), sub('b')])
    await Promise.all([app.sync(), app.sync()])
    expect(google.names()).toEqual(['A', 'B'])
  })

  it('does not bring back a subscription deleted during the sync, nor leave its event', async () => {
    const app = setup([sub('a'), sub('b')])
    google.intercept = (method) => {
      if (method === 'POST') app.setState(s => ({ ...s, subscriptions: s.subscriptions.filter(x => x.id !== 'a') }))
    }
    expect(await app.sync()).toMatchObject({ ok: 1, fail: 0 })
    expect(app.get('a')).toBeUndefined()
    expect(google.names()).toEqual(['B'])
  })

  it('keeps edits made during the sync', async () => {
    const app = setup([sub('a')])
    google.intercept = (method) => {
      if (method === 'POST') app.deps.updateSubscription('a', s => ({ ...s, price: 99 }))
    }
    await app.sync()
    expect(app.get('a')).toMatchObject({ price: 99, calendar: { calendarId: 'cal' } })
  })

  it.each([500, 429, 403])('keeps the link and creates nothing when Google answers %i', async (status) => {
    const app = setup([sub('a')])
    await app.sync()
    const eventId = app.get('a')!.calendar!.eventId

    google.intercept = method => (method === 'PATCH' ? status : undefined)
    expect(await app.sync()).toMatchObject({ ok: 0, fail: 1 })
    expect(app.get('a')!.calendar).toMatchObject({ eventId, lastError: expect.any(String) })

    google.intercept = undefined
    await app.sync()
    expect(google.names()).toEqual(['A'])
    expect(app.get('a')!.calendar!.lastError).toBeUndefined()
  })

  it('recreates an event the user deleted in Calendar', async () => {
    const app = setup([sub('a')])
    await app.sync()
    google.calendars.get('cal')!.events.clear()
    expect(await app.sync()).toMatchObject({ ok: 1, recreated: 1 })
    expect(google.names()).toEqual(['A'])
  })

  it('creates a new calendar when the dedicated one was deleted', async () => {
    const app = setup([sub('a'), sub('b')])
    await app.sync()
    google.calendars.clear()
    expect(await app.sync()).toMatchObject({ ok: 2, fail: 0 })
    expect(google.calendars.size).toBe(1)
    expect(google.names(app.getState().settings.calendarSubscriptionsCalendarId)).toEqual(['A', 'B'])
  })

  it('reuses events from older versions whose link was lost', async () => {
    const events = google.calendars.get('cal')!.events
    events.set('old', { id: 'old', summary: 'A' })
    const app = setup([sub('a')])
    await app.sync()
    expect(app.get('a')!.calendar!.eventId).toBe('old')
    expect(google.names()).toEqual(['A'])
  })

  it('repeats an event on the 31st at the end of shorter months too', async () => {
    const app = setup([sub('a', { startDate: '2026-01-31' })])
    await app.sync()
    const [event] = google.calendars.get('cal')!.events.values()
    expect(event).toMatchObject({ recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=-1'] })
  })

  it('gives two subscriptions with the same name an event each', async () => {
    const app = setup([sub('a', { name: 'Same' }), sub('b', { name: 'Same' })])
    await app.sync()
    await app.sync()
    expect(google.names()).toEqual(['Same', 'Same'])
    expect(app.get('a')!.calendar!.eventId).not.toBe(app.get('b')!.calendar!.eventId)
  })

  it('moves an event from another calendar without leaving a copy', async () => {
    google.addCalendar('primary')
    google.calendars.get('primary')!.events.set('p1', { id: 'p1', summary: 'A' })
    const app = setup([sub('a', { calendar: { calendarId: 'primary', eventId: 'p1' } })])
    await app.sync()
    expect(google.names('primary')).toEqual([])
    expect(google.names()).toEqual(['A'])
  })

  it('reports every subscription as failed when access is denied, asking only once', async () => {
    const getAuthToken = vi.fn((_: unknown, cb: (token?: string) => void) => cb(undefined))
    ;(globalThis as any).chrome.identity.getAuthToken = getAuthToken
    const app = setup([sub('a'), sub('b')])
    expect(await app.sync()).toMatchObject({ ok: 0, fail: 2 })
    expect(getAuthToken).toHaveBeenCalledTimes(1)
  })
})
