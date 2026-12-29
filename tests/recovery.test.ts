// اختبارات سلامة البيانات: تلف ملف القاعدة، النسخ الاحتياطية في المجلدين، الاسترجاع عند الفتح،
// والترقية من ملفات الإصدارات السابقة (1.0.x). تُشغَّل عبر Electron: npm run test:recovery
// تعيد تمثيل حادثة حقيقية: ملف rental.db صار أصفاراً، وكل محاولة فتح فاشلة كانت
// تأخذ "نسخة احتياطية" من الملف التالف وتحذف نسخة سليمة حتى ضاعت كلها.
import { app } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import type { RecoveryProblem, RecoveryChoice } from '../src/main/recovery'
import type { OpenReport } from '../src/main/db'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hangars-recovery-'))
app.setPath('userData', root)
app.setPath('documents', root)

let passed = 0
let failed = 0
function ok(cond: unknown, name: string): void {
  if (cond) passed++
  else {
    failed++
    console.log('  ✗ FAIL:', name)
  }
}
async function rejects(fn: () => Promise<unknown>, name: string, contains?: string): Promise<void> {
  try {
    await fn()
    failed++
    console.log('  ✗ FAIL (no error):', name)
  } catch (e) {
    if (contains && !String((e as Error).message).includes(contains)) {
      failed++
      console.log('  ✗ FAIL (wrong message):', name, (e as Error).message)
    } else passed++
  }
}

process.on('unhandledRejection', (e) => {
  console.error(e)
  app.exit(1)
})
app
  .whenReady()
  .then(main)
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })

