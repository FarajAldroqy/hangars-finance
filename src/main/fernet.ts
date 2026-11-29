import crypto from 'crypto'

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
