import fs from 'fs'
import path from 'path'
import { openDatabase, checkDatabaseBytes, listSafetySnapshots, snapshotDir, DatabaseCorruptError, DatabaseMissingError, type OpenReport } from './db'
import { backupFolders, backupStateTimes, backupTime, listAllBackups, newestBackupFirst, readBackupFile } from './backup'
import { syncRenameSync } from './durable'
import { logError } from './log'

// فتح قاعدة البيانات عند بدء التشغيل مع معالجة التلف.
// إن تلف ملف القاعدة أو فُقد يُبحث عن أحدث حالة سليمة بين نسخ الأمان المحلية (مجلد snapshots بجانب
// القاعدة) والنسخ الاحتياطية في المجلدين، وكل مرشّح يُفحص كاملاً قبل عرضه على المستخدم.
// الواجهة (نوافذ الحوار) تُحقن من الخارج حتى يمكن اختبار المنطق كاملاً بلا نوافذ.
// لا تُنشأ نسخة احتياطية ولا يُحذف شيء ما دامت القاعدة لم تُفتح سليمة.

export interface RecoverySource {
  kind: 'snapshot' | 'backup'
  name: string
  path: string
  /** وقت حفظ هذه الحالة */
  time: Date
}

export interface RecoveryCandidate extends RecoverySource {
  bytes: Buffer
}

export type RecoveryChoice = 'restore' | 'fresh' | 'quit'

export interface RecoveryProblem {
  /** corrupt: الملف موجود وتالف — missing: الملف مفقود مع وجود ما يدل على بيانات سابقة */
  reason: 'corrupt' | 'missing'
  /** وصف الخطأ كما ورد من طبقة البيانات */
  error: string
  /** مجلد البيانات، لعرضه على المستخدم */
  dir: string
  /** مجلدات النسخ الاحتياطية التي بُحث فيها */
  backupDirs: string[]
  /** أحدث حالة سليمة يمكن الرجوع إليها (فُحصت كاملة) إن وُجدت */
  candidate: RecoverySource | null
}

export interface RecoveryUi {
  /** ملف القاعدة تالف أو مفقود: ماذا يريد المستخدم؟ ('restore' فقط إن وُجد مرشّح) */
  choose(problem: RecoveryProblem): RecoveryChoice | Promise<RecoveryChoice>
  /** وُضعت الحالة السليمة مكان القاعدة وستُفتح الآن */
  restored(from: RecoverySource): void | Promise<void>
  /** تعذّر وضع الحالة السليمة مكان القاعدة (لم يتغيّر أي ملف) */
  restoreFailed(error: unknown): void | Promise<void>
  /** خطأ غير التلف (ملف مقفول، قرص غير متاح): true = إعادة المحاولة، false = إغلاق */
  retry(error: unknown): boolean | Promise<boolean>
}

