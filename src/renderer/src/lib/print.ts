import { tryApi } from './api'
import type { DailyFilter, PaymentFilter, TreasuryFilter } from '@shared/types'

export interface TableReport {
  title: string
  subtitle?: string
  headers: string[]
  rows: (string | number)[][]
  footer?: (string | number)[]
  landscape?: boolean
  rowClasses?: string[][]
}

export const printTable = (r: TableReport) => tryApi('print:table', r)
export const printReceipt = (rn: string) => tryApi('print:receipt', rn)

// تقارير القوائم الطويلة تُبنى في العملية الرئيسية من قاعدة البيانات مباشرة:
// الواجهة تحمل صفحة واحدة فقط، والتقرير يشمل كل ما يطابق الفلتر
export const printPayments = (f: PaymentFilter) => tryApi('print:payments', f)
export const printTreasury = (kind: 'income' | 'expense', f: TreasuryFilter) => tryApi('print:treasury', kind, f)
export const printDailyDetails = (f: DailyFilter) => tryApi('print:dailyDetails', f)
