import { useEffect, useId, useRef, useState } from 'react'
import { useI18n } from '../lib/i18n'

export type ConfirmDialogProps = {
  title: string
  message: string
  confirmLabel?: string
  /** The dialog stays open and disabled until this settles. */
  onConfirm: () => void | Promise<void>
  onClose: () => void
}

export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onClose }: ConfirmDialogProps) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const id = useId()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  // Start on the safe option, and give focus back when closing.
  useEffect(() => {
    const previous = document.activeElement
    cancelRef.current?.focus()
    return () => {
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) onClose()
    if (e.key !== 'Tab') return
    const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    if (!buttons?.length) return
    const edge = e.shiftKey ? buttons[0] : buttons[buttons.length - 1]
    if (document.activeElement !== edge) return
    e.preventDefault()
    ;(e.shiftKey ? buttons[buttons.length - 1] : buttons[0]).focus()
  }

  const handleConfirm = async () => {
    if (busy) return
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      onClose()
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onKeyDown={handleKeyDown}>
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-message`}
        aria-busy={busy}
        className="max-w-lg rounded-lg bg-slate-900 p-6"
      >
        <div id={`${id}-title`} className="text-lg font-semibold text-slate-100">{title}</div>
        <div id={`${id}-message`} className="mt-3 text-sm text-slate-300">{message}</div>
        <div className="mt-6 flex justify-end gap-3">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            className="rounded-md bg-slate-700 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-600 disabled:opacity-60"
            onClick={onClose}
          >
            {t('common.cancel') ?? 'Cancelar'}
          </button>
          <button
            type="button"
            disabled={busy}
            className="rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
            onClick={() => void handleConfirm()}
          >
            {confirmLabel ?? t('common.confirm') ?? 'Confirmar'}
          </button>
        </div>
      </div>
    </div>
  )
}
