import type { AppSettings, AppState, Period, Subscription } from './types'
import { logger } from './logger'
import { formatYmdLocal, parseYmdLocal } from './renewals'

const KEY = 'subly:state'

/** chrome.storage / localStorage key holding the persisted state. */
export const STATE_STORAGE_KEY = KEY

/**
 * Version of the persisted data shape. Bump it whenever a change needs existing
 * user data to be transformed, and add the matching step to MIGRATIONS.
 */
export const CURRENT_SCHEMA_VERSION = 1

/** What is actually written to storage: the app state plus its schema version. */
export type StoredState = AppState & { schemaVersion: number }

type RawState = Record<string, unknown>

/**
 * MIGRATIONS[n] upgrades data stored at schemaVersion n to n + 1.
 * Never edit or remove a released step: some users may still have data at that version.
 * Field-level cleanup that should always apply (defaults, clamping, legacy `category`)
 * stays in normalizeState, which runs after the migrations.
 */
const MIGRATIONS: Record<number, (raw: RawState) => RawState> = {
  // v0 -> v1: baseline. v0 is everything saved before data was versioned.
  0: (raw) => raw,
}

export function readSchemaVersion(input: unknown): number {
  const v = (input as { schemaVersion?: unknown } | null | undefined)?.schemaVersion
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0
}

/** Runs every pending migration on raw persisted data. Returns null for non-objects. */
export function migrateState(input: unknown): RawState | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null

  let data: RawState = { ...(input as RawState) }
  let version = readSchemaVersion(data)

  if (version > CURRENT_SCHEMA_VERSION) {
    // Data written by a newer build (e.g. a backup restored from a newer version).
    // Best effort: normalizeState keeps the fields this build understands.
    logger.warn('Stored data has a newer schema than this build', {
      context: 'migrateState',
      details: { stored: version, current: CURRENT_SCHEMA_VERSION },
    })
    return data
  }

  while (version < CURRENT_SCHEMA_VERSION) {
    const step = MIGRATIONS[version]
    if (!step) throw new Error(`Missing data migration from schema v${version}`)
    data = step(data)
    version += 1
  }
  data.schemaVersion = version
  return data
}

/** Adds the schema version to the state so it can be written to storage. */
export function serializeState(state: AppState): StoredState {
  return { ...state, schemaVersion: CURRENT_SCHEMA_VERSION }
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'es',
  currencyDisplayMode: 'original',
  baseCurrency: 'USD',
  calendarAutoSyncAll: false,
  calendarFloatingButtonEnabled: true,
  calendarReminderDaysBefore: 1,
  calendarReminderMethod: 'popup',
  onboardingCompleted: false,
  driveBackupFileId: undefined,
  driveLastBackupAt: undefined,
}

const PERIODS: Period[] = ['monthly', 'quarterly', 'semiannual', 'annual']

/** A saved entry in a shape the views can rely on, or null when that would mean inventing data. */
function readSubscription(raw: unknown): Subscription | null {
  if (!raw || typeof raw !== 'object') return null
  const sub = raw as Record<string, any>

  const name = typeof sub.name === 'string' || typeof sub.name === 'number' ? String(sub.name).trim() : ''
  const price = typeof sub.price === 'string' && sub.price.trim() ? Number(sub.price) : sub.price
  const currency = String(sub.currency ?? 'USD').trim().toUpperCase()
  const day = String(sub.startDate ?? '').slice(0, 10)
  const date = parseYmdLocal(day)

  if (!name || typeof price !== 'number' || !Number.isFinite(price)) return null
  if (!/^[A-Z]{3}$/.test(currency) || !PERIODS.includes(sub.period) || !date) return null

  const categories = Array.from(new Set(
    [...(Array.isArray(sub.categories) ? sub.categories : []), typeof sub.category === 'string' ? sub.category : '']
      .map(v => String(v || '').trim())
      .filter(Boolean),
  ))
  const { reminder, calendar } = sub

  return {
    ...sub,
    id: String(sub.id ?? '').trim() || createId(),
    name,
    price,
    currency,
    period: sub.period,
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : formatYmdLocal(date),
    categories: categories.length ? categories : undefined,
    category: categories[0],
    reminder: reminder && typeof reminder === 'object' ? reminder : undefined,
    calendar: calendar && typeof calendar.calendarId === 'string' ? calendar : undefined,
  }
}

/** Splits saved entries into usable ones and those to set aside. */
function readSubscriptions(entries: unknown[]) {
  const subscriptions: Subscription[] = []
  const damaged: unknown[] = []
  const ids = new Set<string>()
  for (const entry of entries) {
    const sub = readSubscription(entry)
    if (!sub) {
      damaged.push(entry)
      continue
    }
    // Two entries with one id would be edited and deleted together, and share one event.
    const unique = ids.has(sub.id) ? { ...sub, id: createId(), calendar: undefined } : sub
    ids.add(unique.id)
    subscriptions.push(unique)
  }
  return { subscriptions, damaged }
}

function asEntries(v: unknown): unknown[] {
  if (Array.isArray(v)) return v
  return v === undefined || v === null ? [] : [v]
}

