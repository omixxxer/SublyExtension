import { useState } from 'react'
import { useStore } from '../store'
import { useI18n } from '../lib/i18n'
import { ConfirmDialog } from './ConfirmDialog'
import { downloadJson } from './ImportExport'

/** Tells the user about saved entries that can't be shown, which are kept aside untouched. */
export function DamagedDataNotice() {
  const { state, getState, replaceState } = useStore()
  const { t } = useI18n()
  const [confirming, setConfirming] = useState(false)
  const damaged = state.damagedSubscriptions
  if (!damaged?.length) return null

  const button = 'rounded-md border border-amber-600 px-3 py-1.5 text-xs font-semibold hover:bg-amber-900'
  return (
    <div role="status" className="mb-4 rounded-lg border border-amber-700 bg-amber-950 p-3 text-sm text-amber-100">
      <p>{t('damaged.body', { count: damaged.length })}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => downloadJson('subly-damaged.json', damaged)}>
          {t('damaged.download')}
        </button>
        <button type="button" className={button} onClick={() => setConfirming(true)}>
          {t('damaged.discard')}
        </button>
      </div>
      {confirming ? (
        <ConfirmDialog
          title={t('damaged.discard') ?? ''}
          message={t('damaged.discardConfirm') ?? ''}
          onConfirm={() => replaceState({ ...getState(), damagedSubscriptions: undefined })}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </div>
  )
}
