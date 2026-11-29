export const AR_MONTHS = [
  '',
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر'
]

// JS getDay(): 0 = الأحد
export const AR_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function money(n: number | null | undefined, digits = 2): string {
  const v = Number(n || 0)
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function monthLabel(year: number, month: number): string {
  return `${AR_MONTHS[month]} ${year}`
}

/** يحوّل الأرقام العربية-الهندية (٠-٩) والفارسية إلى أرقام لاتينية */
export function toLatinDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
}

/** توحيد الحروف العربية لتسهيل البحث */
export function normalizeArabic(s: string): string {
  return toLatinDigits(s || '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[ؤئ]/g, 'ء')
    .replace(/ة/g, 'ه')
    .replace(/[ً-ْ]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

export function dayNameOf(dateStr: string): string {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number)
  return AR_DAYS[new Date(y, m - 1, d).getDay()]
}

// ---------------- تفقيط المبالغ بالعربية ----------------
const ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة']
const TEENS = [
  'عشرة',
  'أحد عشر',
  'اثنا عشر',
  'ثلاثة عشر',
  'أربعة عشر',
  'خمسة عشر',
  'ستة عشر',
  'سبعة عشر',
  'ثمانية عشر',
  'تسعة عشر'
]
const TENS = ['', 'عشرة', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون']
const HUNDREDS = [
  '',
  'مائة',
  'مائتان',
  'ثلاثمائة',
  'أربعمائة',
  'خمسمائة',
  'ستمائة',
  'سبعمائة',
  'ثمانمائة',
  'تسعمائة'
]

function below1000(n: number): string {
  const parts: string[] = []
  const h = Math.floor(n / 100)
  const r = n % 100
  if (h) parts.push(HUNDREDS[h])
  if (r) {
    if (r < 10) parts.push(ONES[r])
    else if (r < 20) parts.push(TEENS[r - 10])
    else {
      const u = r % 10
      const t = Math.floor(r / 10)
      parts.push(u ? `${ONES[u]} و${TENS[t]}` : TENS[t])
    }
  }
  return parts.join(' و')
}

function scale(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one
  if (n === 2) return two
  if (n >= 3 && n <= 10) return `${below1000(n)} ${few}`
  return `${below1000(n)} ${many}`
}

export function intToArabicWords(n: number): string {
  n = Math.floor(Math.abs(n))
  if (n === 0) return 'صفر'
  const parts: string[] = []
  const millions = Math.floor(n / 1_000_000)
  const thousands = Math.floor((n % 1_000_000) / 1000)
  const rest = n % 1000
  if (millions) parts.push(scale(millions, 'مليون', 'مليونان', 'ملايين', 'مليون'))
  if (thousands) parts.push(scale(thousands, 'ألف', 'ألفان', 'آلاف', 'ألف'))
  if (rest) parts.push(below1000(rest))
  return parts.join(' و')
}

/** "ثلاثمائة وخمسون دينار ليبي و500 درهم" — الدرهم = 1/1000 دينار */
export function amountToArabicWords(amount: number, currency = 'دينار'): string {
  const whole = Math.floor(amount + 1e-9)
  const frac = Math.round((amount - whole) * 1000)
  let s = `${intToArabicWords(whole)} ${currency}`
  if (frac > 0) s += ` و${intToArabicWords(frac)} درهم`
  return s
}
