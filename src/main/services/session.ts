import { can, type Action, type Section } from '@shared/permissions'
import type { User } from '@shared/types'

let current: User | null = null

export function setUser(u: User | null): void {
  current = u
}

export function getUser(): User | null {
  return current
}

export class AppError extends Error {}

/** يتحقق من صلاحية المستخدم الحالي في العملية الرئيسية (وليس في الواجهة فقط) */
export function requirePerm(section: Section, action: Action = 'view'): User {
  if (!current) throw new AppError('يجب تسجيل الدخول أولاً')
  if (!can(current.role, section, action)) throw new AppError('ليست لديك صلاحية لتنفيذ هذه العملية')
  return current
}
