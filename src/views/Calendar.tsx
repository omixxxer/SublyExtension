import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import type { Subscription } from '../lib/types'
import { chargesInRange, formatYmdLocal, startOfDay } from '../lib/renewals'
import { useCalendarSync } from '../lib/useCalendarSync'
import { formatUserError } from '../lib/userErrors'
import { convertCurrencySync, formatCurrency } from '../lib/money'
import { useFxRates } from '../lib/useFxRates'
import { useStore } from '../store'
import { useI18n } from '../lib/i18n'
import { useToast } from '../components/Toast'
import GradientText from '../components/ui/GradientText'

function StatusIcon({ kind }: { kind: 'synced' | 'notSynced' | 'error' }) {
  if (kind === 'synced') {
    return (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
        <path
          d="M6.5 12.5l3.2 3.2L17.8 7.8"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (kind === 'error') {
    return (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
        <path
          d="M7 7l10 10"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M17 7L7 17"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  // notSynced
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
      <path
        d="M6 12h12"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export function Calendar() {
  const { state, ready } = useStore()
  const toast = useToast()
  const { t, language } = useI18n()

  const periodLabel = useMemo(() => {
    return {
      monthly: t('subscriptions.periodMonthly') ?? 'Monthly',
      quarterly: t('subscriptions.periodQuarterly') ?? 'Quarterly',
      semiannual: t('subscriptions.periodSemiannual') ?? 'Semiannual',
      annual: t('subscriptions.periodAnnual') ?? 'Annual',
    } as const
  }, [t])

  const displayMode = state.settings.currencyDisplayMode ?? 'original'
  const baseCurrency = (state.settings.baseCurrency || 'USD').toUpperCase()

  const { fxStatus, fxTick } = useFxRates(baseCurrency, displayMode === 'convertToBase')

  const windowDays = 30
  const from = useMemo(() => startOfDay(new Date()), [])
  const to = useMemo(() => {
    const d = new Date()
    d.setDate(d.getDate() + windowDays)
    d.setHours(23, 59, 59, 999)
    return d
  }, [])

  const agendaGroups = useMemo(() => {
    const items: Array<{ date: Date; ymd: string; s: Subscription }> = []
    for (const s of state.subscriptions) {
      for (const date of chargesInRange(s.startDate, s.period, from, to)) {
        items.push({ date, ymd: formatYmdLocal(date), s })
      }
    }

    items.sort((a, b) => a.date.getTime() - b.date.getTime() || a.s.name.localeCompare(b.s.name))

    const map = new Map<string, { date: Date; ymd: string; rows: Array<{ s: Subscription; shownAmount: number; shownCurrency: string }> }>()
    for (const it of items) {
      const rawCur = (it.s.currency || 'USD').toUpperCase()
      const shownCurrency = displayMode === 'convertToBase' ? baseCurrency : rawCur
      const shownAmount = displayMode === 'convertToBase' ? convertCurrencySync(it.s.price, rawCur, baseCurrency) : it.s.price

      if (!map.has(it.ymd)) {
        map.set(it.ymd, { date: it.date, ymd: it.ymd, rows: [] })
      }
      map.get(it.ymd)!.rows.push({ s: it.s, shownAmount, shownCurrency })
    }

    return Array.from(map.values()).sort((a, b) => a.date.getTime() - b.date.getTime())
  }, [baseCurrency, displayMode, fxTick, from, state.subscriptions, to])

  const { syncAll, progress: syncProgress } = useCalendarSync()
  const syncBusy = syncProgress !== null

  const handleSyncAll = async () => {
    if (syncBusy) return
    const { ok, fail, firstError } = await syncAll(true)
    const summary = t('subscriptions.syncAllDone', { ok, fail }) ?? `Sync: ${ok} ok, ${fail} fail`
    if (fail > 0) toast.error(formatUserError(t, firstError ?? '', summary))
    else toast.success(summary)
  }

  const href = 'https://calendar.google.com/calendar/u/0/r'
  const locale = language === 'es' ? 'es-ES' : 'en-US'
  const today = startOfDay(new Date())
  const tomorrow = (() => {
    const d = new Date(today)
    d.setDate(d.getDate() + 1)
    return d
  })()

  if (!ready) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
        {t('common.loading') ?? 'Loading…'}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-extrabold text-slate-700 dark:text-slate-200 sm:text-base">
              <GradientText
                className="tracking-wide"
                colors={['#67cdddf4', '#e6d5d5e2', '#ad9ae8']}
                animationSpeed={10}
              >
                {t('calendar.title') ?? (t('nav.calendar') ?? 'Calendar')}
              </GradientText>
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {t('calendar.hint') ?? ''}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {state.subscriptions.length > 0 && (
              <button
                type="button"
                className={`inline-flex h-9 w-9 items-center justify-center rounded-md bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-60`}
                onClick={() => void handleSyncAll()}
                disabled={syncBusy}
                title={state.subscriptions.length === 0 ? (t('calendar.emptyHint') ?? 'Añade suscripciones para ver tu agenda.') : undefined}
                aria-label={t('subscriptions.syncAll') ?? 'Sync all'}
                aria-busy={syncBusy}
              >
                {syncBusy ? (
                  <svg
                    viewBox="0 0 24 24"
                    className="h-5 w-5 opacity-70"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 2v4" />
                    <path d="M12 18v4" />
                    <path d="M4.93 4.93l2.83 2.83" />
                    <path d="M16.24 16.24l2.83 2.83" />
                    <path d="M2 12h4" />
                    <path d="M18 12h4" />
                    <path d="M4.93 19.07l2.83-2.83" />
                    <path d="M16.24 7.76l2.83-2.83" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 0 0-15.5-6.36" />
                    <path d="M3 4v6h6" />
                    <path d="M3 12a9 9 0 0 0 15.5 6.36" />
                    <path d="M21 20v-6h-6" />
                  </svg>
                )}
                <span className="sr-only">{syncBusy ? (t('subscriptions.syncing') ?? 'Syncing…') : (t('subscriptions.syncAll') ?? 'Sync all')}</span>
              </button>
            )}

            <a
              className="inline-flex rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-900"
              href={href}
              target="_blank"
              rel="noreferrer"
            >
              {t('settings.openGoogleCalendar') ?? 'Open Google Calendar'}
            </a>

            <Link
              className="inline-flex rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-900"
              to="/settings"
            >
              {t('nav.settings') ?? 'Ajustes'}
            </Link>
          </div>
        </div>

        {syncProgress ? (
          <div className="mt-3 text-xs font-semibold text-slate-600 dark:text-slate-300">
            {t('calendar.syncProgress', { ok: syncProgress.ok, total: syncProgress.total, fail: syncProgress.fail })
              ?? `Progress: ${syncProgress.ok}/${syncProgress.total} ok · ${syncProgress.fail} fail`}
          </div>
        ) : null}

        {displayMode === 'convertToBase' ? (
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            {fxStatus === 'loading'
              ? (t('dashboard.fxLoading') ?? 'Cargando tipos de cambio…')
              : fxStatus === 'unavailable'
                ? (t('dashboard.fxUnavailable') ?? 'Tipos de cambio no disponibles; usando aproximación.')
                : null}
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-baseline justify-between gap-3">
          <div className="text-sm font-extrabold text-slate-700 dark:text-slate-200 sm:text-base">
            <GradientText
              className="tracking-wide"
              colors={['#67cdddf4', '#e6d5d5e2', '#ad9ae8']}
              animationSpeed={10}
            >
              {t('calendar.agenda30', { days: windowDays }) ?? `Agenda · Next ${windowDays} days`}
            </GradientText>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {state.subscriptions.length} {state.subscriptions.length === 1 ? (t('common.subscription') ?? 'suscripción') : (t('common.subscriptions') ?? 'suscripciones')}
          </div>
        </div>

        {agendaGroups.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
            {state.subscriptions.length === 0
              ? (t('calendar.emptyHint') ?? 'Añade suscripciones para ver tu agenda.')
              : (t('calendar.noUpcoming', { days: windowDays }) ?? `No renewals in the next ${windowDays} days.`)}
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {agendaGroups.map(group => {
              const labelRaw = group.date.toLocaleDateString(locale, {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: '2-digit',
              })
              const label = labelRaw.length > 0 ? (labelRaw[0].toUpperCase() + labelRaw.slice(1)) : labelRaw

              const tag = isSameDay(group.date, today)
                ? (t('common.today') ?? 'Today')
                : isSameDay(group.date, tomorrow)
                  ? (t('common.tomorrow') ?? 'Tomorrow')
                  : null

              return (
                <div key={group.ymd} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-extrabold text-slate-700 dark:text-slate-200">
                      {label}
                    </div>
                    {tag ? (
                      <div className="rounded-full bg-indigo-600/20 px-2 py-0.5 text-[11px] font-black text-indigo-300">
                        {tag}
                      </div>
                    ) : null}
                  </div>

                  <div className="mt-2 space-y-2">
                    {group.rows.map(row => (
                      <div
                        key={`${group.ymd}:${row.s.id}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 px-3 py-2 dark:bg-slate-950/40"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-extrabold text-slate-800 dark:text-slate-100">{row.s.name}</div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            {(t('subscriptions.renewal') ?? 'Renewal')} · {periodLabel[row.s.period]}
                            {row.s.category ? ` · ${row.s.category}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="text-sm font-black text-slate-900 dark:text-slate-100">
                            {formatCurrency(row.shownAmount, row.shownCurrency)}
                          </div>
                          {row.s.calendar?.lastError ? (
                            <div
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-rose-600/15 text-rose-300"
                              title={row.s.calendar.lastError}
                              aria-label={t('common.error') ?? 'Error'}
                            >
                              <StatusIcon kind="error" />
                              <span className="sr-only">{t('common.error') ?? 'Error'}</span>
                            </div>
                          ) : row.s.calendar?.syncedAt ? (
                            <div
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600/15 text-emerald-300"
                              title={row.s.calendar.syncedAt}
                              aria-label={t('common.synced') ?? 'Synced'}
                            >
                              <StatusIcon kind="synced" />
                              <span className="sr-only">{t('common.synced') ?? 'Synced'}</span>
                            </div>
                          ) : (
                            <div
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-600/15 text-slate-400"
                              title={t('common.notSynced') ?? 'Not synced'}
                              aria-label={t('common.notSynced') ?? 'Not synced'}
                            >
                              <StatusIcon kind="notSynced" />
                              <span className="sr-only">{t('common.notSynced') ?? 'Not synced'}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
