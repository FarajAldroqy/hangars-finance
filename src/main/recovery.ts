import fs from 'fs'
import path from 'path'
import { openDatabase, installDatabase, createFreshDatabase, DbCorruptError } from './db'
import { latestValidBackup } from './backup'

// فتح قاعدة البيانات عند بدء التشغيل مع معالجة التلف.
// الواجهة (نوافذ الحوار) تُحقن من الخارج حتى يمكن اختبار المنطق كاملاً بلا نوافذ.

export type RecoveryChoice = 'restore' | 'fresh' | 'quit'

export interface RecoveryProblem {
  /** corrupt: الملف موجود وتالف — missing: الملف مفقود مع وجود ما يدل على بيانات سابقة */
  reason: 'corrupt' | 'missing'
  /** مجلد البيانات، لعرضه على المستخدم */
  dir: string
  /** أحدث نسخة احتياطية سليمة إن وُجدت */
  backup: { file: string; time: string } | null
}

export interface RecoveryUi {
  /** ملف القاعدة تالف/مفقود ولا يمكن الرجوع تلقائياً: ماذا يريد المستخدم؟ ('restore' فقط إن وُجدت نسخة) */
  choose(problem: RecoveryProblem): RecoveryChoice
  /** الملف الحالي كان تالفاً ورجعنا تلقائياً للحالة المحفوظة بجانبه */
  recovered(from: 'tmp' | 'prev'): void
}

/** يعيد true إن فُتحت القاعدة، وfalse إن اختار المستخدم الإغلاق. لا يكتب ولا يحذف شيئاً عند الإغلاق. */
export async function startDatabase(file: string, ui: RecoveryUi): Promise<boolean> {
  let reason: 'corrupt' | 'missing'
  const anyFile = [file, file + '.tmp', file + '.prev'].some((f) => fs.existsSync(f))
  if (anyFile) {
    try {
      const r = await openDatabase(file)
      if (r.state === 'recovered' && r.from) ui.recovered(r.from)
      return true
    } catch (e) {
      if (!(e instanceof DbCorruptError)) throw e
      reason = e.reason
    }
  } else {
    reason = 'missing'
  }

  const backup = await latestValidBackup()
  if (!anyFile && !backup) {
    // لا ملفات ولا نسخ احتياطية: أول تشغيل فعلاً
    await openDatabase(file)
    return true
  }
  const choice = ui.choose({ reason, dir: path.dirname(file), backup: backup ? { file: backup.file, time: backup.mtime } : null })
  if (choice === 'restore' && backup) {
    await installDatabase(file, backup.buf)
    return true
  }
  if (choice === 'fresh') {
    await createFreshDatabase(file)
    return true
  }
  return false
}
