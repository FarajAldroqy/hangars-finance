import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { Field, Input, Modal } from './ui'
import { tryApi } from '@/lib/api'
import { useBusy } from '@/lib/hooks'

export function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [oldP, setOld] = useState('')
  const [newP, setNew] = useState('')
  const [rep, setRep] = useState('')
  const [busy, runBusy] = useBusy()

  const save = () =>
    runBusy(async () => {
      if (!oldP || !newP) return
      if (newP !== rep) {
        toast.error('كلمتا المرور غير متطابقتين')
        return
      }
      const ok = await tryApi('auth:changePassword', oldP, newP)
      if (ok !== undefined) {
        toast.success('تم تغيير كلمة المرور')
        setOld('')
        setNew('')
        setRep('')
        onClose()
      }
    })

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="تغيير كلمة المرور"
      icon={<KeyRound className="h-5 w-5" />}
      footer={
        <>
          <button className="btn btn-soft" onClick={onClose}>
            إلغاء
          </button>
          <button className="btn btn-primary" disabled={busy || !oldP || !newP} onClick={save}>
            حفظ
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="كلمة المرور الحالية">
          <Input type="password" value={oldP} onChange={(e) => setOld(e.target.value)} autoFocus />
        </Field>
        <Field label="كلمة المرور الجديدة">
          <Input type="password" value={newP} onChange={(e) => setNew(e.target.value)} />
        </Field>
        <Field label="تأكيد كلمة المرور الجديدة">
          <Input type="password" value={rep} onChange={(e) => setRep(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.repeat && save()} />
        </Field>
      </div>
    </Modal>
  )
}
