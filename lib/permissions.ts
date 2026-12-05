import { useOrganization } from '@/components/organization-provider';

export const PERMISSIONS = [
  'view_dashboard_profits', 'view_cost_prices', 'pos_sell', 'apply_discounts',
  'view_sales', 'manage_returns', 'manage_inventory', 'manage_purchases',
  'manage_customers', 'manage_finance', 'view_reports', 'delete_records',
  'view_audit_logs', 'manage_users', 'manage_settings',
] as const;

export type Permission = typeof PERMISSIONS[number];
export type UserRole = 'owner' | 'manager' | 'cashier' | 'inventory' | 'accountant' | 'custom' | 'admin' | string;
export type StaffProfile = { role?: string | null; permissions?: Record<string, boolean> | null; is_super_admin?: boolean; is_active?: boolean } | null | undefined;

export const ROLE_LABELS: Record<string, string> = {
  owner: 'صاحب العمل', manager: 'مدير', cashier: 'كاشير', inventory: 'أمين مخزن', accountant: 'محاسب', custom: 'مخصص', admin: 'مدير النظام', staff: 'موظف',
};

const all = Object.fromEntries(PERMISSIONS.map((permission) => [permission, true])) as Record<Permission, boolean>;
export const ROLE_PRESETS: Record<string, Record<Permission, boolean>> = {
  owner: all,
  manager: { ...all, manage_users: false, manage_settings: false, delete_records: false },
  cashier: { view_dashboard_profits: false, view_cost_prices: false, pos_sell: true, apply_discounts: false, view_sales: true, manage_returns: false, manage_inventory: false, manage_purchases: false, manage_customers: true, manage_finance: false, view_reports: false, delete_records: false, view_audit_logs: false, manage_users: false, manage_settings: false },
  inventory: { view_dashboard_profits: false, view_cost_prices: true, pos_sell: false, apply_discounts: false, view_sales: false, manage_returns: false, manage_inventory: true, manage_purchases: true, manage_customers: false, manage_finance: false, view_reports: false, delete_records: false, view_audit_logs: false, manage_users: false, manage_settings: false },
  accountant: { view_dashboard_profits: true, view_cost_prices: true, pos_sell: false, apply_discounts: false, view_sales: true, manage_returns: true, manage_inventory: false, manage_purchases: true, manage_customers: false, manage_finance: true, view_reports: true, delete_records: false, view_audit_logs: false, manage_users: false, manage_settings: false },
  custom: Object.fromEntries(PERMISSIONS.map((permission) => [permission, false])) as Record<Permission, boolean>,
};

export function presetPermissions(role: string | null | undefined) {
  return { ...(ROLE_PRESETS[role || 'custom'] || ROLE_PRESETS.custom) };
}

export function hasPermission(profile: StaffProfile, permission: Permission): boolean {
  if (profile?.is_super_admin || profile?.role === 'owner' || profile?.role === 'admin') return true;
  return profile?.is_active !== false && profile?.permissions?.[permission] === true;
}

export function canAccessRoute(profile: StaffProfile, pathname: string) {
  if (!profile || profile.is_super_admin || profile.role === 'owner' || profile.role === 'admin') return true;
  const rules: Array<[string, Permission]> = [
    ['/dashboard/invoicing', 'pos_sell'], ['/dashboard/sales', 'view_sales'], ['/dashboard/returns', 'manage_returns'],
    ['/dashboard/customers', 'manage_customers'], ['/dashboard/inventory', 'manage_inventory'], ['/dashboard/purchases', 'manage_purchases'],
    ['/dashboard/finance', 'manage_finance'], ['/dashboard/accounts', 'manage_finance'], ['/dashboard/debts', 'manage_finance'], ['/dashboard/closing', 'manage_finance'],
    ['/dashboard/reports', 'view_reports'], ['/dashboard/audit-log', 'view_audit_logs'], ['/dashboard/trash', 'delete_records'], ['/dashboard/users', 'manage_users'], ['/dashboard/settings', 'manage_settings'],
  ];
  const rule = rules.find(([route]) => pathname === route || pathname.startsWith(`${route}/`));
  return !rule || hasPermission(profile, rule[1]);
}

const LANDING_ROUTES = ['/dashboard/invoicing', '/dashboard/sales', '/dashboard/inventory', '/dashboard/purchases', '/dashboard/customers', '/dashboard/returns', '/dashboard/finance', '/dashboard/reports', '/dashboard/audit-log', '/dashboard/users', '/dashboard/settings'];
export function firstAllowedRoute(profile: StaffProfile) { return LANDING_ROUTES.find((route) => canAccessRoute(profile, route)) || null; }

export function isAdminRole(role?: string | null) { return role === 'owner' || role === 'admin' || role === 'manager'; }
export function isCashierRole(role?: string | null) { return role === 'cashier' || role === 'staff'; }
export function canViewSensitiveInventory(role?: string | null) { return role === 'owner' || role === 'admin' || role === 'manager' || role === 'inventory' || role === 'accountant'; }
export function canDeleteSales(role?: string | null) { return role === 'owner' || role === 'admin' || role === 'manager'; }
export function canManageProducts(role?: string | null) { return role === 'owner' || role === 'admin' || role === 'manager' || role === 'inventory'; }
export function canAddCustomers(role?: string | null) { return role !== null && role !== undefined; }

export function useUserRole() {
  const { role, loading, isOwner, can } = useOrganization();
  return { role, loading, isAdmin: isAdminRole(role), isCashier: isCashierRole(role), isOwner, can };
}