async function main(): Promise<void> {
  const db = await import('../src/main/db')
  const backup = await import('../src/main/backup')
  const recovery = await import('../src/main/recovery')
  const ipc = await import('../src/main/ipc')
  const fernet = await import('../src/main/fernet')
  const property = await import('../src/main/services/property')
  const people = await import('../src/main/services/people')
  const { saveSettings } = await import('../src/main/settings')

  const file = path.join(root, 'rental.db')
  const bkDir = path.join(root, 'bk')
  saveSettings({ backup_path: bkDir, backup_path2: '', max_backups: 5 })

  const sha = (b: Uint8Array): string => crypto.createHash('sha256').update(b).digest('hex')
  const zeros = (n: number): Buffer => Buffer.alloc(n)
  const exists = (f: string): boolean => fs.existsSync(f)
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const login = (): unknown => people.login('admin', 'admin123')
  /** عملية مستخدم كما تمر في البرنامج: داخل الطابور، وتُحفظ على القرص قبل الرد */
  const addRegion = (name: string): Promise<number> => ipc.dbJob(() => property.createRegion(name))
  const regionNames = (): string =>
    property
      .listRegions()
      .map((r) => r.name)
      .sort()
      .join(',')
  /** أسماء القواطع في محتوى ملف قاعدة (دون فتحه كقاعدة البرنامج) */
  const regionsIn = (bytes: Uint8Array): string => {
    const t = db.openTemp(bytes)
    try {
      return (t.exec('SELECT name FROM regions')[0]?.values ?? [])
        .map((v) => String(v[0]))
        .sort()
        .join(',')
    } finally {
      t.close()
    }
  }
  const cleanDbFiles = (dir = root): void => {
    for (const f of fs.readdirSync(dir)) if (f.startsWith('rental.db')) fs.rmSync(path.join(dir, f), { force: true })
    fs.rmSync(path.join(dir, 'snapshots'), { recursive: true, force: true })
  }
  const cleanBackups = (): void => fs.rmSync(bkDir, { recursive: true, force: true })
  /** أسماء ملفات مجلد وبصماتها (للتأكد أن شيئاً لم يتغيّر) */
  const dirState = (dir: string): string => {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => fs.statSync(path.join(dir, f)).isFile())
        .sort()
        .map((f) => `${f}:${sha(fs.readFileSync(path.join(dir, f)))}`)
        .join('\n')
    } catch {
      return '(no folder)'
    }
  }
  const dbState = (dir = root): string =>
    fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('rental.db'))
      .sort()
      .map((f) => `${f}:${sha(fs.readFileSync(path.join(dir, f)))}`)
      .join('\n') +
    '\n--\n' +
    dirState(path.join(dir, 'snapshots'))

  interface Seen {
    problems: RecoveryProblem[]
    events: string[]
  }
  const newSeen = (): Seen => ({ problems: [], events: [] })
  /** تشغيل البرنامج: يعيد تقرير الفتح، أو null إن لم تُفتح القاعدة */
  const start = (answer: RecoveryChoice, seen: Seen = newSeen(), f = file): Promise<OpenReport | null> =>
    recovery.startDatabase(f, {
      choose: (p) => {
        seen.problems.push(p)
        return answer
      },
      restored: (from) => {
        seen.events.push(`restored:${from.kind}:${from.name}`)
      },
      restoreFailed: () => {
        seen.events.push('restoreFailed')
      },
      retry: (e) => {
        seen.events.push(`retry:${(e as Error).message}`)
        return false
      }
    })
  /** ما كان يفعله الإصدار القديم عند الخروج بعد فشل الفتح: نسخة احتياطية ثم إغلاق */
  const oldQuit = async (): Promise<void> => {
    await backup.createBackup().catch(() => undefined)
    await db.closeDatabase()
  }
  const stampTime = (s: string): Date => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15))
  /** ينشئ نسخة احتياطية حقيقية ثم يعطيها اسماً وتاريخاً محددين */
  const backupAs = async (stamp: string): Promise<string> => {
    const made = await backup.createBackup({ force: true })
    const to = path.join(bkDir, `backup_${stamp}.enc`)
    fs.renameSync(made, to)
    const t = stampTime(stamp)
    fs.utimesSync(to, t, t)
    return to
  }
  /** نسخة من ملف نسخة موجود باسم وتاريخ آخرين (سياسة الاحتفاظ على ملفات حقيقية كثيرة بسرعة) */
  const copyAs = (src: string, stamp: string): string => {
    const to = path.join(bkDir, `backup_${stamp}.enc`)
    fs.copyFileSync(src, to)
    const t = stampTime(stamp)
    fs.utimesSync(to, t, t)
    return to
  }
  const validBackups = async (): Promise<string[]> => {
    const out: string[] = []
    for (const b of await backup.listBackups()) {
      try {
        if ((await db.checkDatabaseBytes(await backup.readBackupFile(b.path))) === null) out.push(b.name)
      } catch {
        /* غير صالحة */
      }
    }
    return out
  }
  const p2 = (n: number): string => String(n).padStart(2, '0')
  const dayStamp = (d: Date): string => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`

  // ------------------------------------------------------------------ الحادثة
  console.log('— الحادثة: ملف صفري + 5 نسخ سليمة + 8 محاولات فتح فاشلة')
  await db.openDatabase(file)
  login()
  await addRegion('قاطع أ')
  await addRegion('قاطع ب')
  const good: string[] = []
  for (const s of ['20251208_170000', '20251209_170000', '20251210_170000', '20251211_170000', '20251212_170000']) good.push(await backupAs(s))
  await db.closeDatabase()
  const size = fs.statSync(file).size
  cleanDbFiles() // حالة الإصدار القديم: لا ملف سابق ولا نسخ أمان محلية
  fs.writeFileSync(file, zeros(size)) // انقطاع الكهرباء: الملف صار أصفاراً
  ok((await validBackups()).length === 5, 'setup: 5 valid backups before the incident')
  {
    const bkBefore = dirState(bkDir)
    const dbBefore = dbState()
    let closedEvery = true
    let askedEvery = true
    for (let i = 0; i < 8; i++) {
      const seen = newSeen()
      if ((await start('quit', seen)) !== null) closedEvery = false
      if (seen.problems.length !== 1 || seen.problems[0].reason !== 'corrupt' || seen.problems[0].candidate?.path !== good[4]) askedEvery = false
      await oldQuit()
    }
    ok(closedEvery, 'a corrupt file is never opened (8 attempts)')
    ok(askedEvery, 'every attempt reports the corruption and offers the newest healthy backup')
    ok((await validBackups()).length === 5 && good.every(exists), 'all 5 good backups survive 8 failed opens')
    ok(dirState(bkDir) === bkBefore, 'no backup of the corrupt file was created and none was removed (backup folder unchanged, byte for byte)')
    ok(dbState() === dbBefore && fs.readFileSync(file).equals(zeros(size)), 'the corrupt file is left untouched for diagnosis')
    await rejects(() => backup.createBackup(), 'createBackup refuses while no healthy database is open', 'لم تُنشأ نسخة احتياطية')
  }

  console.log('— الاسترجاع من آخر نسخة سليمة عند الفتح')
  {
    const seen = newSeen()
    const rep = await start('restore', seen)
    ok(!!rep && !rep.created, 'restore choice opens the database')
    ok(seen.problems.length === 1 && seen.problems[0].reason === 'corrupt', 'user is asked once, reason = corrupt')
    ok(
      seen.problems[0]?.candidate?.kind === 'backup' && seen.problems[0].candidate.path === good[4] && seen.events.join() === `restored:backup:${path.basename(good[4])}`,
      'offers the newest valid backup and reports what was restored'
    )
    ok(seen.problems[0]?.dir === root && seen.problems[0].backupDirs.join() === bkDir, 'the question names the data folder and the backup folder')
    login()
    ok(regionNames() === 'قاطع أ,قاطع ب', 'data is back after restore')
    const aside = fs.readdirSync(root).filter((f) => f.startsWith('rental.db.corrupt-'))
    ok(aside.length === 1 && fs.readFileSync(path.join(root, aside[0])).equals(zeros(size)), 'the corrupt file is kept under another name, byte for byte')

    // نسخ الأمان المحلية: الحالة السابقة مباشرة لكل حفظ
    await addRegion('قاطع ج')
    await addRegion('قاطع د')
    const snaps = db.listSafetySnapshots(file)
    ok(snaps.length >= 2 && regionsIn(fs.readFileSync(snaps[0].path)) === 'قاطع أ,قاطع ب,قاطع ج', 'every save keeps the previous state as a local safety snapshot')
    await db.closeDatabase()
    fs.writeFileSync(file, zeros(fs.statSync(file).size))
    const seenS = newSeen()
    ok(!!(await start('restore', seenS)) && seenS.problems[0]?.candidate?.kind === 'snapshot', 'a local safety snapshot newer than every backup is the one offered')
    login()
    ok(regionNames() === 'قاطع أ,قاطع ب,قاطع ج', 'restoring the safety snapshot loses only the very last operation')

    // نسخة احتياطية أحدث من آخر نسخة أمان
    await addRegion('قاطع هـ')
    const newest = await backupAs('20991231_235959')
    await db.closeDatabase()
    fs.writeFileSync(file, zeros(fs.statSync(file).size))
    const seenB = newSeen()
    ok(!!(await start('restore', seenB)) && seenB.problems[0]?.candidate?.path === newest, 'a backup newer than the newest safety snapshot is offered instead')
    login()
    ok(regionNames() === 'قاطع أ,قاطع ب,قاطع ج,قاطع هـ', 'nothing is lost when the newest backup holds the last state')
    await db.closeDatabase()
  }

  console.log('— انقطاعات متتابعة: نسخة أمان تالفة لا تحجز مكان نسخة سليمة')
  cleanDbFiles()
  cleanBackups()
  {
    await db.openDatabase(file)
    login()
    for (const n of ['ق1', 'ق2', 'ق3', 'ق4']) await addRegion(n)
    await db.closeDatabase()
    const [top, second] = db.listSafetySnapshots(file)
    ok(regionsIn(fs.readFileSync(top.path)) === 'ق1,ق2,ق3' && regionsIn(fs.readFileSync(second.path)) === 'ق1,ق2', 'setup: the two newest safety snapshots are the two previous states')
    // انقطاع أتلف آخر ما كُتب على القرص: الملف الرئيسي وأحدث نسخة أمان معاً
    const topBytes = zeros(fs.statSync(top.path).size)
    fs.writeFileSync(file, zeros(fs.statSync(file).size))
    fs.writeFileSync(top.path, topBytes)
    const untouched = dbState()
    const seenQ = newSeen()
    ok((await start('quit', seenQ)) === null && seenQ.problems[0]?.candidate?.path === second.path && dbState() === untouched, 'the older healthy snapshot is offered, and quitting renames or changes nothing')
    const seen = newSeen()
    const rep = await start('restore', seen)
    login()
    ok(!!rep && regionNames() === 'ق1,ق2' && seen.events.join() === `restored:snapshot:${second.name}`, 'main file and newest snapshot both damaged: the older snapshot restores')
    ok(
      !exists(top.path) && exists(top.path + '.bad') && fs.readFileSync(top.path + '.bad').equals(topBytes) && !db.listSafetySnapshots(file).some((s) => s.name === top.name),
      'after the restore the damaged snapshot is set aside (kept on disk, no longer counted as a safety snapshot)'
    )
    // العمل يُستأنف بعملية واحدة ثم انقطاع ثانٍ يُتلف الملف الرئيسي وأحدث نسخة أمان من جديد
    await addRegion('ق5')
    const mid = db.listSafetySnapshots(file)
    ok(
      mid.length >= 2 && (await db.checkDatabaseBytes(fs.readFileSync(mid[0].path))) === null && (await db.checkDatabaseBytes(fs.readFileSync(mid[1].path))) === null,
      'after the next save the two newest safety snapshots are both healthy (the damaged one did not push a healthy one out)'
    )
    await db.closeDatabase()
    fs.writeFileSync(file, zeros(fs.statSync(file).size))
    fs.writeFileSync(mid[0].path, zeros(fs.statSync(mid[0].path).size))
    const seen2 = newSeen()
    const rep2 = await start('restore', seen2)
    login()
    ok(
      !!rep2 && seen2.problems[0]?.candidate?.kind === 'snapshot' && regionNames() === 'ق1,ق2',
      'a second power cut right after the restore: still restores from a local snapshot and loses only the one operation entered since'
    )
    // ملف ‎.prev تالف من الإصدار السابق: يُنقل إلى نسخ الأمان كغيره، ثم يُتجاوز عند الاسترجاع ويُبعد مع التالف
    await db.closeDatabase()
    fs.writeFileSync(file + '.prev', zeros(4096))
    fs.writeFileSync(file, zeros(fs.statSync(file).size))
    const seen3 = newSeen()
    const rep3 = await start('restore', seen3)
    login()
    const badNow = fs.readdirSync(db.snapshotDir(file)).filter((n) => n.endsWith('.bad'))
    ok(
      !!rep3 && seen3.problems[0]?.candidate?.kind === 'snapshot' && regionNames() === 'ق1,ق2' && !exists(file + '.prev') && badNow.some((n) => fs.readFileSync(path.join(db.snapshotDir(file), n)).equals(zeros(4096))),
      'a damaged 1.0.x .prev file is never restored: it is skipped and set aside with the damaged snapshots'
    )
    ok(db.listSafetySnapshots(file).length >= 1 && (await db.checkDatabaseBytes(fs.readFileSync(db.listSafetySnapshots(file)[0].path))) === null, 'and the newest safety snapshot left is a healthy one')
    await db.closeDatabase()
  }

  console.log('— نسخة احتياطية ونسخة أمان متقاربتان في الوقت: يُسترجع الأحدث منهما فعلاً')
  cleanDbFiles()
  cleanBackups()
  {
    const stampIn = (name: string): string => /(\d{8}_\d{6})/.exec(name)?.[1] ?? ''
    const damageMain = (): void => fs.writeFileSync(file, zeros(fs.statSync(file).size))
    const topSnapshot = (): { path: string; name: string } => db.listSafetySnapshots(file)[0]
    /** عمليتان ثم نسخة احتياطية، كلها في ثانية واحدة (تُعاد المحاولة إن فصل بينها تبدّل الثانية) */
    const burst = async (tag: string): Promise<{ made: string; same: boolean }> => {
      for (let attempt = 1; ; attempt++) {
        await sleep(1020 - (Date.now() % 1000))
        await addRegion(`${tag}${attempt}-1`)
        await addRegion(`${tag}${attempt}-2`)
        const made = await ipc.backupNow({ force: true })
        const same = stampIn(topSnapshot().name) === stampIn(path.basename(made))
        if (same || attempt >= 12) return { made, same }
      }
    }

    // (أ) عمليتان ونسخة احتياطية في ثانية واحدة: اسم النسخة واسم نسخة الأمان يحملان الثانية نفسها
    await db.openDatabase(file)
    login()
    await addRegion('أساس')
    const a = await burst('أ')
    const allA = regionNames()
    const inTopA = regionsIn(fs.readFileSync(topSnapshot().path))
    ok(a.same && inTopA !== allA && inTopA.split(',').length === allA.split(',').length - 1 && regionsIn(await backup.readBackupFile(a.made)) === allA, 'setup: two operations and a backup within one second — the backup holds both, the newest safety snapshot only the first')
    ok(backup.backupStateTimes()[path.basename(a.made)] === fs.statSync(file).mtimeMs, 'a backup records when the state it holds was saved (the date of the database file at that moment)')
    await db.closeDatabase()
    damageMain()
    const seenA = newSeen()
    const repA = await start('restore', seenA)
    login()
    ok(!!repA && seenA.problems[0]?.candidate?.path === a.made && regionNames() === allA, 'main file damaged: the backup taken after the last operation is restored, not the snapshot from before it, though both carry the same second')

    // (ب) عملية حُفظت بعد أخذ لقطة النسخة وقبل كتابة ملفها (الكتابة في الخلفية على قرص بطيء)
    await addRegion('ج1')
    const cap = await ipc.exclusive(() => backup.captureBackup())
    await addRegion('ج2')
    await addRegion('ج3')
    await sleep(1100)
    const late = await backup.writeBackup(cap)
    const topB = topSnapshot()
    const inTopB = regionsIn(fs.readFileSync(topB.path))
    ok(
      inTopB.includes('ج2') && !inTopB.includes('ج3') && !regionsIn(await backup.readBackupFile(late)).includes('ج2') && stampIn(path.basename(late)) <= stampIn(topB.name),
      'setup: a backup captured before two operations and written a second after them is named by its capture time; the newest safety snapshot holds the first of the two'
    )
    await db.closeDatabase()
    damageMain()
    const seenB = newSeen()
    const repB = await start('restore', seenB)
    login()
    ok(!!repB && seenB.problems[0]?.candidate?.path === topB.path && regionNames() === inTopB, 'an operation saved while a backup was being written: the safety snapshot that holds it is restored, not the older backup finished after it')

    // (ج) استرجاع يدوي لنسخة أقدم، ثم عملية واحدة، ثم تلف: يعود إلى الحالة المسترجعة لا إلى ما قبل الاسترجاع اليدوي
    const wanted = regionNames()
    const oldBackup = await ipc.backupNow({ force: true })
    await addRegion('د1')
    await ipc.dbJob(async () => {
      const buf = await backup.readBackupFile(oldBackup)
      await backup.createBackup() // كما يفعل البرنامج: نسخة من البيانات الحالية قبل الاستبدال
      await db.replaceDatabase(buf)
    })
    login()
    await addRegion('د2')
    await db.closeDatabase()
    damageMain()
    const seenC = newSeen()
    const repC = await start('restore', seenC)
    login()
    ok(
      !!repC && seenC.problems[0]?.candidate?.kind === 'snapshot' && regionNames() === wanted,
      'manual restore of an older backup, one operation, then damage: goes back to the restored data, not to the backup of what was there before the manual restore'
    )

    // (هـ) نسخة أمان تغيّر تاريخ ملفها (أداة نسخ)، أو كُتب اسمها والجهاز على منطقة زمنية أخرى
    await addRegion('ز1')
    await sleep(1100)
    await addRegion('ز2')
    const newerBackup = await ipc.backupNow({ force: true }) // تحمل ز2 (حُفظت بعد ز1 بأكثر من ثانية)؛ أحدث نسخة أمان تحمل ز1 فقط
    const allZ = regionNames()
    await db.closeDatabase()
    const sZ = topSnapshot()
    const realDate = fs.statSync(sZ.path).mtime
    const later = new Date(realDate.getTime() + 2 * 86_400_000)
    damageMain()
    fs.utimesSync(sZ.path, later, later)
    const seenZ1 = newSeen()
    ok(
      (await start('quit', seenZ1)) === null && seenZ1.problems[0]?.candidate?.path === newerBackup,
      'a safety snapshot whose file date was changed (copied by a tool) is placed by the time in its name: the newer backup is still offered'
    )
    fs.utimesSync(sZ.path, realDate, realDate)
    const plusHour = new Date(stampTime(stampIn(sZ.name)).getTime() + 3_600_000)
    const shifted = path.join(path.dirname(sZ.path), sZ.name.replace(stampIn(sZ.name), `${dayStamp(plusHour)}_${p2(plusHour.getHours())}${p2(plusHour.getMinutes())}${p2(plusHour.getSeconds())}`))
    fs.renameSync(sZ.path, shifted)
    const seenZ2 = newSeen()
    ok(
      shifted !== sZ.path && (await start('quit', seenZ2)) === null && seenZ2.problems[0]?.candidate?.path === newerBackup,
      'a safety snapshot named while the machine was on another time zone (one hour apart) is still placed by its file date'
    )
    fs.renameSync(shifted, sZ.path)
    const repZ = await start('restore', newSeen())
    login()
    ok(!!repZ && regionNames() === allZ, 'and the newer backup restores everything')

    // (و) عملية ونسخة احتياطية ثم ثلاث عمليات في ثانية واحدة، ثم تلف كتب في الملف الرئيسي وفي أحدث نسخة أمان
    //     (فتغيّر تاريخ ملفها): نسخة الأمان السليمة التي تليها أحدث من النسخة الاحتياطية، فهي التي تُسترجع
    for (let attempt = 1; ; attempt++) {
      await sleep(1020 - (Date.now() % 1000))
      await addRegion(`ح${attempt}-0`)
      const olderBackup = await ipc.backupNow({ force: true })
      await addRegion(`ح${attempt}-1`)
      await addRegion(`ح${attempt}-2`)
      await addRegion(`ح${attempt}-3`)
      const [s1, s2] = db.listSafetySnapshots(file)
      const sameSecond = stampIn(s1.name) === stampIn(path.basename(olderBackup))
      if (!sameSecond && attempt < 12) continue
      const want = regionsIn(fs.readFileSync(s2.path))
      await db.closeDatabase()
      damageMain()
      fs.writeFileSync(s1.path, zeros(fs.statSync(s1.path).size))
      // الكتابة غيّرت تاريخ الملف؛ يُضبط هنا خارج ثانية اسمه كما يكون حين يقع التلف بعد حين
      const after = new Date(Date.now() + 5000)
      fs.utimesSync(s1.path, after, after)
      const seenH = newSeen()
      const repH = await start('restore', seenH)
      login()
      ok(
        sameSecond && !!repH && seenH.problems[0]?.candidate?.path === s2.path && regionNames() === want && want.includes(`ح${attempt}-1`) && !want.includes(`ح${attempt}-2`),
        'main file and newest snapshot overwritten by the damage: the next healthy snapshot is restored, not an older backup from the same second'
      )
      break
    }

    // (ز) نسخة احتياطية ونسخة أمان تحملان الحالة نفسها: الوقت المسجَّل واحد، وتُقدَّم نسخة الأمان المحلية
    await addRegion('ط1')
    const twinBackup = await ipc.backupNow({ force: true })
    await addRegion('ط2')
    const topT = topSnapshot()
    const inTopT = regionsIn(fs.readFileSync(topT.path))
    ok(
      backup.backupStateTimes()[path.basename(twinBackup)] === fs.statSync(topT.path).mtimeMs && regionsIn(await backup.readBackupFile(twinBackup)) === inTopT,
      'a backup and the safety snapshot later kept from the same state carry the same state time'
    )
    await db.closeDatabase()
    damageMain()
    const seenT = newSeen()
    const repT = await start('restore', seenT)
    login()
    ok(!!repT && seenT.problems[0]?.candidate?.path === topT.path && regionNames() === inTopT, 'same state in a backup and in a local snapshot: the local snapshot is the one restored')

    // (ح) اسم نسخة الأمان يحمل تاريخ ملفها مقرَّباً إلى المللي ثانية: ملف كُتب قبل تمام الثانية بكسر من المللي ثانية
    //     يحمل اسمه الثانية التالية. يبقى تاريخ الملف هو المرجع، فالنسخة الاحتياطية المأخوذة بعده في تلك الثانية أحدث منه
    await addRegion('ي1')
    const edgeBackup = await ipc.backupNow({ force: true })
    const allY = regionNames()
    await db.closeDatabase()
    const sY = topSnapshot()
    const secY = Math.floor(backup.backupStateTimes()[path.basename(edgeBackup)] / 1000) * 1000
    const atY = new Date(secY)
    const edged = path.join(path.dirname(sY.path), sY.name.replace(stampIn(sY.name), `${dayStamp(atY)}_${p2(atY.getHours())}${p2(atY.getMinutes())}${p2(atY.getSeconds())}`))
    if (edged !== sY.path) fs.renameSync(sY.path, edged)
    fs.utimesSync(edged, (secY - 0.4) / 1000, (secY - 0.4) / 1000)
    const edgeMs = fs.statSync(edged).mtimeMs
    damageMain()
    const seenY = newSeen()
    const repY = await start('restore', seenY)
    login()
    ok(
      edgeMs < secY && edgeMs > secY - 0.5 && topSnapshot().path === edged && !!repY && seenY.problems[0]?.candidate?.path === edgeBackup && regionNames() === allY,
      'a safety snapshot written a fraction of a millisecond before the second in its name is still placed by its file date: the backup taken after it is restored'
    )

    // (د) نسخة بلا وقت حالة مسجَّل (من الإصدار 1.0.x) في ثانية نسخة الأمان نفسها: تُقدَّم نسخة الأمان المحلية كما كانت
    const d = await burst('هـ')
    const inTopD = regionsIn(fs.readFileSync(topSnapshot().path))
    const unknown = path.join(bkDir, `backup_${stampIn(path.basename(d.made))}_99.enc`)
    fs.renameSync(d.made, unknown)
    await db.closeDatabase()
    damageMain()
    const seenD = newSeen()
    const repD = await start('restore', seenD)
    login()
    ok(
      d.same && !!repD && seenD.problems[0]?.candidate?.kind === 'snapshot' && regionNames() === inTopD,
      'a backup with no recorded state time, named with the same second as the newest snapshot: the local snapshot is preferred (as for 1.0.x backups)'
    )

    // في الذاكرة ما لم يُحفظ بعد (تسجيل الدخول هنا خارج الطابور): اللقطة أحدث من كل ما على القرص
    const capDirty = await ipc.exclusive(() => backup.captureBackup())
    ok(db.isDirty() && capDirty.stateMs > fs.statSync(file).mtimeMs, 'a backup captured while memory holds unsaved changes counts as newer than every state on disk')

    // وقت الحالة يُحتفظ به لأحدث النسخ فقط
    await addRegion('و1')
    let newest = ''
    for (let i = 0; i < 42; i++) newest = await ipc.backupNow({ force: true })
    const times = backup.backupStateTimes()
    ok(Object.keys(times).length === 40 && times[path.basename(newest)] === fs.statSync(file).mtimeMs && !(path.basename(a.made) in times), 'state times are kept for the 40 newest backups only')
    await db.closeDatabase()
  }

  console.log('— حالة العميل بالضبط: ملف صفري + نسخ احتياطية كلها أصفار')
  cleanDbFiles()
  cleanBackups()
  await db.openDatabase(file)
  login()
  await addRegion('قاطع ج')
  await db.closeDatabase()
  {
    const sz = fs.statSync(file).size
    cleanDbFiles()
    fs.writeFileSync(file, zeros(sz))
    fs.mkdirSync(bkDir, { recursive: true })
    for (const s of ['20251213_100534', '20251213_100645', '20251213_102801'])
      fs.writeFileSync(path.join(bkDir, `backup_${s}.enc`), fernet.fernetEncrypt(zeros(sz), backup.getKey()))
    const seen = newSeen()
    ok((await start('quit', seen)) === null, 'zeroed file + zeroed backups: stays closed when the user quits')
    ok(seen.problems.length === 1 && seen.problems[0].candidate === null, 'zeroed backups are not offered for restore')
    await oldQuit()
    ok((await backup.listBackups()).length === 3, 'still no new backups written')
    ok((await start('restore')) === null && fs.readFileSync(file).equals(zeros(sz)), "answering 'restore' with nothing to restore changes nothing")
    const rep = await start('fresh')
    ok(!!rep && rep.created, 'the user may explicitly start with an empty database')
    ok(people.login('admin', 'admin123').username === 'admin' && property.listRegions().length === 0, 'the fresh database has the default admin and no data')
    const aside = fs.readdirSync(root).filter((f) => f.startsWith('rental.db.corrupt-'))
    ok(aside.length === 1 && fs.readFileSync(path.join(root, aside[0])).equals(zeros(sz)), 'the zeroed file is kept, not deleted')
    ok((await backup.listBackups()).length === 3, 'starting fresh removes no backup file')
    await db.closeDatabase()
  }

  console.log('— الملف مفقود مع وجود نسخ سليمة / أول تشغيل')
  cleanDbFiles()
  cleanBackups()
  await db.openDatabase(file)
  login()
  await addRegion('قاطع د')
  await backupAs('20251201_090000')
  await db.closeDatabase()
  cleanDbFiles()
  {
    const seen = newSeen()
    const rep = await start('restore', seen)
    ok(!!rep && !rep.created, 'missing file + valid backup: restore works')
    ok(
      seen.problems.length === 1 && seen.problems[0].reason === 'missing' && seen.problems[0].candidate?.kind === 'backup',
      'a missing file is reported with the backup offer, not silently replaced by an empty database'
    )
    login()
    ok(regionNames() === 'قاطع د', 'data restored for the missing file')
    // الملف مفقود ولم يبقَ إلا نسخ الأمان المحلية
    cleanBackups()
    await addRegion('قاطع ذ')
    await addRegion('قاطع ر')
    await db.closeDatabase()
    for (const f of fs.readdirSync(root)) if (f.startsWith('rental.db')) fs.rmSync(path.join(root, f), { force: true })
    const seen2 = newSeen()
    ok(
      (await start('quit', seen2)) === null && seen2.problems[0]?.reason === 'missing' && seen2.problems[0].candidate?.kind === 'snapshot' && !exists(file),
      'missing file with only local safety snapshots: reported, and quitting creates nothing'
    )
    ok(!!(await start('restore')), 'restore from the safety snapshot works for a missing file')
    login()
    ok(regionNames() === 'قاطع د,قاطع ذ', 'the newest safety snapshot is restored')
    await db.closeDatabase()
  }
  cleanDbFiles()
  cleanBackups()
  {
    const seen = newSeen()
    const rep = await start('quit', seen)
    ok(!!rep && rep.created && seen.problems.length === 0 && seen.events.length === 0, 'first run (nothing on disk) creates a new database and asks nothing')
    await db.closeDatabase()
  }

  console.log('— فحص الصلاحية')
  {
    const valid = fs.readFileSync(file)
    ok((await db.isValidSqlite(valid)) && (await db.checkDatabaseBytes(valid)) === null, 'valid file accepted')
    ok(!(await db.isValidSqlite(zeros(valid.length))) && (await db.checkDatabaseBytes(zeros(valid.length))) !== null, 'zeroed file rejected')
    ok(!(await db.isValidSqlite(valid.subarray(0, Math.floor(valid.length / 2)))), 'truncated file rejected')
    ok(!(await db.isValidSqlite(Buffer.alloc(0))), 'empty file rejected')
    const damaged = Buffer.from(valid)
    damaged.fill(0xff, 4096, 4096 * 3)
    ok((await db.checkDatabaseBytes(damaged)) !== null, 'file with damaged pages rejected by the full check')
    const t = db.openTemp(new Uint8Array(0))
    t.exec('CREATE TABLE stores (id INTEGER PRIMARY KEY); CREATE TABLE payments (id INTEGER PRIMARY KEY); CREATE TABLE employees (id INTEGER PRIMARY KEY);')
    const foreign = Buffer.from(t.export())
    t.close()
    ok((await db.isValidSqlite(foreign)) && (await db.checkDatabaseBytes(foreign)) !== null, 'a healthy SQLite file that is not this program’s database is rejected')
  }

  console.log('— لا نسخة احتياطية والقاعدة مغلقة')
  cleanBackups()
  await rejects(() => backup.createBackup(), 'createBackup refuses when the database is not open')
  ok((await backup.listBackups()).length === 0 && !exists(bkDir), 'nothing is written to the backup folder')

  console.log('— سياسة الاحتفاظ بالنسخ على ملفات حقيقية: آخر 5 + نسخة لكل يوم')
  cleanDbFiles()
  cleanBackups()
  await db.openDatabase(file)
  login()
  await addRegion('احتفاظ')
  {
    const seed = await backup.createBackup({ force: true })
    // 40 يوماً (1 أكتوبر – 9 نوفمبر 2025)، 3 نسخ في اليوم
    for (let d = 0; d < 40; d++) for (const h of ['090000', '130000', '170000']) copyAs(seed, `${dayStamp(new Date(2025, 9, 1 + d))}_${h}`)
    fs.rmSync(seed)
    await addRegion('تغيير')
    const trigger = await backup.createBackup() // يشغّل التنظيف
    const names = (await backup.listBackups()).map((b) => b.name)
    // المتوقع: النسخة الجديدة + آخر 5 + أحدث نسخة لكل يوم من آخر 30 يوماً فيها نسخ (اليوم + 12 أكتوبر ← 9 نوفمبر)
    const expected = new Set<string>([path.basename(trigger), 'backup_20251109_130000.enc', 'backup_20251109_090000.enc'])
    for (let d = 11; d < 40; d++) expected.add(`backup_${dayStamp(new Date(2025, 9, 1 + d))}_170000.enc`)
    ok(names.length === 32 && names.every((n) => expected.has(n)), `kept on disk: the last 5 and the newest backup of each of the last 30 days (files: ${names.length})`)
    ok(
      names.includes('backup_20251101_170000.enc') && !names.includes('backup_20251101_090000.enc') && !names.includes('backup_20251101_130000.enc'),
      'per day: the newest backup is the one kept'
    )
    ok(!names.some((n) => n.startsWith('backup_20251001') || n.startsWith('backup_20251011')), 'days older than the window are pruned')
    ok((await validBackups()).length === 32 && !fs.readdirSync(bkDir).some((f) => f.endsWith('.part')), 'every kept backup is readable and no partial file is left')

    // يوم فيه نسخة كبيرة (بيانات) ثم نسخ صغيرة (قاعدة فارغة): تبقى الكبيرة
    cleanBackups()
    await ipc.dbJob(() =>
      db.tx(() => {
        for (let i = 0; i < 1500; i++) property.createRegion('قاطع اختبار طويل الاسم رقم ' + i)
      })
    )
    const big = await backupAs('20251120_080000')
    await db.closeDatabase()
    cleanDbFiles()
    await db.openDatabase(file)
    login()
    let small = ''
    for (const h of ['09', '10', '11', '12', '13', '14', '15']) small = await backupAs(`20251120_${h}0000`)
    await addRegion('بعد التفريغ')
    await backup.createBackup()
    ok(exists(small) && fs.statSync(big).size > fs.statSync(small).size * 1.2, 'setup: the data backup is larger than the empty ones')
    ok(exists(big) && regionsIn(await backup.readBackupFile(big)).includes('قاطع اختبار طويل الاسم رقم 1499'), 'a larger same-day backup is not evicted by smaller (emptier) ones')
    await db.closeDatabase()
  }

  console.log('— الاسترجاع اليدوي يحتفظ بالحالة السابقة')
  cleanDbFiles()
  cleanBackups()
  await db.openDatabase(file)
  login()
  await addRegion('قبل')
  {
    const snap = db.exportBuffer()
    await addRegion('بعد')
    await ipc.exclusive(() => db.replaceDatabase(snap))
    login()
    ok(regionNames() === 'قبل' && regionsIn(fs.readFileSync(file)) === 'قبل', 'manual restore switches to the given database, in memory and on disk')
    const s0 = db.listSafetySnapshots(file)[0]
    ok(!!s0 && regionsIn(fs.readFileSync(s0.path)) === 'بعد,قبل', 'the state before the restore is kept as a safety snapshot')
    await rejects(() => db.replaceDatabase(zeros(8192)), 'a damaged file is refused for manual restore', 'ليس قاعدة بيانات صالحة')
    ok(regionNames() === 'قبل' && regionsIn(fs.readFileSync(file)) === 'قبل', 'and the current data stays as it was')
    await db.closeDatabase()
  }

  console.log('— المجلد الإضافي خارج القرص + المفتاح بجانب النسخ + النسخ الدوري')
  const bk2 = path.join(root, 'usb', 'bk2')
  cleanDbFiles()
  cleanBackups()
  saveSettings({ backup_path2: bk2, max_backups: 20 })
  await db.openDatabase(file)
  login()
  await addRegion('خارجي')
  const oldKey = backup.getKey()
  {
    const b1 = await backup.createBackup()
    await backup.mirrorSettled()
    ok(exists(path.join(bk2, path.basename(b1))), 'backup is mirrored to the second folder')
    ok(fs.readFileSync(path.join(bk2, path.basename(b1))).equals(fs.readFileSync(b1)), 'mirrored copy is identical')
    ok(
      fs.readFileSync(path.join(bkDir, 'backup.key'), 'utf-8').trim() === oldKey && fs.readFileSync(path.join(bk2, 'backup.key'), 'utf-8').trim() === oldKey,
      'the key is saved beside the backups in both folders'
    )
    let status = await backup.backupStatus()
    ok(status.level === 'ok' && status.count === 1 && status.dir2 === bk2 && !!status.secondAt && !!status.lastAt, `status is ok with a working second folder (${status.message})`)
    ok(!backup.backupIsStale() && (await backup.createBackup()) === b1 && (await backup.listBackups()).length === 1, 'unchanged data: the periodic backup is skipped (no duplicate)')
    await addRegion('تغيير')
    ok(backup.backupIsStale(), 'a change makes the last backup stale')
    const b2 = await ipc.backupNow()
    await backup.mirrorSettled()
    ok(b2 !== b1 && exists(path.join(bk2, path.basename(b2))) && !backup.backupIsStale(), 'the periodic backup runs after a change and is mirrored')

    // المجلد الإضافي غير متاح (فلاشة مفصولة): الأساسي ينجح ويُبلَّغ عن المشكلة
    fs.writeFileSync(path.join(root, 'afile'), 'x')
    saveSettings({ backup_path2: path.join(root, 'afile', 'x') })
    await addRegion('ثالث')
    const b3 = await backup.createBackup().catch(() => '')
    await backup.mirrorSettled()
    ok(!!b3 && exists(b3), 'backup still succeeds when the second folder is unreachable')
    status = await backup.backupStatus()
    ok(status.level === 'error' && status.message.includes('المجلد الإضافي'), 'the unreachable second folder is reported to the user')
    await addRegion('رابع')
    const b4 = await backup.createBackup()
    await backup.mirrorSettled()
    // عادت الفلاشة: تُنسخ إليها كل النسخ الناقصة دون نسخة جديدة
    saveSettings({ backup_path2: bk2 })
    const countBefore = (await backup.listBackups()).length
    await backup.syncSecondFolder()
    status = await backup.backupStatus()
    ok(
      exists(path.join(bk2, path.basename(b3))) && exists(path.join(bk2, path.basename(b4))) && status.level === 'ok' && (await backup.listBackups()).length === countBefore,
      'when the second folder is back it catches up on every backup it missed'
    )
    ok(fs.readFileSync(path.join(bk2, path.basename(b4))).equals(fs.readFileSync(b4)) && !fs.readdirSync(bk2).some((f) => f.endsWith('.part')), 'the caught-up copies are identical and complete')
    // بلا مجلد إضافي: نصيحة لا خطأ
    saveSettings({ backup_path2: '' })
    ok((await backup.backupStatus()).level === 'advice', 'no second folder: the user is advised to set one')
    saveSettings({ backup_path2: bk2 })
    // قبل الحذف الكبير: نسخة من الحالة الحالية
    await addRegion('قبل الحذف')
    const before = (await backup.listBackups()).length
    await ipc.exclusive(() => backup.safetyBackup())
    ok((await backup.listBackups()).length === before + 1, 'a safety backup is taken before destructive operations')
    await addRegion('حذف ثانٍ')
    await ipc.exclusive(() => backup.safetyBackup())
    ok((await backup.listBackups()).length === before + 1, 'safety backups are limited to one a minute')
    await backup.mirrorSettled()
    await db.closeDatabase()

    // تعطّل القرص: ضاع ملف القاعدة ونسخ الأمان والمجلد الأساسي؛ بقي المجلد الإضافي وحده
    cleanDbFiles()
    cleanBackups()
    const seen = newSeen()
    const rep = await start('restore', seen)
    const cand = seen.problems[0]?.candidate
    ok(
      !!rep && seen.problems[0]?.reason === 'missing' && cand?.kind === 'backup' && cand.path.startsWith(bk2) && seen.problems[0].backupDirs.includes(bk2),
      'startup recovery finds backups in the second folder when the main one is gone'
    )
    login()
    ok(regionNames().includes('قبل الحذف') && !regionNames().includes('حذف ثانٍ'), 'the data comes back from the second folder (up to its newest backup)')
    const listed = await backup.listBackups()
    ok(listed.length > 0 && listed.every((b) => b.path.startsWith(bk2)), 'the restore list falls back to the second folder while the main one is empty')
    await db.closeDatabase()

    // جهاز آخر بمفتاح مختلف: يكفي مجلد النسخ الإضافي وحده
    const other = path.join(root, 'other-pc')
    fs.mkdirSync(other, { recursive: true })
    app.setPath('userData', other)
    saveSettings({ backup_path: path.join(other, 'bk'), backup_path2: '' })
    ok(backup.getKey() !== oldKey, 'setup: the other machine has a different key')
    const usbName = fs
      .readdirSync(bk2)
      .filter((f) => /^backup_.*\.enc$/.test(f))
      .sort()
      .pop()!
    const usbBuf = await backup.readBackupFile(path.join(bk2, usbName)).catch(() => null)
    ok(!!usbBuf && (await db.checkDatabaseBytes(usbBuf)) === null && regionsIn(usbBuf).includes('قبل الحذف'), 'a backup from the second folder opens on another machine using the key beside it')
    app.setPath('userData', root)
    saveSettings({ backup_path: bkDir, backup_path2: bk2 })
    // ضياع ملف المفتاح ونسخته الثانية: يُسترجع من النسخة المحفوظة بجانب النسخ (هنا في المجلد الإضافي فقط)
    fs.rmSync(path.join(root, 'backup.key'), { force: true })
    fs.rmSync(path.join(root, 'backup.key.bak'), { force: true })
    ok(!exists(path.join(bkDir, 'backup.key')) && backup.getKey() === oldKey, 'a lost key file is recovered from the copy beside the backups')
    fs.writeFileSync(path.join(root, 'backup.key'), '\u0000\u0000\u0000\u0000')
    fs.writeFileSync(path.join(root, 'backup.key.bak'), '')
    ok(
      backup.getKey() === oldKey && fs.readFileSync(path.join(root, 'backup.key'), 'utf-8').trim() === oldKey && fs.readdirSync(root).some((f) => f.startsWith('backup.key.invalid-')),
      'a corrupt key file is replaced from the copy beside the backups, and the corrupt file is kept aside'
    )
  }

  console.log('— الاحتفاظ الشهري')
  saveSettings({ backup_path2: '', max_backups: 5 })
  cleanDbFiles()
  cleanBackups()
  await db.openDatabase(file)
  login()
  await addRegion('شهري')
  {
    const seed = await backup.createBackup({ force: true })
    // 14 شهراً (نوفمبر 2025 رجوعاً إلى أكتوبر 2024)، 5 نسخ في الشهر
    for (let m = 0; m < 14; m++) {
      const d0 = new Date(2025, 10 - m, 1)
      for (const day of [3, 9, 15, 21, 27]) copyAs(seed, `${d0.getFullYear()}${p2(d0.getMonth() + 1)}${p2(day)}_120000`)
    }
    fs.rmSync(seed)
    await addRegion('شهري 2')
    await backup.createBackup()
    const mnames = (await backup.listBackups()).map((b) => b.name)
    const monthsKept = [...new Set(mnames.map((n) => n.slice(7, 13)))]
    ok(monthsKept.length === 12, `keeps backups for 12 months (months kept: ${monthsKept.length})`)
    ok(!mnames.some((n) => n.startsWith('backup_2024')), 'months older than the window are pruned')
    ok(mnames.filter((n) => n.startsWith('backup_202503')).join() === 'backup_20250327_120000.enc', 'an older month keeps exactly its newest backup')
    ok(mnames.length === 35, `daily and monthly windows together (files: ${mnames.length})`)
    await db.closeDatabase()
  }

  // ------------------------------------------------------------------ الترقية من الإصدار السابق
  console.log('— الترقية من ملفات الإصدار السابق (1.0.x)')
  cleanBackups()
  const adminHash = bcrypt.hashSync('admin123', 4)
  /** ملف قاعدة كما يكتبه الإصدار 1.0.x: المخطط نفسه دون الفهارس التي أضافها هذا الإصدار */
  const legacyImage = (regions: string[]): Buffer => {
    const t = db.openTemp(new Uint8Array(0))
    try {
      t.exec(db.SCHEMA)
      t.run("INSERT INTO employees (username, password_hash, full_name, role, is_active) VALUES ('admin', ?, 'مدير النظام', 'admin', 1)", [adminHash])
      for (const r of regions) t.run('INSERT INTO regions (name) VALUES (?)', [r])
      return Buffer.from(t.export())
    } finally {
      t.close()
    }
  }
  const older = legacyImage(['قديم'])
  const mid = legacyImage(['قديم', 'أوسط'])
  const newer = legacyImage(['قديم', 'أوسط', 'جديد'])
  const MID = 'أوسط,قديم'
  const NEWER = 'أوسط,جديد,قديم'
  let legacyN = 0
  /** مجلد بيانات كما يتركه الإصدار 1.0.x: rental.db مع ‎.prev (الحالة السابقة) و‎.tmp (حفظ لم يكتمل) */
  const legacyDir = (files: { main?: Buffer; prev?: Buffer; tmp?: Buffer }): string => {
    const dir = path.join(root, `legacy-${++legacyN}`)
    fs.mkdirSync(dir, { recursive: true })
    const f = path.join(dir, 'rental.db')
    const put = (name: string, buf: Buffer | undefined, ageSec: number): void => {
      if (!buf) return
      fs.writeFileSync(name, buf)
      const t = new Date(Date.now() - ageSec * 1000)
      fs.utimesSync(name, t, t)
    }
    put(f + '.prev', files.prev, 7200)
    put(f, files.main, 3600)
    put(f + '.tmp', files.tmp, 60)
    return f
  }
  const snapShas = (f: string): string[] => db.listSafetySnapshots(f).map((s) => sha(fs.readFileSync(s.path)))
  ok(regionsIn(older) === 'قديم' && regionsIn(mid) === MID && regionsIn(newer) === NEWER && (await db.checkDatabaseBytes(mid)) === null, 'setup: 1.0.x database images')
  {
    // (أ) إغلاق نظيف في الإصدار السابق: rental.db + rental.db.prev
    const f = legacyDir({ main: mid, prev: older })
    const seen = newSeen()
    const rep = await start('quit', seen, f)
    ok(!!rep && !rep.created && !rep.unclean && !rep.discardedPending && !rep.reindexed && seen.problems.length === 0, 'a clean 1.0.x data folder opens without any question')
    login()
    ok(regionNames() === MID, 'all data is there after the upgrade')
    const snaps = db.listSafetySnapshots(f)
    ok(
      !exists(f + '.prev') && snaps.length === 2 && sha(fs.readFileSync(snaps[1].path)) === sha(older) && sha(fs.readFileSync(snaps[0].path)) === sha(mid),
      'the .prev file and the 1.0.x database itself are both kept, byte for byte, as safety snapshots'
    )
    ok(
      (await db.checkDatabaseBytes(fs.readFileSync(f))) === null && Number(db.scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_incomes_created'")) === 1,
      'the upgraded file is healthy and has the new indexes'
    )
    await addRegion('بعد الترقية')
    await db.closeDatabase()
    ok(regionsIn(fs.readFileSync(f)) === 'أوسط,بعد الترقية,قديم' && !exists(f + '.tmp') && !exists(f + '.running') && !exists(f + '.new'), 'work continues and is saved after the upgrade')
  }
  {
    // (ب) انقطاع في الإصدار السابق بعد كتابة الملف المؤقت وقبل إعادة التسمية
    const f = legacyDir({ main: mid, prev: older, tmp: newer })
    const seen = newSeen()
    const rep = await start('quit', seen, f)
    ok(!!rep && rep.unclean && !rep.discardedPending && seen.problems.length === 0, 'a 1.0.x save interrupted after writing its temp file opens without a question')
    login()
    ok(regionNames() === NEWER, 'the complete temp file (the newest state) is used')
    const shas = snapShas(f)
    ok(!exists(f + '.tmp') && !exists(f + '.prev') && !exists(f + '.new') && shas.includes(sha(mid)) && shas.includes(sha(older)), 'the file it replaced and the .prev file are kept as safety snapshots')
    await db.closeDatabase()
  }
  {
    // (ج) الملف المؤقت ناقص أو تالف (انقطاع أثناء كتابته): لا يُستعمل ولا يُحذف
    const garbled = Buffer.from(newer)
    garbled.fill(0, 4096 * 2, 4096 * 6) // ترويسة سليمة وصفحات مصفّرة (كتابة لم تُثبَّت على القرص)
    const torn: [string, Buffer][] = [
      ['truncated', Buffer.from(newer.subarray(0, 4096 * 3))],
      ['zero-filled', zeros(newer.length)],
      ['valid header, zeroed pages', garbled]
    ]
    for (const [label, bytes] of torn) {
      const f = legacyDir({ main: mid, prev: older, tmp: bytes })
      const seen = newSeen()
      const rep = await start('quit', seen, f)
      login()
      ok(!!rep && rep.discardedPending && seen.problems.length === 0 && regionNames() === MID, `a ${label} 1.0.x temp file is not used: the healthy main file opens`)
      ok(exists(f + '.new.bad') && sha(fs.readFileSync(f + '.new.bad')) === sha(bytes) && !exists(f + '.tmp') && !exists(f + '.new'), `the ${label} temp file is set aside, not deleted`)
      await db.closeDatabase()
    }
    // ملف SQLite سليم لكنه ليس قاعدة البرنامج لا يأخذ مكان الملف الرئيسي أبداً
    const t = db.openTemp(new Uint8Array(0))
    t.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);')
    const alien = Buffer.from(t.export())
    t.close()
    const f = legacyDir({ main: mid, tmp: alien })
    const rep = await start('quit', newSeen(), f)
    login()
    ok(!!rep && rep.discardedPending && regionNames() === MID && exists(f + '.new.bad'), 'a healthy SQLite file that is not this program’s database never replaces the main file')
    await db.closeDatabase()
  }
  {
    // (د) انقطاع بين إعادتَي التسمية: الملف الرئيسي غائب، المؤقت مكتمل، والسابق موجود
    const f = legacyDir({ prev: mid, tmp: newer })
    const seen = newSeen()
    const rep = await start('quit', seen, f)
    ok(!!rep && !rep.created && seen.problems.length === 0, 'main file missing + complete temp file: opens without a question')
    login()
    ok(regionNames() === NEWER && snapShas(f).includes(sha(mid)), 'data intact, and the previous state is kept as a safety snapshot')
    await db.closeDatabase()
    // الحالة نفسها بلا ملف سابق
    const f2 = legacyDir({ tmp: newer })
    const rep2 = await start('quit', newSeen(), f2)
    login()
    ok(!!rep2 && !rep2.created && regionNames() === NEWER, 'main file missing + complete temp file only: data intact')
    await db.closeDatabase()
  }
  {
    // (هـ) الملف الرئيسي غائب ولم يبقَ إلا الملف السابق: لا قاعدة فارغة بصمت
    const f = legacyDir({ prev: mid })
    const seen = newSeen()
    ok(
      (await start('quit', seen, f)) === null && seen.problems.length === 1 && seen.problems[0].reason === 'missing' && seen.problems[0].candidate?.kind === 'snapshot' && !exists(f),
      'main file missing with only the .prev file: reported, never replaced silently by an empty database'
    )
    const seen2 = newSeen()
    const rep = await start('restore', seen2, f)
    login()
    ok(!!rep && !rep.created && seen2.problems.length === 1 && regionNames() === MID, 'quitting deleted nothing: the previous state is still offered and restores')
    await db.closeDatabase()
  }
  {
    // (و) الملف الرئيسي أصفار والملف السابق سليم
    const f = legacyDir({ main: zeros(mid.length), prev: mid })
    const seen = newSeen()
    const rep = await start('restore', seen, f)
    login()
    ok(!!rep && seen.problems.length === 1 && seen.problems[0].reason === 'corrupt' && seen.problems[0].candidate?.kind === 'snapshot' && regionNames() === MID, 'zeroed main file + healthy .prev: the previous state is offered and restores')
    const aside = fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('rental.db.corrupt-'))
    ok(aside.length === 1 && fs.readFileSync(path.join(path.dirname(f), aside[0])).equals(zeros(mid.length)), 'the zeroed file is kept aside')
    await db.closeDatabase()
  }
  {
    // (ز) الملف الرئيسي غائب والمؤقت تالف والسابق سليم
    const f = legacyDir({ prev: mid, tmp: zeros(newer.length) })
    const seen = newSeen()
    const rep = await start('restore', seen, f)
    login()
    ok(!!rep && !rep.created && seen.problems.length === 1 && seen.problems[0].candidate?.kind === 'snapshot' && regionNames() === MID && exists(f + '.new.bad'), 'main missing + torn temp file + healthy .prev: the previous state restores')
    await db.closeDatabase()
  }
  {
    // (ح) ملف مؤقت تركه هذا الإصدار (علامة التشغيل موجودة) كتابةٌ لم تكتمل: لا يُعتمد حتى لو كان سليماً
    const f = legacyDir({ main: mid, tmp: older })
    fs.writeFileSync(f + '.running', '1')
    const rep = await start('quit', newSeen(), f)
    login()
    ok(!!rep && rep.unclean && !rep.discardedPending && regionNames() === MID && !exists(f + '.tmp'), 'a temp file left by this version (running marker present) is never used in place of the main file')

    // إغلاق عادي فشل فيه الحفظ العادي ونجح حفظ الطوارئ: لا يبقى ملف مؤقت يُحسب لاحقاً ملفاً من الإصدار السابق
    const realRename = fs.renameSync
    const realRm = fs.rmSync
    const failTmpRename = ((a: fs.PathLike, b: fs.PathLike) => {
      if (String(a).endsWith('rental.db.tmp')) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' })
      return realRename(a, b)
    }) as typeof fs.renameSync
    property.createRegion('قبل الإغلاق')
    fs.renameSync = failTmpRename
    try {
      await db.closeDatabase()
    } finally {
      fs.renameSync = realRename
    }
    ok(!exists(f + '.tmp') && !exists(f + '.running') && regionsIn(fs.readFileSync(f)) === 'أوسط,قبل الإغلاق,قديم', 'a close whose normal save failed still saves (emergency path) and leaves no temp file behind')
    const rep2 = await start('quit', newSeen(), f)
    login()
    ok(!!rep2 && !rep2.unclean && !rep2.discardedPending && regionNames() === 'أوسط,قبل الإغلاق,قديم', 'the next start is clean and has the last operation')
    // الملف المؤقت تعذّر حذفه (مقفول): تبقى علامة التشغيل فلا يُعتمد عند التشغيل القادم
    property.createRegion('مع القفل')
    fs.renameSync = failTmpRename
    fs.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => {
      if (String(p).endsWith('rental.db.tmp')) throw Object.assign(new Error('EPERM: operation not permitted, unlink'), { code: 'EPERM' })
      return realRm(p, o)
    }) as typeof fs.rmSync
    try {
      await db.closeDatabase()
    } finally {
      fs.renameSync = realRename
      fs.rmSync = realRm
    }
    ok(exists(f + '.tmp') && exists(f + '.running') && regionsIn(fs.readFileSync(f)).includes('مع القفل'), 'if the leftover temp file cannot be deleted the running marker stays')
    fs.writeFileSync(f + '.tmp', older) // أسوأ حالة: ملف مؤقت سليم لكنه أقدم من القاعدة
    const rep3 = await start('quit', newSeen(), f)
    login()
    ok(!!rep3 && rep3.unclean && regionNames() === 'أوسط,قبل الإغلاق,قديم,مع القفل' && !exists(f + '.tmp'), 'so a stale temp file can never replace newer data')
    await db.closeDatabase()
  }
  {
    // (ط) رجوع إلى الإصدار السابق ثم تحديث من جديد: لقطة معلّقة بقيت من جلسةٍ لهذا الإصدار انقطعت قبل الرجوع
    // أقدم مما كتبه الإصدار السابق بعدها (وجود ‎.prev دليل أنه كتب)، فلا تأخذ مكان الملف الرئيسي
    const f = legacyDir({ main: newer, prev: mid })
    fs.writeFileSync(f + '.new', older)
    fs.writeFileSync(f + '.running', '1')
    const seen = newSeen()
    const rep = await start('quit', seen, f)
    login()
    ok(!!rep && seen.problems.length === 0 && !rep.discardedPending && regionNames() === NEWER, 'after going back to 1.0.x and updating again, a pending snapshot older than the 1.0.x work never replaces it')
    ok(
      !exists(f + '.new') && exists(f + '.new.stale') && sha(fs.readFileSync(f + '.new.stale')) === sha(older) && snapShas(f).includes(sha(mid)),
      'the outdated snapshot is set aside, not deleted, and the .prev file is kept as a safety snapshot'
    )
    await db.closeDatabase()
    // إن تعذّر إبعاد اللقطة القديمة (ملف مقفول) يتوقف الفتح ولا يتغيّر شيء، بدل أن تحلّ محل بيانات أحدث
    const f2 = legacyDir({ main: newer, prev: mid })
    fs.writeFileSync(f2 + '.new', older)
    const realRename = fs.renameSync
    fs.renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
      if (String(a).endsWith('rental.db.new')) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' })
      return realRename(a, b)
    }) as typeof fs.renameSync
    const seen2 = newSeen()
    let rep2: OpenReport | null
    try {
      rep2 = await start('quit', seen2, f2)
    } finally {
      fs.renameSync = realRename
    }
    ok(
      rep2 === null && seen2.problems.length === 0 && seen2.events.length === 1 && seen2.events[0].startsWith('retry:') && sha(fs.readFileSync(f2)) === sha(newer) && sha(fs.readFileSync(f2 + '.new')) === sha(older),
      'if the outdated snapshot cannot be moved aside the program stops with an error and changes nothing'
    )
    const rep3 = await start('quit', newSeen(), f2)
    login()
    ok(!!rep3 && regionNames() === NEWER && exists(f2 + '.new.stale'), 'and the next start (file no longer locked) opens the newer data')
    await db.closeDatabase()
    // المقارنة: اللقطة المعلّقة نفسها دون أي أثر للإصدار السابق هي آخر حفظ مكتمل، فتُعتمد
    const g = legacyDir({ main: mid })
    fs.writeFileSync(g + '.new', newer)
    fs.writeFileSync(g + '.running', '1')
    const rep4 = await start('quit', newSeen(), g)
    login()
    ok(!!rep4 && rep4.unclean && !rep4.discardedPending && regionNames() === NEWER && !exists(g + '.new') && !exists(g + '.new.stale'), 'with no 1.0.x file beside it, a complete pending snapshot is the last save and is used')
    await db.closeDatabase()
  }

  // ------------------------------------------------------------------ النسخ لا يوقف العمل
  console.log('— النسخ الاحتياطي لا يوقف العمل')
  cleanDbFiles()
  cleanBackups()
  saveSettings({ backup_path2: '', max_backups: 20 })
  await db.openDatabase(file)
  login()
  await addRegion('أساس')
  {
    // اللقطة تؤخذ في لحظة داخل الطابور، والكتابة خارجه
    const cap = await ipc.exclusive(() => backup.captureBackup())
    await addRegion('بعد اللقطة')
    const outA = await backup.writeBackup(cap)
    ok(regionsIn(await backup.readBackupFile(outA)) === 'أساس' && backup.backupIsStale(), 'a backup holds the state at the moment it was captured, and later changes make it stale')

    // قرص نسخ بطيء: عمليات المستخدم لا تنتظر
    const realOpen = fs.promises.open
    let delayed = 0
    fs.promises.open = (async (...a: unknown[]) => {
      if (String(a[0]).endsWith('.enc.part') && a[1] === 'w') {
        delayed++
        await sleep(500)
      }
      return (realOpen as (...x: unknown[]) => unknown).apply(fs.promises, a)
    }) as typeof fs.promises.open
    try {
      let backupDone = false
      const pb = ipc.backupNow({ force: true }).then((f) => {
        backupDone = true
        return f
      })
      const t0 = Date.now()
      await addRegion('أثناء النسخ')
      const took = Date.now() - t0
      ok(!backupDone && delayed === 1, `a user operation is saved while a slow backup is still being written (${took}ms)`)
      ok(regionsIn(fs.readFileSync(file)).includes('أثناء النسخ'), 'and it is on disk before the backup finishes')
      const outB = await pb
      ok(backupDone && regionsIn(await backup.readBackupFile(outB)) === 'أساس,بعد اللقطة', 'the slow backup completes with the state captured when it started')
    } finally {
      fs.promises.open = realOpen
    }

    // مجلد إضافي بطيء (فلاشة/شبكة): النسخة الأساسية لا تنتظره
    const bk3 = path.join(root, 'slow-usb')
    saveSettings({ backup_path2: bk3 })
    const realCopy = fs.promises.copyFile
    fs.promises.copyFile = (async (...a: unknown[]) => {
      if (String(a[1]).startsWith(bk3)) await sleep(300)
      return (realCopy as (...x: unknown[]) => unknown).apply(fs.promises, a)
    }) as typeof fs.promises.copyFile
    try {
      const outC = await backup.createBackup()
      const inSecond = (): boolean => exists(path.join(bk3, path.basename(outC)))
      ok(exists(outC) && !inSecond(), 'the backup is complete before a slow second folder has received its copy')
      await addRegion('لا ينتظر الفلاشة')
      ok(!inSecond() && regionsIn(fs.readFileSync(file)).includes('لا ينتظر الفلاشة'), 'user operations do not wait for the slow second folder either')
      await backup.mirrorSettled()
      ok(inSecond() && fs.readFileSync(path.join(bk3, path.basename(outC))).equals(fs.readFileSync(outC)), 'the copy arrives in the background and is identical')
      ok(fs.readdirSync(bkDir).filter((f) => f.endsWith('.enc')).every((f) => exists(path.join(bk3, f))), 'every earlier backup is copied too')
    } finally {
      fs.promises.copyFile = realCopy
    }

    // نسختان في اللحظة نفسها
    saveSettings({ backup_path2: '' })
    const [c1, c2] = await Promise.all([backup.createBackup({ force: true }), backup.createBackup({ force: true })])
    ok(
      c1 !== c2 && exists(c1) && exists(c2) && (await backup.readBackupFile(c1)).equals(await backup.readBackupFile(c2)) && !fs.readdirSync(bkDir).some((f) => f.endsWith('.part')),
      'simultaneous backups are written one after the other into distinct, complete files'
    )

    // مجلد النسخ الأساسي لا يقبل الكتابة
    fs.writeFileSync(path.join(root, 'afile'), 'x')
    saveSettings({ backup_path: path.join(root, 'afile', 'bk') })
    await addRegion('فشل النسخ')
    await rejects(() => ipc.backupNow(), 'a backup that cannot be written fails loudly')
    const st = await backup.backupStatus()
    ok(st.level === 'error' && st.message.includes('فشل آخر نسخ احتياطي'), 'the failure is shown in the backup status')
    ok(regionNames().includes('فشل النسخ') && regionsIn(fs.readFileSync(file)).includes('فشل النسخ'), 'the data itself is unaffected by a failed backup')
    saveSettings({ backup_path: bkDir })
    const outD = await ipc.backupNow()
    ok(exists(outD) && (await backup.backupStatus()).level !== 'error', 'the warning clears after the next successful backup')
    await db.closeDatabase()
  }

  // هذا القسم يبقى الأخير: بعد أول رابط ثابت يفشل يكتفي البرنامج بالنسخ الكامل حتى إغلاقه
  console.log('— قرص بلا روابط ثابتة (exFAT أو مجلد شبكة): نسخة الأمان نسخٌ كامل يحمل تاريخ أصله')
  cleanDbFiles()
  cleanBackups()
  {
    const realLink = fs.linkSync
    let refused = 0
    fs.linkSync = (() => {
      refused++
      throw Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' })
    }) as typeof fs.linkSync
    try {
      await db.openDatabase(file)
      const before = fs.statSync(file)
      const bytesBefore = fs.readFileSync(file)
      login()
      await addRegion('ن1')
      const snaps1 = db.listSafetySnapshots(file)
      const copy = snaps1[0]
      const copySt = fs.statSync(copy.path)
      ok(refused === 1 && snaps1.length === 1 && fs.readFileSync(copy.path).equals(bytesBefore) && copySt.nlink === 1, 'without hard links the previous state is kept as a full copy')
      ok(
        copySt.mtime.getTime() === before.mtime.getTime() && copy.time.getTime() === Math.floor(before.mtime.getTime() / 1000) * 1000 && Math.abs(copySt.mtimeMs - before.mtimeMs) < 1,
        'the copy carries the date of the file it was copied from (to the millisecond), and its name the same second'
      )
      await addRegion('ن2')
      ok(db.listSafetySnapshots(file).length === 1 && refused === 1 && !fs.readdirSync(path.join(root, 'snapshots')).some((f) => f.endsWith('.part')), 'full copies are spaced out: the next save right after does not copy the whole file again')
      ok(regionsIn(fs.readFileSync(file)) === 'ن1,ن2', 'and saving itself is unaffected')
      const outN = await ipc.backupNow({ force: true })
      await addRegion('ن3')
      await db.closeDatabase()
      fs.writeFileSync(file, zeros(fs.statSync(file).size))
      const seenN = newSeen()
      const repN = await start('restore', seenN)
      login()
      ok(!!repN && seenN.problems[0]?.candidate?.path === outN && regionNames() === 'ن1,ن2', 'damage on such a disk: the backup (newer than the spaced copy) is restored')
      await db.closeDatabase()
      fs.writeFileSync(file, zeros(fs.statSync(file).size))
      cleanBackups()
      const seenM = newSeen()
      const repM = await start('restore', seenM)
      ok(!!repM && seenM.problems[0]?.candidate?.path === copy.path && regionsIn(fs.readFileSync(file)) === regionsIn(bytesBefore), 'and with no backup at all the full copy itself restores the state it holds')
      await db.closeDatabase()
    } finally {
      fs.linkSync = realLink
    }
  }

  console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`)
  fs.rmSync(root, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
}
