import { tryApi } from './api'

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
