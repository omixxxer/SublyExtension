import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { MAJOR_CURRENCIES } from '../lib/types'
import type { Period, Subscription } from '../lib/types'
import { createId } from '../lib/storage'
import { formatYmdLocal, monthlyEquivalent, nextRenewalDate, parseYmdLocal } from '../lib/renewals'
import { deleteCalendarEvent } from '../lib/googleCalendar'
import { reloadCalendarTabs } from '../lib/calendarTabs'
import { useCalendarSync } from '../lib/useCalendarSync'
import { useFxRates } from '../lib/useFxRates'
import { convertCurrencySync, formatCurrency } from '../lib/money'
// Import/Export controls removed from this view per request
import { useToast } from '../components/Toast'
import GradientText from '../components/ui/GradientText'
import { useStore } from '../store'
import { useI18n } from '../lib/i18n'
import { driveSaveAppStateJson } from '../lib/googleDrive'
import { formatUserError } from '../lib/userErrors'
import { useDebouncedValue } from '../lib/useDebouncedValue'

const SUBSCRIPTIONS_TITLE_GRADIENT_COLORS = ['#22C55E', '#06B6D4', '#3B82F6']

function localeForLanguage(language: 'es' | 'en') {
  return language === 'es' ? 'es-ES' : 'en-US'
}

function parseMoney(v: string) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function formatStartDate(ymd: string, language: 'es' | 'en') {
  return parseYmdLocal(ymd)?.toLocaleDateString(localeForLanguage(language)) ?? ymd
}

function isValidYmd(ymd: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '').trim())
}

function normalizeCategories(values: unknown[]) {
  const cleaned = values
    .map(v => String(v || '').trim())
    .filter(Boolean)

  return Array.from(new Set(cleaned))
}

function getSubscriptionCategories(s: Subscription) {
  return normalizeCategories([
    ...(Array.isArray(s.categories) ? s.categories : []),
    s.category ?? '',
  ])
}

function computeSyncSignature(subscriptions: Subscription[]) {
  return JSON.stringify(
    subscriptions.map(s => ({
      id: s.id,
      name: s.name,
      categories: getSubscriptionCategories(s),
      price: s.price,
      currency: s.currency,
      period: s.period,
      startDate: s.startDate,
      reminder: s.reminder ?? null,
    })),
  )
}

