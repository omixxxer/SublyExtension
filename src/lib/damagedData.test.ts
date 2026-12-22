import { describe, expect, it } from 'vitest'
import { normalizeState, parseBackup, serializeState } from './storage'

const good = { id: 'a', name: 'Netflix', price: 12.99, currency: 'EUR', period: 'monthly', startDate: '2024-01-15' }
const load = (subscriptions: unknown) => normalizeState({ subscriptions, settings: {} })

describe('damaged saved data', () => {
  it.each([
    ['null entry', null],
    ['text entry', 'x'],
    ['no name', { ...good, name: undefined }],
    ['no price', { ...good, price: null }],
    ['unreadable price', { ...good, price: 'abc' }],
    ['blank price', { ...good, price: ' ' }],
    ['invalid currency', { ...good, currency: '€' }],
    ['unknown period', { ...good, period: 'weekly' }],
    ['invalid date', { ...good, startDate: 'soon' }],
    ['no date', { ...good, startDate: undefined }],
  ])('sets aside an entry with %s and keeps the rest', (_, bad) => {
    const state = load([bad, good])
    expect(state.subscriptions.map(s => s.id)).toEqual(['a'])
    expect(state.damagedSubscriptions).toEqual([bad])
  })

  it('repairs what has only one possible meaning', () => {
    const state = load([{ ...good, price: '9.5', currency: 'eur', startDate: '2024-01-15T10:00:00Z', reminder: 3, calendar: 'x' }])
    expect(state.damagedSubscriptions).toBeUndefined()
    expect(state.subscriptions[0]).toMatchObject({ price: 9.5, currency: 'EUR', startDate: '2024-01-15' })
    expect(state.subscriptions[0].reminder).toBeUndefined()
    expect(state.subscriptions[0].calendar).toBeUndefined()
  })

  it('keeps valid currencies outside the list and calendar links with errors', () => {
    const calendar = { calendarId: 'c', lastError: 'boom' }
    const state = load([{ ...good, currency: 'SEK', calendar }])
    expect(state.subscriptions[0]).toMatchObject({ currency: 'SEK', calendar })
  })

  it('separates entries that share an id, so they do not share an event', () => {
    const calendar = { calendarId: 'c', eventId: 'e' }
    const [first, second] = load([{ ...good, calendar }, { ...good, name: 'Other', calendar }]).subscriptions
    expect(first).toMatchObject({ id: 'a', calendar })
    expect(second.id).not.toBe('a')
    expect(second.calendar).toBeUndefined()
  })

  it('never drops data when the whole list or state is unreadable', () => {
    expect(load({ 0: good }).damagedSubscriptions).toEqual([{ 0: good }])
    expect(normalizeState('garbage').damagedSubscriptions).toEqual(['garbage'])
  })

  it('survives saving and loading without duplicating', () => {
    const once = load([null, good])
    expect(normalizeState(JSON.parse(JSON.stringify(serializeState(once))))).toEqual(once)
  })

  it('falls back to the default for an invalid base currency', () => {
    expect(normalizeState({ settings: { baseCurrency: 'E1' } }).settings.baseCurrency).toBe('USD')
  })
})

describe('parseBackup()', () => {
  it('reads wrapped and bare backups', () => {
    const state = { subscriptions: [good], settings: {} }
    expect(parseBackup(JSON.stringify({ version: 1, state })).subscriptions).toHaveLength(1)
    expect(parseBackup(JSON.stringify(state)).subscriptions).toHaveLength(1)
  })

  it.each(['', 'null', '{}', '[]', '"x"', '{"state":null}', '{"state":{}}'])('rejects %j instead of restoring an empty account', (json) => {
    expect(() => parseBackup(json)).toThrow('Invalid backup file')
  })
})
