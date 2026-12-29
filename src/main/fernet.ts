import crypto from 'crypto'
import fs from 'fs'

// تنفيذ معيار Fernet (متوافق مع مكتبة cryptography في بايثون)
// كي تستطيع النسخة الجديدة قراءة النسخ الاحتياطية .enc الصادرة من النظام القديم.

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function b64urlEncode(b: Buffer): string {
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
}

function split(key: string): { sign: Buffer; enc: Buffer } {
  const k = b64urlDecode(key.trim())
  if (k.length !== 32) throw new Error('مفتاح التشفير غير صالح')
  return { sign: k.subarray(0, 16), enc: k.subarray(16) }
}

export function generateKey(): string {
  return b64urlEncode(crypto.randomBytes(32))
}

export function fernetEncrypt(data: Buffer, key: string): Buffer {
  const { sign, enc } = split(key)
  const iv = crypto.randomBytes(16)
  const ts = Buffer.alloc(8)
  ts.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)))
  const cipher = crypto.createCipheriv('aes-128-cbc', enc, iv)
  const ct = Buffer.concat([cipher.update(data), cipher.final()])
  const body = Buffer.concat([Buffer.from([0x80]), ts, iv, ct])
  const mac = crypto.createHmac('sha256', sign).update(body).digest()
  return Buffer.from(b64urlEncode(Buffer.concat([body, mac])), 'ascii')
}

const CHUNK = 1024 * 1024

/**
 * تشفير Fernet مباشرة إلى ملف على دفعات (1 ميغابايت) دون حجب العملية الرئيسية
 * ودون نسخ القاعدة كاملة عدة مرات في الذاكرة. الناتج مطابق تماماً لصيغة fernetEncrypt.
 */
export async function fernetEncryptToFile(data: Uint8Array, key: string, file: string): Promise<void> {
  const { sign, enc } = split(key)
  const iv = crypto.randomBytes(16)
  const head = Buffer.alloc(25)
  head[0] = 0x80
  head.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 1)
  iv.copy(head, 9)
  const cipher = crypto.createCipheriv('aes-128-cbc', enc, iv)
  const hmac = crypto.createHmac('sha256', sign)
  const fh = await fs.promises.open(file, 'w')
  let ok = false
  try {
    // base64 يُرمَّز على ثلاثيات؛ نحتفظ بالبايتات الزائدة للدفعة التالية
    let carry: Buffer = Buffer.alloc(0)
    const push = async (bin: Buffer, last = false): Promise<void> => {
      const buf = carry.length ? Buffer.concat([carry, bin]) : bin
      const n = last ? buf.length : buf.length - (buf.length % 3)
      carry = Buffer.from(buf.subarray(n))
      if (n) await fh.appendFile(last ? b64urlEncode(buf.subarray(0, n)) : buf.subarray(0, n).toString('base64url'), 'latin1')
    }
    hmac.update(head)
    await push(head)
    for (let off = 0; off < data.length; off += CHUNK) {
      const ct = cipher.update(data.subarray(off, off + CHUNK))
      hmac.update(ct)
      await push(ct)
      await new Promise<void>((r) => setImmediate(r))
    }
    const fin = cipher.final()
    hmac.update(fin)
    await push(fin)
    await push(hmac.digest(), true)
    await fh.sync()
    ok = true
  } finally {
    await fh.close()
    if (!ok) await fs.promises.rm(file, { force: true }).catch(() => undefined)
  }
}

const tick = (): Promise<void> => new Promise<void>((r) => setImmediate(r))

/** يتأكد أن النص مفتاح Fernet صالح (32 بايت بترميز base64) */
export function isValidKey(key: string): boolean {
  const k = key.trim()
  return k.length >= 43 && b64urlDecode(k).length === 32
}

/**
 * يتحقق من ملف مشفّر كاملاً كما هو على القرص: توقيع HMAC ثم فك التشفير، ويعيد بصمة SHA-256 للمحتوى الأصلي.
 * يعمل على دفعات دون حجب العملية الرئيسية. يرمي إن كان الملف مبتوراً أو تالفاً أو بمفتاح آخر.
 */
export async function fernetFileDigest(file: string, key: string): Promise<string> {
  const { sign, enc } = split(key)
  // مفكّك base64 في Node يقبل الأبجدية الآمنة للروابط مباشرة
  const raw = Buffer.from((await fs.promises.readFile(file)).toString('latin1'), 'base64')
  if (raw.length < 57 || raw[0] !== 0x80) throw new Error('ملف مشفّر غير صالح')
  const body = raw.subarray(0, raw.length - 32)
  const hmac = crypto.createHmac('sha256', sign)
  for (let off = 0; off < body.length; off += 4 * CHUNK) {
    hmac.update(body.subarray(off, off + 4 * CHUNK))
    await tick()
  }
  if (!crypto.timingSafeEqual(raw.subarray(raw.length - 32), hmac.digest())) throw new Error('مفتاح التشفير لا يطابق هذا الملف')
  const decipher = crypto.createDecipheriv('aes-128-cbc', enc, body.subarray(9, 25))
  const hash = crypto.createHash('sha256')
  const ct = body.subarray(25)
  for (let off = 0; off < ct.length; off += CHUNK) {
    hash.update(decipher.update(ct.subarray(off, off + CHUNK)))
    await tick()
  }
  hash.update(decipher.final())
  return hash.digest('hex')
}

export function fernetDecrypt(token: Buffer, key: string): Buffer {
  const { sign, enc } = split(key)
  const raw = b64urlDecode(token.toString('ascii').trim())
  if (raw.length < 57 || raw[0] !== 0x80) throw new Error('ملف مشفّر غير صالح')
  const body = raw.subarray(0, raw.length - 32)
  const mac = raw.subarray(raw.length - 32)
  const expected = crypto.createHmac('sha256', sign).update(body).digest()
  if (!crypto.timingSafeEqual(mac, expected)) throw new Error('مفتاح التشفير لا يطابق هذا الملف')
  const iv = body.subarray(9, 25)
  const ct = body.subarray(25)
  const decipher = crypto.createDecipheriv('aes-128-cbc', enc, iv)
  return Buffer.concat([decipher.update(ct), decipher.final()])
}
