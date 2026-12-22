import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APPROXIMATE_RATES_PER_EUR, convertCurrencySync } from './money'
import { MAJOR_CURRENCIES } from './types'

let cache: Record<string, string>

beforeEach(() => {
  cache = {}
  const localStorage = { getItem: (k: string) => cache[k] ?? null }
  vi.stubGlobal('window', { localStorage })
  vi.stubGlobal('localStorage', localStorage)
})

afterEach(() => vi.unstubAllGlobals())

describe('convertCurrencySync()', () => {
  it('has an approximate rate for every supported currency', () => {
    for (const { code } of MAJOR_CURRENCIES) expect(APPROXIMATE_RATES_PER_EUR[code], code).toBeGreaterThan(0)
  })

  it('never treats yen as euros when there are no rates', () => {
    expect(convertCurrencySync(1000, 'JPY', 'EUR')).toBeCloseTo(5.78, 2)
  })

  it('leaves out currencies it has no rate for', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(convertCurrencySync(100, 'XYZ', 'EUR')).toBe(0)
  })

  it('prefers downloaded rates', () => {
    cache.fx_rates_EUR = JSON.stringify({ ts: 0, rates: { JPY: 200 } })
    expect(convertCurrencySync(1000, 'JPY', 'EUR')).toBe(5)
  })
})
