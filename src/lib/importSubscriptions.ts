import { createId } from './storage'
import { MAJOR_CURRENCIES, type Period, type Subscription } from './types'

const PERIODS: Period[] = ['monthly', 'quarterly', 'semiannual', 'annual']

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** YYYY-MM-DD that exists in the calendar (rejects e.g. 2026-02-30). */
function isRealYmd(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

function parseReminder(v: any): Subscription['reminder'] {
  if (!v || typeof v !== 'object') return undefined
  const days = Number(v.daysBefore ?? 1)
  return {
    enabled: Boolean(v.enabled),
    daysBefore: Number.isFinite(days) ? Math.max(0, Math.min(365, Math.trunc(days))) : 1,
    method: v.method === 'email' ? 'email' : 'popup',
  }
}

function parseCalendar(v: any): Subscription['calendar'] {
  const calendarId = text(v?.calendarId)
  const eventId = text(v?.eventId)
  if (!calendarId || !eventId) return undefined
  return { calendarId, eventId, syncedAt: text(v.syncedAt) || undefined }
}

function parseSubscription(input: any): Subscription | null {
  const name = text(input?.name)
  const price = typeof input?.price === 'string' && !input.price.trim() ? NaN : Number(input?.price ?? NaN)
  const currency = text(input?.currency).toUpperCase()
  const startDate = text(input?.startDate)

  if (!name || !Number.isFinite(price) || price < 0) return null
  if (!PERIODS.includes(input.period) || !isRealYmd(startDate)) return null
  // Never relabel an unsupported currency: the amount would be wrong.
  if (!MAJOR_CURRENCIES.some(c => c.code === currency)) return null

  const categories = Array.from(new Set(
    [...(Array.isArray(input.categories) ? input.categories : []), input.category].map(text).filter(Boolean),
  ))

  return {
    id: text(input.id) || createId(),
    name,
    categories: categories.length ? categories : undefined,
    category: categories[0],
    price,
    currency,
    period: input.period,
    startDate,
    reminder: parseReminder(input.reminder),
    calendar: parseCalendar(input.calendar),
  }
}

/** Validates an exported JSON array. `skipped` counts entries that can't be imported faithfully. */
export function parseImportedSubscriptions(json: string): { items: Subscription[]; skipped: number } {
  const parsed: unknown = JSON.parse(json)
  if (!Array.isArray(parsed)) throw new Error('Invalid structure')
  const items = parsed.map(parseSubscription).filter((s): s is Subscription => s !== null)
  return { items, skipped: parsed.length - items.length }
}

/** Imported entries replace those with the same id; the rest are appended. */
export function mergeImported(existing: Subscription[], imported: Subscription[]): Subscription[] {
  const byId = new Map(existing.map(s => [s.id, s]))
  for (const s of imported) {
    // Keep the current event link if the file has none, or the next sync would duplicate it.
    byId.set(s.id, { ...s, calendar: s.calendar ?? byId.get(s.id)?.calendar })
  }
  return Array.from(byId.values())
}
