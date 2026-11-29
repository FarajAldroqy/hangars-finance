import { useEffect, useState, type ReactNode } from 'react'
import { Field, Input, Modal, NumberInput, Select } from './ui'

export function MoneyDialog({
  open,
  onClose,
  title,
  icon,
  reasonLabel = 'السبب / البيان',
  reasonRequired = true,
  regions,
  defaultRegion,
  tone = 'primary',
  onSubmit
}: {
  open: boolean
  onClose: () => void
  title: string
  icon?: ReactNode
  reasonLabel?: string
  reasonRequired?: boolean
  regions?: { id: number; name: string }[]
  defaultRegion?: number | null
  tone?: 'primary' | 'success' | 'danger'
  onSubmit: (amount: number, reason: string, regionId: number | null) => Promise<boolean>
}) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [region, setRegion] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setAmount('')
      setReason('')
      setRegion(defaultRegion ?? regions?.[0]?.id ?? null)
    }
  }, [open, defaultRegion, regions])

  const valid = Number(amount) > 0 && (!reasonRequired || reason.trim())
  const submit = async () => {
    if (!valid) return
    setBusy(true)
    const ok = await onSubmit(Number(amount), reason, region)
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={title}
      icon={icon}
      footer={
        <>
          <button className="btn btn-soft" onClick={onClose}>إلغاء</button>
          <button className={`btn btn-${tone}`} disabled={!valid || busy} onClick={submit}>حفظ</button>
        </>
      }
    >
      <div className="space-y-4">
        {regions && (
          <Field label="المنطقة">
            <Select value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
              <option value="">عام (بدون منطقة)</option>
              {regions.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="المبلغ">
          <NumberInput autoFocus value={amount} onChange={setAmount} className="h-12 text-lg font-bold" />
        </Field>
        <Field label={reasonLabel + (reasonRequired ? '' : ' (اختياري)')}>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </Field>
      </div>
    </Modal>
  )
}