export function normalizeState(raw: unknown): AppState {
  const input = migrateState(raw) as Partial<AppState> | null
  // Damaged entries are read again each time: a later version may understand them.
  const { subscriptions, damaged } = readSubscriptions(
    input ? [...asEntries(input.subscriptions), ...asEntries(input.damagedSubscriptions)] : asEntries(raw),
  )
  const rawSettings = (input as AppState | undefined)?.settings
  const language = rawSettings?.language === 'en' ? 'en' : 'es'
  const display = rawSettings?.currencyDisplayMode === 'convertToBase' ? 'convertToBase' : 'original'
  const savedBase = String(rawSettings?.baseCurrency ?? '').trim().toUpperCase()
  const baseCurrency = /^[A-Z]{3}$/.test(savedBase) ? savedBase : DEFAULT_SETTINGS.baseCurrency
  // It used to be on unless turned off, so saved data without the setting keeps syncing.
  const calendarAutoSyncAll = Boolean(rawSettings?.calendarAutoSyncAll ?? (input ? true : DEFAULT_SETTINGS.calendarAutoSyncAll))
  const calendarFloatingButtonEnabled = rawSettings?.calendarFloatingButtonEnabled === false ? false : true

  const toIntInRange = (v: unknown, fallback: number, min: number, max: number) => {
    const n = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(n)) return fallback
    const i = Math.trunc(n)
    if (i < min) return min
    if (i > max) return max
    return i
  }

  const calendarReminderDaysBefore = toIntInRange(
    rawSettings?.calendarReminderDaysBefore,
    DEFAULT_SETTINGS.calendarReminderDaysBefore ?? 1,
    0,
    365,
  )

  const calendarReminderMethod = rawSettings?.calendarReminderMethod === 'email' ? 'email' : 'popup'

  const onboardingCompleted = Boolean(rawSettings?.onboardingCompleted ?? DEFAULT_SETTINGS.onboardingCompleted)
  const calendarSubscriptionsCalendarId = String(rawSettings?.calendarSubscriptionsCalendarId ?? '').trim() || undefined
  const driveBackupFileId = String(rawSettings?.driveBackupFileId ?? '').trim() || undefined
  const driveLastBackupAt = String(rawSettings?.driveLastBackupAt ?? '').trim() || undefined
  return {
    subscriptions,
    settings: {
      language,
      currencyDisplayMode: display,
      baseCurrency,
      calendarAutoSyncAll,
      calendarFloatingButtonEnabled,
      calendarReminderDaysBefore,
      calendarReminderMethod,
      onboardingCompleted,
      calendarSubscriptionsCalendarId,
      driveBackupFileId,
      driveLastBackupAt,
    },
    ...(damaged.length ? { damagedSubscriptions: damaged } : {}),
  }
}

/**
 * Reads a Drive backup. Throws unless it really holds saved data: anything else would
 * normalise to an empty account and wipe the user's subscriptions.
 */
export function parseBackup(json: string): AppState {
  let parsed: any
  try {
    parsed = JSON.parse(json)
  } catch {
    parsed = null
  }
  const state = parsed?.state ?? parsed
  if (!Array.isArray(state?.subscriptions)) throw new Error('Invalid backup file')
  return normalizeState(state)
}

function isExtension() {
  return typeof chrome !== 'undefined' && !!chrome.storage?.local
}

/**
 * Reads the persisted data exactly as stored (null when nothing is saved yet).
 * Throws when storage can't be read or holds unparseable data, so callers never
 * mistake a failed read for an empty account and overwrite real data.
 */
export async function readStoredState(): Promise<unknown> {
  if (isExtension()) {
    const res = await chrome.storage.local.get([KEY])
    return res?.[KEY] ?? null
  }

  const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null
  if (!raw) return null
  return JSON.parse(raw)
}

export async function loadState(): Promise<AppState> {
  return normalizeState(await readStoredState())
}

/** Writes already-serialized state. */
export async function writeStoredState(stored: StoredState): Promise<void> {
  if (isExtension()) {
    await chrome.storage.local.set({ [KEY]: stored })
    return
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(KEY, JSON.stringify(stored))
  }
}

export async function saveState(state: AppState): Promise<void> {
  await writeStoredState(serializeState(state))
}

/**
 * Subscribes to changes of the persisted state made by other extension pages
 * (another side panel window, etc.). Returns an unsubscribe function.
 */
export function onStoredStateChanged(listener: (raw: unknown) => void): () => void {
  if (isExtension() && chrome.storage?.onChanged) {
    const handler = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local' || !changes[KEY]) return
      listener(changes[KEY].newValue ?? null)
    }
    chrome.storage.onChanged.addListener(handler)
    return () => chrome.storage.onChanged.removeListener(handler)
  }

  if (typeof window !== 'undefined') {
    // Web build: the storage event fires in other tabs of the same origin.
    const handler = (e: StorageEvent) => {
      if (e.key !== KEY) return
      try {
        listener(e.newValue ? JSON.parse(e.newValue) : null)
      } catch {
        // Ignore unparseable writes from elsewhere.
      }
    }
    window.addEventListener('storage', handler)
    return () => window.removeEventListener('storage', handler)
  }

  return () => {}
}

export function createId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}
