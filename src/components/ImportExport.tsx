import { useMemo, useState } from 'react'
import type { Subscription } from '../lib/types'
import { logger } from '../lib/logger'
import { mergeImported, parseImportedSubscriptions } from '../lib/importSubscriptions'
import { useI18n } from '../lib/i18n'
import { useToast } from './Toast'

type ImportExportProps = {
  items: Subscription[]
  onImport: (items: Subscription[]) => void
  exportButtonClass?: string
  importLabelClass?: string
  containerClass?: string
}

type ImportStatus = { type: 'success' | 'error'; message: string } | null

export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function ImportExport({ items, onImport, exportButtonClass, importLabelClass, containerClass }: ImportExportProps) {
  const { t } = useI18n()
  const [status, setStatus] = useState<ImportStatus>(null)
  const toast = useToast()

  const exportFilename = useMemo(() => {
    const d = new Date()
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `subly-subscriptions-${y}${m}${day}.json`
  }, [])

  function handleExport() {
    downloadJson(exportFilename, items)
    toast.success(t('common.exported') ?? 'Exportado.')
  }

  function handleImportFile(file: File) {
    setStatus(null)
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const { items: imported, skipped } = parseImportedSubscriptions(String(reader.result ?? 'null'))
        if (imported.length === 0) throw new Error('No valid items')

        onImport(mergeImported(items, imported))
        const done = t('common.importedCount', { count: imported.length }) ?? `Importadas: ${imported.length}`
        const omitted = skipped > 0 ? ` ${t('common.importSkipped', { count: skipped })}` : ''
        setStatus({ type: 'success', message: done + omitted })
      } catch (e) {
        logger.warn('JSON import failed', { context: 'ImportExport', error: e })
        setStatus({ type: 'error', message: t('common.importFailed') ?? 'Importación fallida (JSON inválido o estructura incorrecta).' })
      }
    }
    reader.readAsText(file)
  }

  return (
    <div className={containerClass ?? 'flex items-center gap-2'}>
      <button
        type="button"
        onClick={handleExport}
        className={exportButtonClass ?? 'rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'}
      >
        {t('common.exportJson') ?? 'Exportar JSON'}
      </button>

      <label className={importLabelClass ?? 'rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'}>
        {t('common.importJson') ?? 'Importar JSON'}
        <input
          type="file"
          accept="application/json"
          className="hidden"
          onChange={e => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            handleImportFile(f)
          }}
        />
      </label>

      {status ? (
        <div className={status.type === 'error' ? 'text-sm text-rose-600 dark:text-rose-300' : 'text-sm text-emerald-700 dark:text-emerald-300'}>
          {status.message}
        </div>
      ) : null}
    </div>
  )
}
