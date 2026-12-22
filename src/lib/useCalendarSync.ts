import { useCallback, useState } from 'react'
import { syncSubscriptions, type CalendarSyncProgress, type CalendarSyncResult } from './calendarSync'
import { reloadCalendarTabs } from './calendarTabs'
import { useI18n } from './i18n'
import { convertCurrencySync, formatCurrency, getRates } from './money'
import { useStore } from '../store'
import type { Subscription } from './types'

/** Calendar sync bound to the store. Used by every view that syncs. */
export function useCalendarSync() {
  const { getState, updateSubscription, updateSettings } = useStore()
  const { t } = useI18n()
  const [progress, setProgress] = useState<CalendarSyncProgress | null>(null)

  const sync = useCallback(async (
    ids: string[],
    interactive: boolean,
    onProgress?: (p: CalendarSyncProgress) => void,
  ): Promise<CalendarSyncResult> => {
    const { currencyDisplayMode, baseCurrency } = getState().settings
    const convert = currencyDisplayMode === 'convertToBase'
    if (convert) await getRates(baseCurrency)

    const describeEvent = (s: Subscription) => {
      const amount = convert ? convertCurrencySync(s.price, s.currency, baseCurrency) : s.price
      const lines = [
        `${t('subscriptions.detailsAmount') ?? 'Importe'}: ${formatCurrency(amount, convert ? baseCurrency : s.currency)}`,
        `${t('subscriptions.detailsPeriod') ?? 'Periodo'}: ${s.period}`,
      ]
      const categories = s.categories ?? (s.category ? [s.category] : [])
      if (categories.length) lines.push(`${t('subscriptions.filterCategory') ?? 'Categoría'}: ${categories.join(', ')}`)
      return {
        summary: `${s.name} · ${t('subscriptions.renewal') ?? 'Renovación'}`,
        description: lines.join('\n'),
      }
    }

    const result = await syncSubscriptions(ids, { getState, updateSubscription, updateSettings, describeEvent, interactive }, onProgress)
    if (result.ok > 0) reloadCalendarTabs()
    return result
  }, [getState, t, updateSettings, updateSubscription])

  const syncOne = useCallback((id: string, interactive: boolean) => sync([id], interactive), [sync])

  const syncAll = useCallback(async (interactive: boolean) => {
    try {
      return await sync(getState().subscriptions.map(s => s.id), interactive, setProgress)
    } finally {
      setProgress(null)
    }
  }, [getState, sync])

  return { syncOne, syncAll, progress }
}
