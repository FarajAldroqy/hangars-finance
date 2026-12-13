// اختبارات سلامة البيانات: تلف ملف القاعدة، النسخ الاحتياطية، والاسترجاع عند الفتح.
// تعيد تمثيل حادثة حقيقية: ملف rental.db صار أصفاراً، وكل محاولة فتح فاشلة كانت
// تأخذ "نسخة احتياطية" من الملف التالف وتحذف نسخة سليمة حتى ضاعت كلها.
import { app } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-recovery-'))
app.setPath('userData', root)
app.setPath('documents', root)

let passed = 0
let failed = 0
function ok(cond: unknown, name: string) {
  if (cond) passed++
  else {
    failed++
    console.log('  ✗ FAIL:', name)
  }
}

process.on('unhandledRejection', (e) => { console.error(e); app.exit(1) })
app.whenReady().then(async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await import('../src/main/db')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const backup: any = await import('../src/main/backup')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recovery: any = await import('../src/main/recovery').catch(() => null)
  const property = await import('../src/main/services/property')
  const people = await import('../src/main/services/people')
  const { saveSettings } = await import('../src/main/settings')

  const file = path.join(root, 'rental.db')
  const bkDir = path.join(root, 'bk')
  saveSettings({ backup_path: bkDir })

  const zeros = (n: number) => Buffer.alloc(n)
  const exists = (f: string) => fs.existsSync(f)
  const cleanDbFiles = () => {
    for (const f of fs.readdirSync(root)) if (f.startsWith('rental.db')) fs.rmSync(path.join(root, f), { force: true })
  }
  const cleanBackups = () => fs.rmSync(bkDir, { recursive: true, force: true })
  const regionNames = () => property.listRegions().map((r: { name: string }) => r.name).sort().join(',')
  const login = () => people.login('admin', 'admin123')
  /** ما يفعله البرنامج عند الإغلاق */
  const quit = () => {
    if (backup.backupAndClose) return backup.backupAndClose()
    try { backup.createBackup() } catch { /* ignore */ }
    db.closeDatabase()
  }
  /** تشغيل البرنامج: يعيد true إن فُتحت القاعدة */
  type Info = { reason: string; backup: { file: string; time: string } | null }
  const start = async (answer: 'restore' | 'fresh' | 'quit', seen?: Info[]): Promise<boolean> => {
    if (recovery?.startDatabase) {
      return recovery.startDatabase(file, {
        choose: (info: Info) => { seen?.push(info); return answer },
        recovered: () => undefined
      })
    }
    try { await db.openDatabase(file); return true } catch { return false }
  }
  /** ينشئ نسخة احتياطية ثم يعطيها اسماً وتاريخاً محددين */
  const backupAs = (stamp: string): string => {
    const made: string = backup.createBackup()
    const to = path.join(bkDir, `backup_${stamp}.enc`)
    if (made !== to) fs.renameSync(made, to)
    const t = new Date(+stamp.slice(0, 4), +stamp.slice(4, 6) - 1, +stamp.slice(6, 8), +stamp.slice(9, 11), +stamp.slice(11, 13), +stamp.slice(13, 15))
    fs.utimesSync(to, t, t)
    return to
  }
  const validBackups = async (): Promise<string[]> => {
    const out: string[] = []
    for (const b of backup.listBackups()) {
      try { if (await db.isValidSqlite(await backup.readBackupFile(b.path))) out.push(b.name) } catch { /* invalid */ }
    }
    return out
  }

  // ------------------------------------------------------------------
  console.log('— الحادثة: ملف صفري + 5 نسخ سليمة + 8 محاولات فتح فاشلة')
  await db.openDatabase(file)
  login()
  property.createRegion('قاطع أ')
  property.createRegion('قاطع ب')
  const good = ['20261208_170000', '20261209_170000', '20261210_170000', '20261211_170000', '20261212_170000'].map(backupAs)
  db.closeDatabase()
  const size = fs.statSync(file).size
  for (const f of ['.prev', '.tmp']) fs.rmSync(file + f, { force: true }) // حالة النسخة القديمة: لا يوجد ملف سابق
  fs.writeFileSync(file, zeros(size)) // انقطاع الكهرباء: الملف صار أصفاراً
  ok((await validBackups()).length === 5, 'setup: 5 valid backups before the incident')

  for (let i = 0; i < 8; i++) {
    const opened = await start('quit')
    ok(!opened, `failed open #${i + 1} does not open a corrupt file`)
    quit()
  }
  const still = await validBackups()
  ok(still.length === 5, `all 5 good backups survive 8 failed opens (valid now: ${still.length})`)
  ok(good.every((g) => exists(g)), 'no good backup file was deleted')
  ok(backup.listBackups().length === 5, `no backup of the corrupt file was created (files: ${backup.listBackups().length})`)
  ok(fs.readFileSync(file).equals(zeros(size)), 'corrupt file left untouched for diagnosis')

  if (recovery?.startDatabase) {
    console.log('— الاسترجاع من آخر نسخة سليمة عند الفتح')
    const seen: Info[] = []
    ok(await start('restore', seen), 'restore choice opens the database')
    ok(seen.length === 1 && seen[0].reason === 'corrupt', 'user is asked once, reason = corrupt')
    ok(seen[0]?.backup?.file === good[4], 'offers the newest valid backup')
    login()
    ok(regionNames() === 'قاطع أ,قاطع ب', 'data is back after restore')
    ok(fs.readdirSync(root).some((f) => f.startsWith('rental.db.corrupt-')), 'corrupt file kept under another name')
    db.closeDatabase()

    console.log('— حالة العميل بالضبط: ملف صفري + نسخ احتياطية كلها أصفار')
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login(); property.createRegion('قاطع ج'); db.closeDatabase()
    const sz = fs.statSync(file).size
    cleanDbFiles()
    fs.writeFileSync(file, zeros(sz))
    fs.mkdirSync(bkDir, { recursive: true })
    const { fernetEncrypt } = await import('../src/main/fernet')
    for (const s of ['20261213_100534', '20261213_100645', '20261213_102801'])
      fs.writeFileSync(path.join(bkDir, `backup_${s}.enc`), fernetEncrypt(zeros(sz), backup.getKey()))
    const seen2: Info[] = []
    ok(!(await start('quit', seen2)), 'zeroed file + zeroed backups: stays closed when user quits')
    ok(seen2[0]?.backup === null, 'zeroed backups are not offered for restore')
    quit()
    ok(backup.listBackups().length === 3, 'still no new backups written')
    ok(await start('fresh'), 'user may explicitly start with an empty database')
    ok(people.login('admin', 'admin123').username === 'admin', 'fresh database has the default admin')
    ok(fs.readdirSync(root).some((f) => f.startsWith('rental.db.corrupt-')), 'zeroed file is kept, not deleted')
    db.closeDatabase()

    console.log('— الملف مفقود مع وجود نسخ سليمة / أول تشغيل')
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login(); property.createRegion('قاطع د'); backupAs('20261201_090000'); db.closeDatabase()
    cleanDbFiles()
    const seen3: Info[] = []
    ok(await start('restore', seen3), 'missing file + valid backup: restore works')
    ok(seen3[0]?.reason === 'missing' && !!seen3[0]?.backup, 'missing file is reported with the backup offer')
    login(); ok(regionNames() === 'قاطع د', 'data restored for missing file'); db.closeDatabase()
    cleanDbFiles(); cleanBackups()
    const seen4: Info[] = []
    ok(await start('quit', seen4), 'first run (nothing on disk) opens a new database')
    ok(seen4.length === 0, 'first run asks nothing')
    db.closeDatabase()

    console.log('— الحفظ الآمن والملف السابق')
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login()
    property.createRegion('ر1')
    ok(exists(file) && exists(file + '.prev') && !exists(file + '.tmp'), 'save keeps a previous copy and leaves no temp file')
    ok(await db.isValidSqlite(fs.readFileSync(file)) && (await db.isValidSqlite(fs.readFileSync(file + '.prev'))), 'both current and previous files are valid')
    property.createRegion('ر2')
    db.closeDatabase()
    // تلف الملف الحالي: نرجع تلقائياً للملف السابق
    fs.writeFileSync(file, zeros(fs.statSync(file).size))
    let from = ''
    const opened = await recovery.startDatabase(file, { choose: () => 'quit', recovered: (f: string) => { from = f } })
    ok(opened && from === 'prev', 'corrupt current file: falls back to the previous copy automatically')
    login(); ok(regionNames().includes('ر1'), 'previous copy has the data'); db.closeDatabase()

    // حفظ لم يكتمل: ملف tmp سليم أحدث من الحالي
    cleanDbFiles()
    await db.openDatabase(file); login(); property.createRegion('قديم'); db.closeDatabase()
    const older = fs.readFileSync(file)
    await db.openDatabase(file); login(); property.createRegion('جديد'); db.closeDatabase()
    const newer = fs.readFileSync(file)
    fs.writeFileSync(file, older); fs.writeFileSync(file + '.tmp', newer)
    ok(await start('quit'), 'interrupted save: opens')
    login(); ok(regionNames().includes('جديد'), 'interrupted save: the newer temp file is used'); db.closeDatabase()
    // ملف tmp ناقص (أصفار) بجانب ملف سليم: يُهمل
    fs.writeFileSync(file + '.tmp', zeros(4096))
    ok(await start('quit'), 'broken temp file: opens from the current file')
    login(); ok(regionNames().includes('جديد') && !exists(file + '.tmp'), 'broken temp file is discarded'); db.closeDatabase()
    // انقطاع بين إعادة التسميتين: الحالي مفقود والـ tmp سليم
    fs.renameSync(file, file + '.tmp'); fs.rmSync(file + '.prev', { force: true })
    ok(await start('quit'), 'missing current + valid temp: opens')
    login(); ok(regionNames().includes('جديد'), 'missing current + valid temp: data intact'); db.closeDatabase()

    console.log('— فحص الصلاحية')
    const valid = fs.readFileSync(file)
    ok(await db.isValidSqlite(valid), 'valid file accepted')
    ok(!(await db.isValidSqlite(zeros(valid.length))), 'zeroed file rejected')
    ok(!(await db.isValidSqlite(valid.subarray(0, Math.floor(valid.length / 2)))), 'truncated file rejected')
    ok(!(await db.isValidSqlite(Buffer.alloc(0))), 'empty file rejected')
    const damaged = Buffer.from(valid); damaged.fill(0xff, 4096, 4096 * 3)
    ok(!(await db.isValidSqlite(damaged)), 'file with damaged pages rejected')

    console.log('— لا نسخة احتياطية والقاعدة مغلقة')
    cleanBackups()
    let threw = false
    try { backup.createBackup() } catch { threw = true }
    ok(threw && backup.listBackups().length === 0, 'createBackup refuses when the database is not open')

    console.log('— سياسة الاحتفاظ بالنسخ: آخر 5 + نسخة لكل يوم')
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login()
    // 40 يوماً، 3 نسخ في اليوم
    const p2 = (n: number) => String(n).padStart(2, '0')
    for (let d = 0; d < 40; d++) {
      const day = new Date(2026, 9, 1 + d)
      const ds = `${day.getFullYear()}${p2(day.getMonth() + 1)}${p2(day.getDate())}`
      for (const h of ['090000', '130000', '170000']) backupAs(`${ds}_${h}`)
    }
    backup.createBackup() // يشغّل التنظيف
    const names: string[] = backup.listBackups().map((b: { name: string }) => b.name)
    const days = new Set(names.map((n) => n.slice(7, 15)))
    ok(days.size >= 30, `keeps a backup for each of the last 30 days (days kept: ${days.size})`)
    ok(names.length <= 5 + 31 + 2, `old extras are pruned (files: ${names.length})`)
    ok(names.includes('backup_20261101_170000.enc') && !names.includes('backup_20261101_090000.enc') && !names.includes('backup_20261101_130000.enc'), 'per day: the newest backup is the one kept')
    ok(!names.some((n) => n.startsWith('backup_20261001')), 'days older than the window are pruned')
    // يوم فيه نسخة كبيرة (بيانات) ثم نسخ صغيرة (قاعدة فارغة): تبقى الكبيرة
    cleanBackups()
    db.tx(() => { for (let i = 0; i < 1500; i++) property.createRegion('منطقة اختبار طويلة الاسم رقم ' + i) })
    const big = backupAs('20261120_080000')
    db.closeDatabase(); cleanDbFiles(); await db.openDatabase(file); login()
    for (const h of ['09', '10', '11', '12', '13', '14', '15']) backupAs(`20261120_${h}0000`)
    backup.createBackup()
    ok(fs.statSync(big).size > fs.statSync(path.join(bkDir, 'backup_20261120_150000.enc')).size, 'setup: the data backup is larger than the empty ones')
    ok(exists(big), 'a larger same-day backup is not evicted by smaller (emptier) ones')
    db.closeDatabase()

    console.log('— ويندوز: الملف مقفول مؤقتاً من برنامج الحماية')
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login()
    {
      const realRename = fs.renameSync
      let fails = 3
      let calls = 0
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(fs as any).renameSync = (a: string, b: string) => {
        calls++
        if (fails > 0) { fails--; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }) }
        return realRename(a, b)
      }
      let err = ''
      try { property.createRegion('مع القفل') } catch (e) { err = (e as Error).message }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(fs as any).renameSync = realRename
      ok(!err && calls > 3, `save retries when the file is briefly locked (calls: ${calls}${err ? ', error: ' + err : ''})`)
      ok(await db.isValidSqlite(fs.readFileSync(file)) && !exists(file + '.tmp'), 'file is saved correctly after the retries')
      db.closeDatabase()
      await db.openDatabase(file); login()
      ok(regionNames().includes('مع القفل'), 'data saved during the lock is there after reopen')
      db.closeDatabase()
    }

    console.log('— الاسترجاع اليدوي يحتفظ بالحالة السابقة')
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login(); property.createRegion('قبل'); const snap = db.exportBuffer()
    property.createRegion('بعد')
    await db.installDatabase(file, snap)
    login(); ok(regionNames() === 'قبل', 'installDatabase switches to the given database')
    ok(await db.isValidSqlite(fs.readFileSync(file + '.prev')), 'state before restore is kept as the previous copy')
    db.closeDatabase()

    console.log('— المجلد الإضافي خارج القرص + المفتاح بجانب النسخ + النسخ التلقائي')
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const bk2 = path.join(root, 'usb', 'bk2')
    cleanDbFiles(); cleanBackups()
    saveSettings({ backup_path2: bk2 })
    await db.openDatabase(file); login(); property.createRegion('خارجي')
    const oldKey: string = backup.getKey()
    const b1: string = backup.createBackup()
    ok(exists(path.join(bk2, path.basename(b1))), 'backup is mirrored to the second folder')
    ok(fs.readFileSync(path.join(bk2, path.basename(b1))).equals(fs.readFileSync(b1)), 'mirrored copy is identical')
    ok(exists(path.join(bkDir, 'backup.key')) && exists(path.join(bk2, 'backup.key')), 'key is saved beside the backups in both folders')
    ok(backup.backupStatus().level === 'ok', `status is ok with a working second folder (${backup.backupStatus().message})`)
    ok(backup.autoBackup() === null && backup.listBackups().length === 1, 'automatic backup is skipped when nothing changed')
    property.createRegion('تغيير')
    await sleep(1100)
    const b2: string | null = backup.autoBackup()
    ok(!!b2 && exists(path.join(bk2, path.basename(b2!))), 'automatic backup runs after a change and is mirrored')
    // المجلد الإضافي غير متاح (فلاشة مفصولة): الأساسي ينجح ويُبلَّغ عن المشكلة
    fs.writeFileSync(path.join(root, 'afile'), 'x')
    saveSettings({ backup_path2: path.join(root, 'afile', 'x') })
    property.createRegion('ثالث')
    await sleep(1100)
    let b3 = ''
    try { b3 = backup.createBackup() } catch { /* must not throw */ }
    ok(!!b3 && exists(b3), 'backup still succeeds when the second folder is unreachable')
    ok(backup.backupStatus().level === 'error', 'unreachable second folder is reported to the user')
    // عادت الفلاشة: تُنسخ إليها النسخ الناقصة
    saveSettings({ backup_path2: bk2 })
    backup.autoBackup()
    ok(exists(path.join(bk2, path.basename(b3))) && backup.backupStatus().level === 'ok', 'second folder catches up on the backups it missed')
    // بلا مجلد إضافي: نصيحة لا خطأ
    saveSettings({ backup_path2: '' })
    backup.autoBackup()
    ok(backup.backupStatus().level === 'advice', 'no second folder: user is advised to set one')
    saveSettings({ backup_path2: bk2 })
    // قبل الحذف الكبير: نسخة من الحالة الحالية
    property.createRegion('قبل الحذف')
    await sleep(1100)
    const before = backup.listBackups().length
    backup.safetyBackup()
    ok(backup.listBackups().length === before + 1, 'a safety backup is taken before destructive operations')
    db.closeDatabase()

    // تعطّل القرص: يبقى المجلد الإضافي وحده
    cleanBackups()
    const fromUsb = await backup.latestValidBackup()
    ok(!!fromUsb && fromUsb.file.startsWith(bk2), 'startup recovery finds backups in the second folder when the main one is gone')
    // جهاز آخر بمفتاح مختلف: يكفي مجلد النسخ الإضافي وحده
    const other = path.join(root, 'other-pc')
    fs.mkdirSync(other, { recursive: true })
    app.setPath('userData', other)
    saveSettings({ backup_path: path.join(other, 'bk'), backup_path2: '' })
    ok(backup.getKey() !== oldKey, 'setup: the other machine has a different key')
    const usbBuf = await backup.readBackupFile(path.join(bk2, path.basename(b3))).catch(() => null)
    ok(!!usbBuf && (await db.isAppDatabase(usbBuf)), 'a backup from the second folder opens on another machine using the key beside it')
    app.setPath('userData', root)
    saveSettings({ backup_path: bkDir, backup_path2: bk2 })
    // ضياع ملف المفتاح: يُسترجع من النسخة المحفوظة بجانب النسخ
    fs.rmSync(path.join(root, 'backup.key'), { force: true })
    ok(backup.getKey() === oldKey, 'a lost key file is recovered from the copy beside the backups')
    fs.writeFileSync(path.join(root, 'backup.key'), '\u0000\u0000\u0000\u0000')
    ok(backup.getKey() === oldKey, 'a corrupt key file is replaced from the copy beside the backups')

    console.log('— الاحتفاظ الشهري')
    saveSettings({ backup_path2: '' })
    cleanDbFiles(); cleanBackups()
    await db.openDatabase(file); login()
    for (let m = 0; m < 14; m++) {
      const d0 = new Date(2026, 10 - m, 1)
      for (const day of [3, 9, 15, 21, 27]) backupAs(`${d0.getFullYear()}${p2(d0.getMonth() + 1)}${p2(day)}_120000`)
    }
    property.createRegion('شهري')
    backup.createBackup()
    const mnames: string[] = backup.listBackups().map((b: { name: string }) => b.name)
    const monthsKept = [...new Set(mnames.map((n) => n.slice(7, 13)))].sort().reverse()
    ok(monthsKept.length === 12, `keeps backups for 12 months (months kept: ${monthsKept.length})`)
    ok(!mnames.some((n) => n.startsWith('backup_202510')), 'months older than the window are pruned')
    ok(mnames.filter((n) => n.startsWith('backup_202603')).join() === 'backup_20260327_120000.enc', 'an older month keeps exactly its newest backup')
    db.closeDatabase()
  } else {
    console.log('  (الكود الحالي بلا وحدة الاسترجاع — اختبارات الاسترجاع متخطّاة)')
  }

  console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`)
  fs.rmSync(root, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
})