function stampNow(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function backupSources(): Promise<RecoverySource[]> {
  try {
    return (await listAllBackups())
      .map((b) => ({ name: b.name, path: b.path, size: b.size, mtime: Date.parse(b.mtime), time: backupTime(b.name, Date.parse(b.mtime)) }))
      .sort(newestBackupFirst)
      .map((b) => ({ kind: 'backup' as const, name: b.name, path: b.path, time: new Date(b.time) }))
  } catch (e) {
    logError(e, 'recovery: list backups')
    return []
  }
}

/** ملف الحالة السابقة الذي كان يتركه الإصدار 1.0.x بجانب القاعدة، إن لم يُنقل بعد إلى نسخ الأمان */
function legacyPrevious(file: string): RecoverySource[] {
  const prev = `${file}.prev`
  try {
    const st = fs.statSync(prev)
    return st.isFile() ? [{ kind: 'snapshot', name: path.basename(prev), path: prev, time: st.mtime }] : []
  } catch {
    return []
  }
}

const QUARTER_MS = 15 * 60_000

/**
 * وقت كتابة الحالة التي تحملها نسخة أمان، بالمللي ثانية وكسورها: تاريخ ملفها (هو تاريخ الملف الرئيسي يوم كان
 * يحمل هذه الحالة، وهو نفسه ما يُسجَّل للنسخة الاحتياطية المأخوذة من تلك الحالة) ما دام يوافق الوقت الذي في
 * اسمه. الاسم يحمل ثانية ذلك التاريخ بعد تقريبه إلى المللي ثانية (فالفرق بينهما من ‎-0.5 إلى أقل من 999.5)،
 * وبالوقت المحلي، فيُقبل معه فرقٌ بمضاعفات ربع الساعة (تغيّرت المنطقة الزمنية للجهاز بعد كتابة النسخة).
 * ملف تغيّر تاريخه (تلفٌ كتب فيه، أو أداة نسخ أو مزامنة) لا يُعرف من وقته إلا ثانية اسمه: يُحسب آخرها، فلا تسبقه
 * نسخة احتياطية من الثانية نفسها. لو حُسب أولها لسبقته تلك النسخة وسبقت معه نسخ الأمان السليمة التي بعده
 * في الترتيب وهي أحدث منها.
 */
function snapshotStateMs(s: { path: string; time: Date }): number {
  const named = s.time.getTime()
  try {
    const ms = fs.statSync(s.path).mtimeMs
    const zone = Math.round((ms - named) / QUARTER_MS) * QUARTER_MS
    const rest = ms - named - zone
    if (Math.abs(zone) <= 56 * QUARTER_MS && rest >= -0.5 && rest < 999.5) return ms
  } catch {
    /* يُكتفى بوقت الاسم */
  }
  return named + 1000
}

/**
 * كل ما يمكن الاسترجاع منه، الأحدث أولاً.
 * نسخ الأمان مرتّبة برقمها التسلسلي (لا بالساعة) والنسخ الاحتياطية بوقت اسمها، وتُدمج القائمتان بمقارنة رأسيهما:
 *  - نسخة احتياطية سُجّل وقت الحالة التي تحملها (backupStateTimes): تُقارَن به مع وقت حالة نسخة الأمان،
 *    بالمللي ثانية. فنسخة أُخذت بعد آخر عملية تسبق نسخة الأمان ولو حمل اسماهما الثانية نفسها، ونسخة أُخذت
 *    لقطتها قبل عملية حُفظت أثناء كتابتها لا تسبق نسخة الأمان التي تحوي تلك العملية.
 *  - نسخة بلا وقت مسجَّل (من الإصدار 1.0.x): يُقارَن وقت اسمها بوقت اسم نسخة الأمان، كما كان.
 * عند التساوي تُقدَّم نسخة الأمان المحلية (الحالة نفسها، أو لا سبيل إلى الترجيح)، وكذلك حين لا يُعرف من وقت
 * نسخة الأمان إلا ثانيته والنسخة الاحتياطية من الثانية نفسها.
 */
export async function listRecoverySources(file: string): Promise<RecoverySource[]> {
  const snaps = [
    ...legacyPrevious(file).map((s) => ({ src: s, named: s.time.getTime(), state: s.time.getTime() })),
    ...listSafetySnapshots(file).map((s) => ({
      src: { kind: 'snapshot' as const, name: s.name, path: s.path, time: s.time },
      named: s.time.getTime(),
      state: snapshotStateMs(s)
    }))
  ]
  const states = backupStateTimes()
  const backups = (await backupSources()).map((b) => ({ src: b, named: b.time.getTime(), state: states[b.name] as number | undefined }))
  const out: RecoverySource[] = []
  let i = 0
  let j = 0
  while (i < snaps.length || j < backups.length) {
    const s = snaps[i]
    const b = backups[j]
    const snapshotFirst = !b || (!!s && (b.state !== undefined ? s.state >= b.state : s.named >= b.named))
    if (snapshotFirst) out.push(snaps[i++].src)
    else out.push(backups[j++].src)
  }
  return out
}

/** هل يوجد ما يدل على أن لهذا التثبيت بيانات سابقة؟ (فلا يُبدأ بقاعدة فارغة بصمت إن غاب ملف القاعدة) */
export async function hasPriorData(file: string): Promise<boolean> {
  try {
    if (['.running', '.prev'].some((s) => fs.existsSync(file + s))) return true
    if (listSafetySnapshots(file).length) return true
    return (await listAllBackups()).length > 0
  } catch (e) {
    logError(e, 'recovery: prior data')
    return true // عند الشك لا نبدأ بقاعدة فارغة بصمت
  }
}

/**
 * أحدث حالة سليمة يمكن الاسترجاع منها. كل مرشّح يُقرأ ويُفك تشفيره وتُفحص بنيته كاملة؛
 * التالف منها (نسخة أُخذت من قاعدة تالفة في إصدار سابق، أو ملف مبتور أو مصفّر) يُتجاوز إلى الأقدم.
 * badSnapshots: تُجمع فيه مسارات نسخ الأمان التي قُرئت وثبت تلفها (لا التي تعذّرت قراءتها).
 */
export async function findRecoveryCandidate(file: string, skip: Set<string> = new Set(), badSnapshots: string[] = []): Promise<RecoveryCandidate | null> {
  for (const src of await listRecoverySources(file)) {
    if (skip.has(src.path)) continue
    try {
      const bytes = src.kind === 'snapshot' ? await fs.promises.readFile(src.path) : await readBackupFile(src.path)
      const problem = await checkDatabaseBytes(bytes)
      if (!problem) return { ...src, bytes }
      if (src.kind === 'snapshot') badSnapshots.push(src.path)
      logError(new Error(`${src.name}: ${problem}`), 'recovery: candidate rejected')
    } catch (e) {
      logError(e, `recovery: candidate ${src.name}`)
    }
  }
  return null
}

/** يُبعد ملف القاعدة التالف باسم آخر (لا يُحذف أبداً). يعيد الاسم الجديد إن وُجد الملف */
export function setAsideDamaged(file: string): string | null {
  const tag = stampNow()
  let moved: string | null = null
  for (const f of [file, `${file}.new`]) {
    try {
      if (!fs.existsSync(f)) continue
      let target = `${f}.corrupt-${tag}`
      for (let n = 2; fs.existsSync(target); n++) target = `${f}.corrupt-${tag}_${n}`
      fs.renameSync(f, target)
      if (f === file) moved = target
    } catch (e) {
      logError(e, 'recovery: set aside damaged file')
    }
  }
  return moved
}

/**
 * نسخ أمان ثبت تلفها عند الاسترجاع: تُبعد باسم ينتهي بـ ‎.bad (لا تُحذف) فلا تُحسب بعدها ضمن نسخ الأمان.
 * لو بقيت لحجزت مكاناً بين «آخر حالتين» في سياسة الاحتفاظ وأزاحت نسخة سليمة عند أول حفظ، فلا يجد انقطاعٌ ثانٍ
 * بُعيد الاسترجاع (والكهرباء تنقطع متتابعة) إلا النسخ الاحتياطية الأقدم.
 */
export function setAsideBadSnapshots(file: string, paths: string[]): void {
  const dir = snapshotDir(file)
  for (const p of paths) {
    if (path.dirname(p) !== dir) continue // ملف ‎.prev من الإصدار السابق ليس في مجلد نسخ الأمان: يبقى كما هو
    try {
      let target = `${p}.bad`
      for (let n = 2; fs.existsSync(target); n++) target = `${p}.bad${n}`
      fs.renameSync(p, target)
    } catch (e) {
      logError(e, 'recovery: set aside damaged snapshot')
    }
  }
}

/** يضع الحالة المسترجعة مكان القاعدة: تُكتب كاملة وتُثبَّت على القرص أولاً، ثم يُبعد الملف التالف، ثم تأخذ اسمه */
export function restoreCandidate(file: string, bytes: Uint8Array): void {
  const tmp = `${file}.restore`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, bytes)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  setAsideDamaged(file)
  fs.renameSync(tmp, file)
  syncRenameSync(file)
}

