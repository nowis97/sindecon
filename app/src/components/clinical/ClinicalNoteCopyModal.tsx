import { useEffect, useRef } from 'react'
import { Copy } from 'lucide-react'
import { BaseModal, PILL_BTN_PRIMARY } from '../common/DialogModal'

export interface ClinicalNoteCopyModalProps {
  isOpen: boolean
  noteText: string
  onClose: () => void
}

export function ClinicalNoteCopyModal({
  isOpen,
  noteText,
  onClose,
}: ClinicalNoteCopyModalProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!isOpen) return
    const timer = setTimeout(() => {
      ref.current?.focus()
      ref.current?.select()
    }, 30)
    return () => clearTimeout(timer)
  }, [isOpen])

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Copiar nota clínica"
      subtitle="No se pudo acceder al portapapeles automático. Selecciona y copia el texto manualmente."
      icon={<Copy className="h-5 w-5" />}
      maxWidthClass="max-w-2xl"
      footer={
        <button type="button" className={PILL_BTN_PRIMARY} onClick={onClose}>
          Cerrar
        </button>
      }
    >
      <textarea
        ref={ref}
        readOnly
        value={noteText}
        data-testid="clinical-copy-fallback-textarea"
        aria-label="Texto de nota clínica"
        className="h-80 w-full resize-y rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] p-3 font-mono text-xs leading-relaxed text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
      />
    </BaseModal>
  )
}
