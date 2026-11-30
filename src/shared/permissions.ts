export type Role = 'admin' | 'supervisor' | 'staff' | 'auditor'
export type Action = 'view' | 'add' | 'edit' | 'delete'
export type Section =
  | 'dashboard'
  | 'regions'
  | 'stores'
  | 'tenants'
  | 'payments'
  | 'treasury'
  | 'daily'
  | 'monthly'
  | 'employees'
  | 'audit'
  | 'settings'

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'مدير النظام',
  supervisor: 'مشرف',
  staff: 'موظف',
  auditor: 'مدقق'
}

// مصفوفة الصلاحيات. في النظام القديم كانت أقسام (القواطع، الخزينة، الجباية، السجل)
// غير معرّفة لغير المدير، فكان المشرف والموظف والمدقق لا يرون شيئاً سوى الرئيسية.
const MATRIX: Record<Exclude<Role, 'admin'>, Partial<Record<Section, Action[]>>> = {
  supervisor: {
    dashboard: ['view'],
    regions: ['view', 'add', 'edit'],
    stores: ['view', 'add', 'edit'],
    tenants: ['view', 'add', 'edit'],
    payments: ['view', 'add'],
    treasury: ['view', 'add'],
    daily: ['view', 'add'],
    monthly: ['view'],
    employees: ['view']
  },
  staff: {
    dashboard: ['view'],
    regions: ['view'],
    stores: ['view'],
    tenants: ['view'],
    payments: ['view', 'add'],
    daily: ['view', 'add'],
    monthly: ['view']
  },
  auditor: {
    dashboard: ['view'],
    regions: ['view'],
    stores: ['view'],
    tenants: ['view'],
    payments: ['view'],
    treasury: ['view'],
    daily: ['view'],
    monthly: ['view'],
    employees: ['view'],
    audit: ['view']
  }
}

export function can(role: Role | undefined | null, section: Section, action: Action = 'view'): boolean {
  if (!role) return false
  if (role === 'admin') return true
  return MATRIX[role]?.[section]?.includes(action) ?? false
}