export function SubscriptionsView() {
  const location = useLocation()
  const navigate = useNavigate()
  const { state, setSubscriptions, getState, updateSettings } = useStore()
  const { t, language } = useI18n()
  const toast = useToast()
  const displayMode = state.settings.currencyDisplayMode ?? 'original'
  const baseCurrency = (state.settings.baseCurrency || 'USD').toUpperCase()
  const calendarAutoSyncAll = Boolean(state.settings.calendarAutoSyncAll)

  // This view always shows equivalents in the base currency, whatever the display mode.
  const needsRates = state.subscriptions.some(s => (s.currency || 'USD').toUpperCase() !== baseCurrency)
  const { fxStatus, fxTick } = useFxRates(baseCurrency, needsRates)

  const driveAutoErrorShownRef = useRef(false)

  const autoBackupToDrive = useCallback(async () => {
    const fileId = String(getState().settings.driveBackupFileId || '').trim()
    if (!fileId) return

    try {
      const getJson = () => JSON.stringify({ version: 1, savedAt: new Date().toISOString(), state: getState() }, null, 2)
      const result = await driveSaveAppStateJson({ getJson, fileId, interactive: false })

      // Keep an approximate last-backup timestamp for UI.
      updateSettings({
        driveBackupFileId: result.fileId,
        driveLastBackupAt: result.modifiedTime ?? new Date().toISOString(),
      })
    } catch (e) {
      // Auto-backup should never block user actions.
      if (driveAutoErrorShownRef.current) return
      driveAutoErrorShownRef.current = true
      toast.error(formatUserError(
        t,
        e,
        t('drive.backupSaveFailed') ?? 'No se pudo guardar la copia en Google Drive.',
      ))
    }
  }, [getState, t, toast, updateSettings])

  const { syncOne, syncAll, progress: syncProgress } = useCalendarSync()
  const syncBusyAll = syncProgress !== null

  const [editingId, setEditingId] = useState<string | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const nameInputRef = useRef<HTMLInputElement | null>(null)

  const [searchTerm, setSearchTerm] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [filterCategories, setFilterCategories] = useState<string[]>([])
  const [groupByCategory, setGroupByCategory] = useState(false)
  const [filterCurrency, setFilterCurrency] = useState('')
  const [filterPeriod, setFilterPeriod] = useState<'' | Period>('')
  const [filterMinPrice, setFilterMinPrice] = useState('')
  const [filterMaxPrice, setFilterMaxPrice] = useState('')

  const debouncedSearchTerm = useDebouncedValue(searchTerm, 250)
  const debouncedMinPrice = useDebouncedValue(filterMinPrice, 250)
  const debouncedMaxPrice = useDebouncedValue(filterMaxPrice, 250)

  type SortColumn = 'name' | 'price' | 'startDate' | 'nextRenewal' | 'category'
  const [sort, setSort] = useState<{ column: SortColumn; direction: 'asc' | 'desc' }>({ column: 'nextRenewal', direction: 'asc' })

  const editing = useMemo(
    () => state.subscriptions.find(s => s.id === editingId) ?? null,
    [editingId, state.subscriptions],
  )

  const [name, setName] = useState('')
  const [selectedCategories, setSelectedCategories] = useState<string[]>([])
  const [customCategory, setCustomCategory] = useState('')
  const [price, setPrice] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [period, setPeriod] = useState<Period>('monthly')
  const [startDate, setStartDate] = useState(() => formatYmdLocal(new Date()))

  const [detailId, setDetailId] = useState<string | null>(null)

  const [useCustomReminder, setUseCustomReminder] = useState(false)
  const [customReminderDaysBefore, setCustomReminderDaysBefore] = useState(1)
  const [customReminderMethod, setCustomReminderMethod] = useState<'popup' | 'email'>('popup')

  const canSubmit = useMemo(() => {
    const trimmedName = name.trim()
    const trimmedPrice = price.trim()
    if (!trimmedName) return false
    if (!trimmedPrice) return false
    if (!Number.isFinite(Number(trimmedPrice))) return false
    if (!currency.trim()) return false
    if (!period) return false
    if (!isValidYmd(startDate)) return false
    return true
  }, [currency, name, period, price, startDate])

  function resetForm() {
    setEditingId(null)
    setName('')
    setSelectedCategories([])
    setCustomCategory('')
    setPrice('')
    setCurrency((getState().settings.baseCurrency || 'USD').toUpperCase())
    setPeriod('monthly')
    setStartDate(formatYmdLocal(new Date()))

    setUseCustomReminder(false)
    setCustomReminderDaysBefore(Math.max(0, Math.trunc(Number(getState().settings.calendarReminderDaysBefore ?? 1))))
    setCustomReminderMethod(getState().settings.calendarReminderMethod === 'email' ? 'email' : 'popup')
  }

  function closeModal() {
    setIsModalOpen(false)
    resetForm()
  }

  function openCreateModal() {
    resetForm()
    setIsModalOpen(true)
  }

  function loadForEdit(s: Subscription) {
    setEditingId(s.id)
    setName(s.name)
    setSelectedCategories(getSubscriptionCategories(s))
    setCustomCategory('')
    setPrice(String(s.price))
    const normalized = String(s.currency ?? '').trim().toUpperCase()
    const allowed = MAJOR_CURRENCIES.some(c => c.code === normalized)
    setCurrency(allowed ? normalized : 'USD')
    setPeriod(s.period)
    setStartDate(s.startDate)

    const enabled = Boolean(s.reminder?.enabled)
    setUseCustomReminder(enabled)
    if (enabled) {
      setCustomReminderDaysBefore(Math.max(0, Math.min(365, Math.trunc(Number(s.reminder?.daysBefore ?? 1)))))
      setCustomReminderMethod(s.reminder?.method === 'email' ? 'email' : 'popup')
    } else {
      setCustomReminderDaysBefore(Math.max(0, Math.trunc(Number(getState().settings.calendarReminderDaysBefore ?? 1))))
      setCustomReminderMethod(getState().settings.calendarReminderMethod === 'email' ? 'email' : 'popup')
    }

    setIsModalOpen(true)
  }

  function upsert() {
    const trimmed = name.trim()
    const trimmedPrice = price.trim()
    if (!trimmed) return
    if (!trimmedPrice) return
    if (!Number.isFinite(Number(trimmedPrice))) return
    if (!currency.trim()) return
    if (!period) return
    if (!isValidYmd(startDate)) return

    const categoryList = normalizeCategories(selectedCategories)

    const isEdit = Boolean(editingId)
    const existing = editingId ? getState().subscriptions.find(s => s.id === editingId) : undefined

    const reminder: Subscription['reminder'] = useCustomReminder
      ? {
        enabled: true,
        daysBefore: Math.max(0, Math.min(365, Math.trunc(Number(customReminderDaysBefore)))),
        method: customReminderMethod === 'email' ? 'email' : 'popup',
      }
      : undefined

    const next: Subscription = {
      ...existing,
      id: editingId ?? createId(),
      name: trimmed,
      categories: categoryList.length ? categoryList : undefined,
      category: categoryList[0] ?? undefined,
      price: parseMoney(price),
      currency,
      period,
      startDate,
      reminder,
    }

    const list = getState().subscriptions.slice()
    const idx = list.findIndex(s => s.id === next.id)
    if (idx >= 0) list[idx] = next
    else list.unshift(next)

    // If auto-sync is enabled, avoid triggering the background syncAll for this same change.
    if (calendarAutoSyncAll) {
      lastSyncSignatureRef.current = computeSyncSignature(list)
    }

    setSubscriptions(list)
    closeModal()

    toast.success(
      isEdit
        ? (t('subscriptions.toastUpdated') ?? 'Suscripción actualizada.')
        : (t('subscriptions.toastCreated') ?? 'Suscripción creada.'),
    )

    // Auto-configure the Calendar event on add/edit when enabled.
    if (calendarAutoSyncAll) {
      void (async () => {
        const result = await syncOne(next.id, true)
        if (result.recreated > 0) toast.success(t('subscriptions.missingRecreated') ?? 'Evento recreado en Calendar.')
        if (result.fail > 0) {
          toast.error(formatUserError(
            t,
            result.firstError ?? '',
            t('subscriptions.syncFailed') ?? 'Error al sincronizar.',
          ))
        }
      })()
    }

    // Auto-backup to Drive (best-effort) if a backup file has been configured.
    void autoBackupToDrive()
  }

  function remove(id: string) {
    const current = getState().subscriptions
    const s = current.find(x => x.id === id)
    if (!s) return

    const confirmText =
      t('subscriptions.deleteConfirm', { name: s.name }) ??
      `¿Eliminar “${s.name}”? También se borrará su evento en Google Calendar si existe.`

    if (!window.confirm(confirmText)) return

    const eventId = s.calendar?.eventId
    const calendarId = s.calendar?.calendarId ?? 'primary'

    const nextList = current.filter(x => x.id !== id)
    // Avoid triggering syncAll for a deletion (syncAll can't delete events).
    if (calendarAutoSyncAll) {
      lastSyncSignatureRef.current = computeSyncSignature(nextList)
    }

    setSubscriptions(nextList)
    if (editingId === id) resetForm()
    toast.success(t('subscriptions.toastDeleted') ?? 'Suscripción eliminada.')

    // Auto-backup to Drive (best-effort) if a backup file has been configured.
    void autoBackupToDrive()

    if (eventId) {
      void (async () => {
        try {
          await deleteCalendarEvent({ calendarId, eventId, interactive: true })
          toast.success(t('subscriptions.calendarEventDeleted') ?? 'Evento eliminado de Google Calendar.')
          reloadCalendarTabs()
        } catch (e) {
          toast.error(formatUserError(
            t,
            e,
            t('subscriptions.calendarDeleteFailed') ?? 'No se pudo borrar el evento en Google Calendar.',
          ))
        }
      })()
    }
  }

  const syncSignature = useMemo(() => computeSyncSignature(state.subscriptions), [state.subscriptions])

  const lastSyncSignatureRef = useRef(syncSignature)
  useEffect(() => {
    lastSyncSignatureRef.current = syncSignature
  }, [])

  const handleSyncAll = useCallback(async (interactive: boolean) => {
    if (syncBusyAll) return
    const { ok, fail, firstError } = await syncAll(interactive)
    const summary = t('subscriptions.syncAllDone', { ok, fail }) ?? `Sync: ${ok} ok, ${fail} fail`
    if (fail > 0) toast.error(formatUserError(t, firstError ?? '', summary))
    else toast.success(summary)
  }, [syncAll, syncBusyAll, t, toast])

  useEffect(() => {
    if (!calendarAutoSyncAll) {
      lastSyncSignatureRef.current = syncSignature
      return
    }
    if (syncBusyAll) return
    if (lastSyncSignatureRef.current === syncSignature) return
    lastSyncSignatureRef.current = syncSignature
    void handleSyncAll(false)
  }, [calendarAutoSyncAll, handleSyncAll, syncBusyAll, syncSignature])

  const categories = useMemo(() => {
    return language === 'es'
      ? ['Streaming', 'Software', 'Música', 'Juegos', 'Productividad', 'Educación', 'Salud', 'Otros']
      : ['Streaming', 'Software', 'Music', 'Games', 'Productivity', 'Education', 'Health', 'Other']
  }, [language])

  const PERIODS: { value: Period; label: string }[] = useMemo(() => (
    [
      { value: 'monthly', label: t('subscriptions.periodMonthly') ?? 'Mensual' },
      { value: 'quarterly', label: t('subscriptions.periodQuarterly') ?? 'Trimestral' },
      { value: 'semiannual', label: t('subscriptions.periodSemiannual') ?? 'Semestral' },
      { value: 'annual', label: t('subscriptions.periodAnnual') ?? 'Anual' },
    ]
  ), [t])

  const periodLabelMap = useMemo<Record<Period, string>>(() => ({
    monthly: t('subscriptions.periodMonthly') ?? 'Mensual',
    quarterly: t('subscriptions.periodQuarterly') ?? 'Trimestral',
    semiannual: t('subscriptions.periodSemiannual') ?? 'Semestral',
    annual: t('subscriptions.periodAnnual') ?? 'Anual',
  }), [t])

  const availableCurrencies = useMemo(() => {
    const set = new Set<string>()
    for (const s of state.subscriptions) {
      const code = String(s.currency || '').trim().toUpperCase()
      if (code) set.add(code)
    }
    set.add(baseCurrency)
    return Array.from(set).sort((a, b) => a.localeCompare(b))
  }, [baseCurrency, state.subscriptions])

  const dueWindowDays = 2

  const enriched = useMemo(() => {
    const now = new Date()
    const dueThreshold = new Date(now)
    dueThreshold.setDate(dueThreshold.getDate() + dueWindowDays)

    return state.subscriptions.map(s => {
      const next = nextRenewalDate(s.startDate, s.period, now)
      const rawCur = (s.currency || 'USD').toUpperCase()
      const monthlyEqBase = convertCurrencySync(monthlyEquivalent(s), rawCur, baseCurrency)
      const dueSoon = next.getTime() <= dueThreshold.getTime()

      return {
        ...s,
        rawCurrency: rawCur,
        nextRenewal: next,
        dueSoon,
        monthlyEqBase,
      }
    })
  }, [baseCurrency, fxTick, state.subscriptions])

  const insights = useMemo(() => {
    const count = state.subscriptions.length
    if (count === 0) {
      return {
        count,
        avgMonthlyBase: 0,
        highest: null as null | { name: string; valueBase: number },
        dueSoonCount: 0,
        nextDueDate: null as null | Date,
        topCategory: null as null | { label: string; percent: number },
      }
    }

    const totalsByCategory = new Map<string, number>()
    let sum = 0
    let highest: null | { name: string; valueBase: number } = null
    let dueSoonCount = 0
    let nextDue: Date | null = null

    for (const s of enriched) {
      sum += s.monthlyEqBase
      if (!highest || s.monthlyEqBase > highest.valueBase) {
        highest = { name: s.name, valueBase: s.monthlyEqBase }
      }
      if (s.dueSoon) dueSoonCount += 1
      if (!nextDue || s.nextRenewal.getTime() < nextDue.getTime()) nextDue = s.nextRenewal

      const cats = getSubscriptionCategories(s)
      if (cats.length === 0) {
        const uncategorized = t('common.uncategorized') ?? 'Sin categoría'
        totalsByCategory.set(uncategorized, (totalsByCategory.get(uncategorized) ?? 0) + s.monthlyEqBase)
      } else {
        for (const cat of cats) {
          totalsByCategory.set(cat, (totalsByCategory.get(cat) ?? 0) + s.monthlyEqBase)
        }
      }
    }

    let topCategory: null | { label: string; percent: number } = null
    if (sum > 0 && totalsByCategory.size > 0) {
      let best: null | { label: string; value: number } = null
      for (const [label, value] of totalsByCategory.entries()) {
        if (!best || value > best.value) best = { label, value }
      }
      if (best) topCategory = { label: best.label, percent: Math.round((best.value / sum) * 100) }
    }

    return {
      count,
      avgMonthlyBase: sum / count,
      highest,
      dueSoonCount,
      nextDueDate: nextDue,
      topCategory,
    }
  }, [enriched, state.subscriptions.length, t])

  const clearFilters = useCallback(() => {
    setFilterCategories([])
    setFilterCurrency('')
    setFilterPeriod('')
    setFilterMinPrice('')
    setFilterMaxPrice('')
    setSearchTerm('')
  }, [])

  const hasActiveFilters = useMemo(() => {
    return Boolean(
      debouncedSearchTerm.trim() ||
      filterCategories.length > 0 ||
      filterCurrency.trim() ||
      filterPeriod ||
      debouncedMinPrice.trim() ||
      debouncedMaxPrice.trim(),
    )
  }, [debouncedMaxPrice, debouncedMinPrice, debouncedSearchTerm, filterCategories, filterCurrency, filterPeriod])

  const filtered = useMemo(() => {
    const query = debouncedSearchTerm.trim().toLowerCase()
    const min = debouncedMinPrice.trim() ? Number(debouncedMinPrice) : null
    const max = debouncedMaxPrice.trim() ? Number(debouncedMaxPrice) : null

    return enriched.filter(s => {
      if (filterCategories.length > 0) {
        const cats = getSubscriptionCategories(s).map(v => v.toLowerCase())
        const hasMatch = filterCategories.some(filter => cats.includes(filter.toLowerCase()))
        if (!hasMatch) return false
      }
      if (filterCurrency.trim()) {
        if (s.rawCurrency !== filterCurrency.trim().toUpperCase()) return false
      }
      if (filterPeriod) {
        if (s.period !== filterPeriod) return false
      }
      if (min !== null && Number.isFinite(min) && s.price < min) return false
      if (max !== null && Number.isFinite(max) && s.price > max) return false

      if (!query) return true
      const haystack = [
        s.name,
        getSubscriptionCategories(s).join(' '),
        s.rawCurrency,
        s.period,
        periodLabelMap[s.period],
        String(s.price),
        formatCurrency(s.price, s.rawCurrency),
      ]

      return haystack.some(v => String(v || '').toLowerCase().includes(query))
    })
  }, [debouncedMaxPrice, debouncedMinPrice, debouncedSearchTerm, enriched, filterCategories, filterCurrency, filterPeriod, periodLabelMap])

  const toggleSort = useCallback((column: SortColumn) => {
    setSort(prev => {
      if (prev.column === column) {
        return { column, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
      }
      return { column, direction: 'asc' }
    })
  }, [])

  const sorted = useMemo(() => {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
    const direction = sort.direction === 'asc' ? 1 : -1

    const parseStart = (ymd: string) => {
      const ts = Date.parse(`${String(ymd || '').slice(0, 10)}T00:00:00`)
      return Number.isFinite(ts) ? ts : 0
    }

    const compare = (a: typeof filtered[number], b: typeof filtered[number]) => {
      switch (sort.column) {
        case 'name':
          return collator.compare(a.name, b.name) * direction
        case 'price':
          return (a.price - b.price) * direction
        case 'startDate':
          return (parseStart(a.startDate) - parseStart(b.startDate)) * direction
        case 'category': {
          const ac = getSubscriptionCategories(a).join(', ') || (t('common.uncategorized') ?? 'Sin categoría')
          const bc = getSubscriptionCategories(b).join(', ') || (t('common.uncategorized') ?? 'Sin categoría')
          return collator.compare(ac, bc) * direction
        }
        case 'nextRenewal':
        default:
          return (a.nextRenewal.getTime() - b.nextRenewal.getTime()) * direction
      }
    }

    return [...filtered].sort(compare)
  }, [filtered, sort.column, sort.direction])

  const availableCategoryFilters = useMemo(() => {
    const set = new Set<string>()
    for (const s of enriched) {
      for (const cat of getSubscriptionCategories(s)) set.add(cat)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b))
  }, [enriched])

  const groupedByCategory = useMemo(() => {
    const map = new Map<string, typeof sorted>()
    const uncategorized = t('common.uncategorized') ?? 'Sin categoría'

    for (const sub of sorted) {
      const cats = getSubscriptionCategories(sub)
      const keys = cats.length ? cats : [uncategorized]
      for (const key of keys) {
        const list = map.get(key)
        if (list) list.push(sub)
        else map.set(key, [sub])
      }
    }

    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  }, [sorted, t])

  const detailSubscription = useMemo(
    () => state.subscriptions.find(s => s.id === detailId) ?? null,
    [detailId, state.subscriptions],
  )

  const detailNextRenewal = useMemo(() => {
    if (!detailSubscription) return null
    return nextRenewalDate(detailSubscription.startDate, detailSubscription.period, new Date())
  }, [detailSubscription])

  useEffect(() => {
    if (!location.search) return
    const params = new URLSearchParams(location.search)
    if (params.get('action') !== 'create') return
    openCreateModal()
    params.delete('action')
    const nextSearch = params.toString()
    navigate({ pathname: '/subscriptions', search: nextSearch ? `?${nextSearch}` : '' }, { replace: true })
  }, [location.search, navigate])

  function addCustomCategory() {
    const value = customCategory.trim()
    if (!value) return
    setSelectedCategories(prev => normalizeCategories([...prev, value]))
    setCustomCategory('')
  }

  function toggleCategorySelection(value: string) {
    const normalized = String(value || '').trim()
    if (!normalized) return
    setSelectedCategories(prev => {
      if (prev.includes(normalized)) return prev.filter(v => v !== normalized)
      return normalizeCategories([...prev, normalized])
    })
  }

  const SortHeaderButton = ({ column, label }: { column: SortColumn; label: string }) => {
    const isActive = sort.column === column
    return (
      <button
        type="button"
        onClick={() => toggleSort(column)}
        aria-pressed={isActive}
        className={
          `group inline-flex w-full items-center justify-center gap-1.5 rounded-md px-2 py-1 text-center text-xs font-bold uppercase tracking-wide hover:bg-slate-100 dark:hover:bg-slate-800 ` +
          (isActive
            ? 'bg-indigo-50 text-indigo-950 ring-1 ring-inset ring-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-100 dark:ring-indigo-700'
            : 'text-slate-700 dark:text-slate-200')
        }
      >
        <span className="truncate">{label}</span>
        <svg
          className={`h-3.5 w-3.5 flex-none transition-transform ${isActive ? 'opacity-100' : 'opacity-40 group-hover:opacity-70'} ${isActive && sort.direction === 'desc' ? 'rotate-180' : ''}`}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 10l3-5 3 5" />
        </svg>
      </button>
    )
  }

  useEffect(() => {
    if (!isModalOpen && !detailSubscription) return

    const t = window.setTimeout(() => {
      nameInputRef.current?.focus()
    }, 0)

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (isModalOpen) closeModal()
      if (detailSubscription) setDetailId(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(t)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [detailSubscription, isModalOpen])

  const renderActions = (s: Subscription) => (
    <div className="flex flex-none justify-center gap-2">
      <button
        type="button"
        aria-label={`${t('common.edit') ?? 'Editar'}: ${s.name}`}
        title={t('common.edit') ?? 'Editar'}
        className="inline-flex items-center justify-center rounded-md bg-amber-600/80 px-2 py-1 text-white hover:bg-amber-500/80"
        onClick={() => loadForEdit(s)}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5z" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={`${t('common.delete') ?? 'Eliminar'}: ${s.name}`}
        title={t('common.delete') ?? 'Eliminar'}
        className="inline-flex items-center justify-center rounded-md bg-rose-600 px-2 py-1 text-white hover:bg-rose-500"
        onClick={() => remove(s.id)}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 6h18" />
          <path d="M8 6V4h8v2" />
          <path d="M6 6l1 14h10l1-14" />
          <path d="M10 11v6" />
          <path d="M14 11v6" />
        </svg>
      </button>
    </div>
  )

  /** Same data as a table row, for widths where the table doesn't fit. */
  const renderSubscriptionCard = (s: typeof sorted[number]) => {
    const convert = displayMode === 'convertToBase'
    const amount = convert ? convertCurrencySync(s.price, s.rawCurrency, baseCurrency) : s.price
    const categoryText = getSubscriptionCategories(s).join(', ') || (t('common.uncategorized') ?? 'Sin categoría')

    return (
      <li key={s.id} className="flex items-center gap-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDetailId(s.id)}>
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">{s.name}</span>
            {s.dueSoon ? (
              <span className="flex-none rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-200">
                {t('subscriptions.dueSoon') ?? 'Pronto'}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block text-xs text-slate-600 dark:text-slate-300">
            {t('subscriptions.columnNext') ?? 'Próximo'}: {s.nextRenewal.toLocaleDateString(localeForLanguage(language))}
          </span>
          <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">{categoryText}</span>
        </button>
        <div className="flex-none text-right">
          <div className="text-sm font-semibold text-slate-900 dark:text-white">
            {formatCurrency(amount, convert ? baseCurrency : s.rawCurrency)}
          </div>
          <div className="mb-1.5 text-[11px] text-slate-500 dark:text-slate-400">{periodLabelMap[s.period]}</div>
          {renderActions(s)}
        </div>
      </li>
    )
  }

  const emptyListText = hasActiveFilters
    ? (t('subscriptions.emptyFiltered') ?? 'Sin resultados con los filtros actuales.')
    : (t('subscriptions.noSubscriptions') ?? 'No hay suscripciones aún.')

  const renderSubscriptionRow = (s: typeof sorted[number], keyPrefix?: string) => {
    const shownCurrency = displayMode === 'convertToBase' ? baseCurrency : s.rawCurrency
    const shownAmount = displayMode === 'convertToBase' ? convertCurrencySync(s.price, s.rawCurrency, baseCurrency) : s.price
    const categoryText = getSubscriptionCategories(s).join(', ')

    return (
      <tr
        key={keyPrefix ? `${keyPrefix}-${s.id}` : s.id}
        className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/30"
        onDoubleClick={() => setDetailId(s.id)}
      >
        <td className="px-2 py-1.5 text-center">
          <div className="flex items-center justify-center gap-2">
            <div className="min-w-0 truncate font-semibold text-slate-900 dark:text-white">{s.name}</div>
            {s.dueSoon ? (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-200">
                {t('subscriptions.dueSoon') ?? 'Pronto'}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 whitespace-nowrap text-center text-[11px] text-slate-500 dark:text-slate-400">
            {periodLabelMap[s.period]}
          </div>
        </td>
        <td className="px-2 py-1.5 text-center font-semibold text-slate-900 dark:text-white">
          {formatCurrency(shownAmount, shownCurrency)}
        </td>
        <td className="px-2 py-1.5 whitespace-nowrap text-center text-slate-600 dark:text-slate-300">
          {formatStartDate(s.startDate, language)}
        </td>
        <td className="px-2 py-1.5 whitespace-nowrap text-center text-slate-600 dark:text-slate-300">
          {s.nextRenewal.toLocaleDateString(localeForLanguage(language))}
        </td>
        <td className="px-2 py-1.5 truncate text-center text-slate-600 dark:text-slate-300">
          {categoryText || (t('common.uncategorized') ?? 'Sin categoría')}
        </td>
        <td className="py-1.5">
          {renderActions(s)}
        </td>
      </tr>
    )
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-base font-extrabold text-slate-700 dark:text-slate-200 sm:text-lg">
            <GradientText colors={SUBSCRIPTIONS_TITLE_GRADIENT_COLORS}>{t('subscriptions.listTitle') ?? 'Listado'}</GradientText>
          </div>
          <div className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t('subscriptions.subtitle') ?? ''}</div>
        </div>
        <div className="flex items-center gap-2">
          {state.subscriptions.length > 0 && (
            <button
              type="button"
              className={`inline-flex h-9 w-9 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-60`}
              disabled={syncBusyAll}
              onClick={() => void handleSyncAll(true)}
              title={t('subscriptions.syncAll') ?? 'Sincronizar todas'}
              aria-label={t('subscriptions.syncAll') ?? 'Sincronizar todas'}
              aria-busy={syncBusyAll}
            >
              {syncBusyAll ? (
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
              <span className="sr-only">{syncBusyAll ? (t('subscriptions.syncing') ?? 'Sincronizando…') : (t('subscriptions.syncAll') ?? 'Sincronizar todas')}</span>
            </button>
          )}
          <button
            type="button"
            className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
            onClick={openCreateModal}
          >
            {t('subscriptions.addSubscription') ?? 'Añadir suscripción'}
          </button>
        </div>
      </header>

      <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="text-base font-extrabold text-slate-700 dark:text-slate-200 sm:text-lg">
              <GradientText colors={SUBSCRIPTIONS_TITLE_GRADIENT_COLORS}>{t('subscriptions.insightsTitle') ?? 'Resumen'}</GradientText>
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t('subscriptions.insightsHint', { currency: baseCurrency }) ?? ''}</div>
            {fxStatus === 'unavailable' ? (
              <div className="mt-1 text-xs font-semibold text-amber-600 dark:text-amber-400">{t('subscriptions.fxApproximate') ?? 'Sin tipos de cambio actuales: los importes convertidos son aproximados.'}</div>
            ) : null}
          </div>
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">{t('subscriptions.insightsDueWindow', { days: dueWindowDays }) ?? ''}</div>
        </div>

        {state.subscriptions.length === 0 ? (
          <div className="mt-3 text-sm text-slate-500">{t('subscriptions.noSubscriptions') ?? 'No hay suscripciones aún.'}</div>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">{t('subscriptions.insightsCount') ?? 'Suscripciones'}</div>
              <div className="mt-1 text-2xl font-black text-slate-900 dark:text-white">{insights.count}</div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">{t('subscriptions.insightsAvgMonthly') ?? 'Media mensual'}</div>
              <div className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white">{formatCurrency(insights.avgMonthlyBase, baseCurrency)}</div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t('subscriptions.insightsAvgMonthlyHelper', { currency: baseCurrency }) ?? ''}</div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">{t('subscriptions.insightsUpcoming') ?? 'Próximas'}</div>
              <div className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white">{t('subscriptions.insightsUpcomingValue', { count: insights.dueSoonCount }) ?? String(insights.dueSoonCount)}</div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {insights.nextDueDate
                  ? (t('subscriptions.insightsUpcomingHelper', { date: insights.nextDueDate.toLocaleDateString(localeForLanguage(language)) }) ?? '')
                  : (t('common.none') ?? '—')}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">{t('subscriptions.insightsTopCategory') ?? 'Top categoría'}</div>
              <div className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white">{insights.topCategory ? insights.topCategory.label : (t('common.none') ?? '—')}</div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{insights.topCategory ? (t('subscriptions.insightsTopCategoryHelper', { percent: insights.topCategory.percent }) ?? '') : ''}</div>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 items-center gap-2">
            <div className="relative w-full">
              <svg
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M8.5 3a5.5 5.5 0 014.33 9.02l3.58 3.58-1.06 1.06-3.58-3.58A5.5 5.5 0 118.5 3zm0 1.5a4 4 0 100 8 4 4 0 000-8z"
                  fill="currentColor"
                />
              </svg>
              <input
                type="search"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder={t('subscriptions.searchPlaceholder') ?? 'Buscar…'}
                aria-label={t('subscriptions.searchPlaceholder') ?? 'Buscar…'}
                className="w-full rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                autoComplete="off"
              />
            </div>

            <button
              type="button"
              className={`rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800 ${filtersOpen ? 'bg-slate-100 dark:bg-slate-800' : ''}`}
              onClick={() => setFiltersOpen(v => !v)}
              aria-pressed={filtersOpen}
            >
              {t('subscriptions.filtersToggle') ?? 'Filtros'}
            </button>
            {hasActiveFilters ? (
              <button
                type="button"
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                onClick={clearFilters}
              >
                {t('common.clear') ?? 'Limpiar'}
              </button>
            ) : null}
          </div>

          <div className="text-sm font-semibold text-slate-600 dark:text-slate-300">
            {t('subscriptions.resultsCount', { count: sorted.length }) ?? `${sorted.length}`}
          </div>
        </div>

        <label className="mt-3 inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={groupByCategory}
            onChange={e => setGroupByCategory(e.target.checked)}
          />
          <span>{t('subscriptions.groupByCategory') ?? 'Agrupar por categorías'}</span>
        </label>

        {filtersOpen ? (
          <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <label className="text-sm">
                <div className="mb-1 font-semibold">{t('subscriptions.filterCategory') ?? 'Categoría'}</div>
                <select
                  multiple
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                  value={filterCategories}
                  onChange={e => setFilterCategories(Array.from(e.target.selectedOptions).map(option => option.value))}
                >
                  {availableCategoryFilters.map(cat => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </label>

              <label className="text-sm">
                <div className="mb-1 font-semibold">{t('subscriptions.filterCurrency') ?? 'Moneda'}</div>
                <select
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                  value={filterCurrency}
                  onChange={e => setFilterCurrency(e.target.value)}
                >
                  <option value="">{t('common.none') ?? '—'}</option>
                  {availableCurrencies.map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>

              <label className="text-sm">
                <div className="mb-1 font-semibold">{t('subscriptions.filterPeriod') ?? 'Periodo'}</div>
                <select
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                  value={filterPeriod}
                  onChange={e => setFilterPeriod(e.target.value as '' | Period)}
                >
                  <option value="">{t('common.none') ?? '—'}</option>
                  {PERIODS.map(p => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </label>

              <label className="text-sm">
                <div className="mb-1 font-semibold">{t('subscriptions.filterMinPrice') ?? 'Precio mín.'}</div>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                  value={filterMinPrice}
                  onChange={e => setFilterMinPrice(e.target.value)}
                />
              </label>

              <label className="text-sm">
                <div className="mb-1 font-semibold">{t('subscriptions.filterMaxPrice') ?? 'Precio máx.'}</div>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                  value={filterMaxPrice}
                  onChange={e => setFilterMaxPrice(e.target.value)}
                />
              </label>
            </div>
          </div>
        ) : null}

        <div className="mt-3 md:hidden">
          <div className="flex items-center gap-2 text-sm">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <span className="flex-none text-slate-500 dark:text-slate-400">{t('subscriptions.sortBy') ?? 'Ordenar por'}</span>
              <select
                className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                value={sort.column}
                onChange={e => setSort({ column: e.target.value as SortColumn, direction: 'asc' })}
              >
                <option value="nextRenewal">{t('subscriptions.columnNext') ?? 'Próximo'}</option>
                <option value="name">{t('subscriptions.columnName') ?? 'Nombre'}</option>
                <option value="price">{t('subscriptions.columnPrice') ?? 'Importe'}</option>
                <option value="startDate">{t('subscriptions.columnStart') ?? 'Inicio'}</option>
                <option value="category">{t('subscriptions.columnCategory') ?? 'Categoría'}</option>
              </select>
            </label>
            <button
              type="button"
              className="flex-none rounded-md border border-slate-300 px-3 py-1.5 font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              aria-label={t('subscriptions.sortDescending') ?? 'Orden descendente'}
              aria-pressed={sort.direction === 'desc'}
              onClick={() => setSort(prev => ({ ...prev, direction: prev.direction === 'asc' ? 'desc' : 'asc' }))}
            >
              <span aria-hidden="true">{sort.direction === 'asc' ? '↑' : '↓'}</span>
            </button>
          </div>

          {sorted.length === 0 ? (
            <div className="py-6 text-center text-sm text-slate-500">{emptyListText}</div>
          ) : groupByCategory ? (
            groupedByCategory.map(([categoryLabel, list]) => (
              <section key={categoryLabel} className="mt-3">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-200">
                  {categoryLabel} ({list.length})
                </div>
                <ul className="mt-2 space-y-2">{list.map(renderSubscriptionCard)}</ul>
              </section>
            ))
          ) : (
            <ul className="mt-3 space-y-2">{sorted.map(renderSubscriptionCard)}</ul>
          )}
        </div>

        <div className="mt-3 hidden overflow-x-auto md:block">
          <table className="w-full min-w-[700px] table-fixed border-separate border-spacing-0 text-xs">
            <thead>
              <tr className="text-center">
                <th className="sticky top-0 z-10 w-32 border-b border-slate-200 bg-white py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <SortHeaderButton column="name" label={t('subscriptions.columnName') ?? 'Nombre'} />
                </th>
                <th className="sticky top-0 z-10 w-24 border-b border-slate-200 bg-white py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <SortHeaderButton column="price" label={t('subscriptions.columnPrice') ?? 'Importe'} />
                </th>
                <th className="sticky top-0 z-10 w-24 border-b border-slate-200 bg-white py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <SortHeaderButton column="startDate" label={t('subscriptions.columnStart') ?? 'Inicio'} />
                </th>
                <th className="sticky top-0 z-10 w-24 border-b border-slate-200 bg-white py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <SortHeaderButton column="nextRenewal" label={t('subscriptions.columnNext') ?? 'Próximo'} />
                </th>
                <th className="sticky top-0 z-10 w-24 border-b border-slate-200 bg-white py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <SortHeaderButton column="category" label={t('subscriptions.columnCategory') ?? 'Categoría'} />
                </th>
                <th className="sticky top-0 z-10 w-24 border-b border-slate-200 bg-white py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <span className="block w-full text-center text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">{t('subscriptions.columnActions') ?? 'Acciones'}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-sm text-slate-500">
                    {emptyListText}
                  </td>
                </tr>
              ) : (
                groupByCategory
                  ? groupedByCategory.flatMap(([categoryLabel, list]) => (
                    [
                      <tr key={`group-${categoryLabel}`} className="bg-slate-50 dark:bg-slate-800/50">
                        <td colSpan={6} className="px-3 py-2 text-left text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-200">
                          {categoryLabel} ({list.length})
                        </td>
                      </tr>,
                      ...list.map(item => renderSubscriptionRow(item, categoryLabel)),
                    ]
                  ))
                  : sorted.map(s => renderSubscriptionRow(s))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {isModalOpen ? (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-slate-950/50" onClick={closeModal} />
          <div className="relative mx-auto w-full max-w-3xl px-4 py-6">
            <div role="dialog" aria-modal="true" className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-base font-extrabold text-slate-700 dark:text-slate-200 sm:text-lg">
                <GradientText colors={SUBSCRIPTIONS_TITLE_GRADIENT_COLORS}>
                  {editing
                    ? (t('subscriptions.editSubscription') ?? 'Editar suscripción')
                    : (t('subscriptions.addSubscriptionTitle') ?? 'Añadir suscripción')}
                </GradientText>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="text-sm">
                  <div className="mb-1 font-semibold">{t('subscriptions.name') ?? 'Nombre'}</div>
                  <input
                    ref={nameInputRef}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                    value={name}
                    onChange={e => setName(e.target.value)}
                  />
                </label>

                <label className="text-sm">
                  <div className="mb-1 font-semibold">{t('subscriptions.category') ?? 'Categoría'}</div>
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      {categories.map(cat => (
                        <label key={cat} className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-2 py-1.5 text-xs dark:border-slate-700">
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            checked={selectedCategories.includes(cat)}
                            onChange={() => toggleCategorySelection(cat)}
                          />
                          <span>{cat}</span>
                        </label>
                      ))}
                    </div>

                    <div className="flex gap-2">
                      <input
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                        value={customCategory}
                        onChange={e => setCustomCategory(e.target.value)}
                        onKeyDown={e => {
                          if (e.key !== 'Enter') return
                          e.preventDefault()
                          addCustomCategory()
                        }}
                        placeholder={t('subscriptions.categoryPlaceholder') ?? 'Ej: Streaming'}
                      />
                      <button
                        type="button"
                        className="rounded-md border border-slate-300 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        onClick={addCustomCategory}
                      >
                        {t('subscriptions.addCategory') ?? 'Añadir'}
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {selectedCategories.length === 0 ? (
                        <span className="text-xs text-slate-500 dark:text-slate-400">{t('subscriptions.noCategoriesSelected') ?? 'Sin categorías seleccionadas.'}</span>
                      ) : (
                        selectedCategories.map(cat => (
                          <button
                            key={cat}
                            type="button"
                            className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600"
                            onClick={() => toggleCategorySelection(cat)}
                            title={t('common.delete') ?? 'Eliminar'}
                          >
                            <span>{cat}</span>
                            <span aria-hidden="true">×</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </label>

                <label className="text-sm">
                  <div className="mb-1 font-semibold">{t('subscriptions.amount') ?? 'Importe'}</div>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                    value={price}
                    onChange={e => setPrice(e.target.value)}
                  />
                </label>

                <label className="text-sm">
                  <div className="mb-1 font-semibold">{t('subscriptions.currency') ?? 'Moneda'}</div>
                  <select
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                    value={currency}
                    onChange={e => setCurrency(e.target.value)}
                  >
                    {MAJOR_CURRENCIES.map(c => (
                      <option key={c.code} value={c.code}>
                        {c.code} ({c.symbol}) — {c.names[language]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="text-sm">
                  <div className="mb-1 font-semibold">{t('subscriptions.period') ?? 'Periodo'}</div>
                  <select className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" value={period} onChange={e => setPeriod(e.target.value as Period)}>
                    {PERIODS.map(p => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="text-sm">
                  <div className="mb-1 font-semibold">{t('subscriptions.startDate') ?? 'Fecha inicio'}</div>
                  <input type="date" className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" value={startDate} onChange={e => setStartDate(e.target.value)} />
                </label>
              </div>

              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-base font-bold text-slate-700 dark:text-slate-200">
                  <GradientText colors={SUBSCRIPTIONS_TITLE_GRADIENT_COLORS}>{t('subscriptions.remindersTitle') ?? 'Avisos de renovación'}</GradientText>
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {(() => {
                    const days = useCustomReminder
                      ? Math.max(0, Math.min(365, Math.trunc(Number(customReminderDaysBefore))))
                      : Math.max(0, Math.trunc(Number(state.settings.calendarReminderDaysBefore ?? 1)))

                    const method: 'popup' | 'email' = useCustomReminder
                      ? (customReminderMethod === 'email' ? 'email' : 'popup')
                      : (state.settings.calendarReminderMethod === 'email' ? 'email' : 'popup')

                    if (days <= 0) {
                      return t('subscriptions.reminderSummaryNone') ?? 'No recibirás notificaciones antes de la renovación.'
                    }

                    if (method === 'email') {
                      return (
                        (days === 1
                          ? t('subscriptions.reminderSummaryEmailOne')
                          : t('subscriptions.reminderSummaryEmailMany', { days })) ??
                        `Recibirás un email ${days} días antes de la renovación.`
                      )
                    }

                    return (
                      (days === 1
                        ? t('subscriptions.reminderSummaryNotificationOne')
                        : t('subscriptions.reminderSummaryNotificationMany', { days })) ??
                      `Recibirás una notificación ${days} días antes de la renovación.`
                    )
                  })()}
                </div>

                <label className="mt-3 flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4"
                    checked={useCustomReminder}
                    onChange={e => setUseCustomReminder(e.target.checked)}
                  />
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {t('subscriptions.reminderUseCustom') ?? 'Usar recordatorio personalizado'}
                  </span>
                </label>

                {useCustomReminder ? (
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="text-xs text-slate-600 dark:text-slate-300">
                      <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">{t('subscriptions.reminderDaysBefore') ?? 'Días antes'}</div>
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={customReminderDaysBefore}
                        onChange={e => setCustomReminderDaysBefore(Math.max(0, Math.min(365, Math.trunc(Number(e.target.value)))))}
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                      />
                    </label>
                    <label className="text-xs text-slate-600 dark:text-slate-300">
                      <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">{t('subscriptions.reminderMethodLabel') ?? 'Tipo'}</div>
                      <select
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                        value={customReminderMethod}
                        onChange={e => setCustomReminderMethod(e.target.value === 'email' ? 'email' : 'popup')}
                      >
                        <option value="popup">{t('subscriptions.reminderMethodPopup') ?? 'Notificación'}</option>
                        <option value="email">{t('subscriptions.reminderMethodEmail') ?? 'Email'}</option>
                      </select>
                    </label>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!canSubmit}
                  aria-disabled={!canSubmit}
                  className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={upsert}
                >
                  {editing ? (t('common.save') ?? 'Guardar') : (t('common.add') ?? 'Añadir')}
                </button>
                <button type="button" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800" onClick={closeModal}>
                  {t('common.cancel') ?? 'Cancelar'}
                </button>
                {!canSubmit ? (
                  <div className="flex items-center text-sm text-slate-600 dark:text-slate-300">
                    {t('subscriptions.helpIncomplete') ?? 'Completa nombre, importe y fecha.'}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {detailSubscription ? (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-[2px]" onClick={() => setDetailId(null)} />
          <div className="relative mx-auto w-full max-w-2xl px-4 py-8">
            <div role="dialog" aria-modal="true" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
              <div className="relative border-b border-slate-200 bg-gradient-to-r from-indigo-500/10 via-cyan-500/10 to-emerald-500/10 px-5 py-4 dark:border-slate-800">
                <div className="text-[11px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  {t('subscriptions.detailTitle') ?? 'Detalle de suscripción'}
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <h3 className="text-lg font-black text-slate-900 dark:text-white">{detailSubscription.name}</h3>
                  <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-100">
                    {periodLabelMap[detailSubscription.period]}
                  </span>
                </div>
                <div className="mt-2 text-sm font-semibold text-indigo-700 dark:text-indigo-300">
                  {formatCurrency(detailSubscription.price, detailSubscription.currency)}
                </div>
              </div>

              <div className="space-y-4 px-5 py-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {t('subscriptions.startLabel') ?? 'Inicio'}
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                      {formatStartDate(detailSubscription.startDate, language)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {t('subscriptions.nextLabel') ?? 'Próximo'}
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                      {detailNextRenewal
                        ? detailNextRenewal.toLocaleDateString(localeForLanguage(language))
                        : (t('common.none') ?? '—')}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {t('subscriptions.category') ?? 'Categoría'}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {getSubscriptionCategories(detailSubscription).length ? (
                      getSubscriptionCategories(detailSubscription).map(cat => (
                        <span
                          key={cat}
                          className="inline-flex items-center rounded-full border border-cyan-200 bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-700 dark:border-cyan-900 dark:bg-cyan-900/30 dark:text-cyan-200"
                        >
                          {cat}
                        </span>
                      ))
                    ) : (
                      <span className="text-sm text-slate-500 dark:text-slate-400">
                        {t('common.uncategorized') ?? 'Sin categoría'}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/40">
                <button
                  type="button"
                  className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  onClick={() => setDetailId(null)}
                >
                  {t('common.cancel') ?? 'Cerrar'}
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md bg-amber-600/90 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-500/90"
                  onClick={() => {
                    setDetailId(null)
                    loadForEdit(detailSubscription)
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5z" />
                  </svg>
                  {t('common.edit') ?? 'Editar'}
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-500"
                  onClick={() => {
                    const id = detailSubscription.id
                    setDetailId(null)
                    remove(id)
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 6h18" />
                    <path d="M8 6V4h8v2" />
                    <path d="M6 6l1 14h10l1-14" />
                    <path d="M10 11v6" />
                    <path d="M14 11v6" />
                  </svg>
                  {t('common.delete') ?? 'Eliminar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
