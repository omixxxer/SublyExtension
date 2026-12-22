import { useEffect, useState } from 'react'
import { getRates } from './money'

export type FxStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

/**
 * Loads exchange rates for `base` while `enabled`. `fxTick` changes when new rates
 * arrive: add it to the deps of anything computed with convertCurrencySync.
 */
export function useFxRates(base: string, enabled: boolean): { fxStatus: FxStatus; fxTick: number } {
  const [fxStatus, setFxStatus] = useState<FxStatus>('idle')
  const [fxTick, setFxTick] = useState(0)

  useEffect(() => {
    if (!enabled) {
      setFxStatus('idle')
      return
    }
    let cancelled = false
    setFxStatus('loading')
    void getRates(base).then((rates) => {
      if (cancelled) return
      setFxStatus(rates ? 'ready' : 'unavailable')
      if (rates) setFxTick(x => x + 1)
    })
    return () => {
      cancelled = true
    }
  }, [base, enabled])

  return { fxStatus, fxTick }
}