/**
 * يفتح القاعدة، ويعالج تلفها أو فقدانها بسؤال المستخدم.
 * يعيد تقرير الفتح، أو null إن اختار المستخدم الإغلاق (وعندها لم يُكتب فوق أي ملف ولم يُحذف شيء).
 */
export async function startDatabase(file: string, ui: RecoveryUi): Promise<OpenReport | null> {
  const tried = new Set<string>()
  let startNew = false
  for (;;) {
    try {
      // غياب الملف في تثبيت له بيانات سابقة (نسخ أمان أو نسخ احتياطية) لا يُعالَج بقاعدة فارغة صامتة.
      // (الملف موجود: لا حاجة لفحص المجلدات — create لا أثر له إلا إن غاب الملف ولم توجد لقطة سليمة)
      const exists = fs.existsSync(file) || fs.existsSync(`${file}.new`)
      return await openDatabase(file, { create: startNew || exists || !(await hasPriorData(file)) })
    } catch (e) {
      logError(e, 'open database')
      if (!(e instanceof DatabaseCorruptError)) {
        if (!(await ui.retry(e))) return null
        continue
      }
      const missing = e instanceof DatabaseMissingError
      let cand: RecoveryCandidate | null = null
      const badSnapshots: string[] = []
      try {
        cand = await findRecoveryCandidate(file, tried, badSnapshots)
      } catch (err) {
        logError(err, 'find recovery candidate')
      }
      const source: RecoverySource | null = cand && { kind: cand.kind, name: cand.name, path: cand.path, time: cand.time }
      const choice = await ui.choose({
        reason: missing ? 'missing' : 'corrupt',
        error: (e as Error).message,
        dir: path.dirname(file),
        backupDirs: backupFolders(),
        candidate: source
      })
      if (choice === 'restore' && cand && source) {
        tried.add(cand.path)
        try {
          restoreCandidate(file, cand.bytes)
        } catch (err) {
          logError(err, 'restore candidate')
          await ui.restoreFailed(err)
          return null
        }
        // بعد أن تمّ الاسترجاع فقط (اختيار «إغلاق» لا يغيّر أي ملف)
        setAsideBadSnapshots(file, badSnapshots)
        await ui.restored(source)
        continue
      }
      if (choice === 'fresh') {
        setAsideDamaged(file) // الملف التالف يُحفظ باسم آخر ولا يُحذف
        startNew = true
        continue
      }
      return null
    }
  }
}
