import { describe, expect, it } from 'vitest'
import { mergeImported, parseImportedSubscriptions } from './importSubscriptions'
import type { Subscription } from './types'

const full: Subscription = {
  id: 'a',
  name: 'Netflix',
  categories: ['Streaming', 'Familia'],
  category: 'Streaming',
  price: 12.99,
  currency: 'EUR',
  period: 'monthly',
  startDate: '2026-01-31',
  reminder: { enabled: true, daysBefore: 7, method: 'email' },
  calendar: { calendarId: 'cal', eventId: 'ev1', syncedAt: '2026-01-01T00:00:00.000Z' },
}

const parse = (...items: unknown[]) => parseImportedSubscriptions(JSON.stringify(items))

describe('parseImportedSubscriptions()', () => {
  it('round-trips an exported subscription without losing anything', () => {
    expect(parse(full)).toEqual({ items: [full], skipped: 0 })
  })

  it('skips unsupported currencies instead of relabelling them', () => {
    expect(parse(full, { ...full, id: 'b', currency: 'SEK' })).toEqual({ items: [full], skipped: 1 })
  })

  it.each([
    ['impossible date', { startDate: '2026-02-30' }],
    ['negative price', { price: -1 }],
    ['missing price', { price: null }],
    ['empty price', { price: ' ' }],
    ['unknown period', { period: 'weekly' }],
    ['empty name', { name: ' ' }],
  ])('skips an entry with %s', (_, bad) => {
    expect(parse({ ...full, ...bad })).toEqual({ items: [], skipped: 1 })
  })

  it('survives junk entries and rejects other structures', () => {
    expect(parse(null, 3, 'x')).toEqual({ items: [], skipped: 3 })
    expect(() => parseImportedSubscriptions('{}')).toThrow()
  })
})

describe('mergeImported()', () => {
  it('keeps the current event link when the file has none', () => {
    const [merged] = mergeImported([full], [{ ...full, price: 5, calendar: undefined }])
    expect(merged).toMatchObject({ price: 5, calendar: { eventId: 'ev1' } })
  })
})
