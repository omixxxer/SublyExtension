import type { Period, Subscription } from './types'

const PERIOD_MONTHS: Record<Period, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 }

export function periodMonths(period: Period): number {
  return PERIOD_MONTHS[period] ?? 12
}

export function monthlyEquivalent(s: Subscription): number {
  return Number.isFinite(s.price) ? s.price / periodMonths(s.period) : 0
}

export function annualCost(s: Subscription): number {
  return monthlyEquivalent(s) * 12
}

/** Local calendar day as YYYY-MM-DD (toISOString would give the UTC day). */
export function formatYmdLocal(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, '0')
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function parseYmd(ymd: string): { year: number; month: number; day: number } | null {
  const [year, month, day] = String(ymd).split('-').map(Number)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

/** YYYY-MM-DD as local midnight (new Date(ymd) would be UTC midnight, i.e. the day before in America). */
export function parseYmdLocal(ymd: string): Date | null {
  const p = parseYmd(ymd)
  return p ? dateInMonth(p.year, p.month - 1, p.day) : null
}

/** That day of the month, or the month's last day when it is shorter. `month` may overflow. */
function dateInMonth(year: number, month: number, day: number): Date {
  const lastDay = new Date(year, month + 1, 0).getDate()
  return new Date(year, month, Math.min(day, lastDay))
}

/**
 * Charges of a subscription from the first one on or after `from`, in order and without end.
 * Each is computed from the start date, so Jan 31 gives Feb 28, Mar 31, Apr 30…
 * `n` is 0 for the start date itself.
 */
function* chargesFrom(startDate: string, period: Period, from: Date): Generator<{ n: number; date: Date }> {
  const start = parseYmd(startDate)
  if (!start) return
  const step = periodMonths(period)
  const fromDay = startOfDay(from).getTime()
  const monthsBetween = (from.getFullYear() - start.year) * 12 + from.getMonth() - (start.month - 1)

  for (let n = Math.max(0, Math.floor(monthsBetween / step)); ; n += 1) {
    const date = dateInMonth(start.year, start.month - 1 + n * step, start.day)
    if (date.getTime() >= fromDay) yield { n, date }
  }
}

/**
 * Next renewal, counting one due today. The start date is the sign-up, not a renewal, so on
 * that day this returns the following one; a start date still to come is returned as is.
 * Returns `from` when the start date is invalid.
 */
export function nextRenewalDate(startDate: string, period: Period, from = new Date()): Date {
  const today = startOfDay(from).getTime()
  for (const { n, date } of chargesFrom(startDate, period, from)) {
    if (n > 0 || date.getTime() > today) return date
  }
  return from
}

/** Every charge from day `from` to day `to`, both included. Unlike renewals, includes the start date. */
export function chargesInRange(startDate: string, period: Period, from: Date, to: Date): Date[] {
  const dates: Date[] = []
  for (const { date } of chargesFrom(startDate, period, from)) {
    if (date.getTime() > to.getTime()) break
    dates.push(date)
  }
  return dates
}

/**
 * iCalendar rule producing the same dates as chargesInRange. A plain monthly rule skips the
 * months that lack the 29th, 30th or 31st, so those need the last matching day spelled out.
 */
export function recurrenceRule(startDate: string, period: Period): string {
  const start = parseYmd(startDate)
  const day = start?.day ?? 1

  if (period === 'annual') {
    return start?.month === 2 && day >= 29
      ? 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1'
      : 'RRULE:FREQ=YEARLY'
  }

  const step = periodMonths(period)
  const base = step === 1 ? 'RRULE:FREQ=MONTHLY' : `RRULE:FREQ=MONTHLY;INTERVAL=${step}`
  if (day === 31) return `${base};BYMONTHDAY=-1`
  if (day === 30) return `${base};BYMONTHDAY=28,29,30;BYSETPOS=-1`
  if (day === 29) return `${base};BYMONTHDAY=28,29;BYSETPOS=-1`
  return base
}
