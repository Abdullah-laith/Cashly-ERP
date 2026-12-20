export const PERMISSIONS = [
  'view_dashboard_profits', 'view_cost_prices', 'pos_sell', 'apply_discounts',
  'view_sales', 'manage_returns', 'manage_inventory', 'manage_purchases',
  'manage_customers', 'manage_finance', 'view_reports', 'delete_records',
  'edit_invoices', 'edit_own_invoices', 'request_invoice_edit', 'approve_invoice_edits',
  'view_audit_logs', 'manage_users', 'manage_settings',
] as const;

export type Permission = typeof PERMISSIONS[number];
export type UserRole = 'owner' | 'manager' | 'cashier' | 'inventory' | 'accountant' | 'custom' | 'admin' | string;
export type StaffProfile = { id?: unknown; role?: string | null; permissions?: Record<string, boolean> | null; is_super_admin?: boolean; is_active?: boolean } | null | undefined;

export const ROLE_LABELS: Record<string, string> = {
  owner: 'صاحب العمل', manager: 'مدير', cashier: 'كاشير', inventory: 'أمين مخزن', accountant: 'محاسب', custom: 'مخصص', admin: 'مدير النظام', staff: 'موظف',
};

const all = Object.fromEntries(PERMISSIONS.map((permission) => [permission, true])) as Record<Permission, boolean>;
export const ROLE_PRESETS: Record<string, Record<Permission, boolean>> = {
  owner: all,
  manager: { ...all, edit_own_invoices:false, request_invoice_edit:false, edit_invoices:false, manage_users: false, manage_settings: false, delete_records: false },
  cashier: { edit_invoices:false, edit_own_invoices:false, request_invoice_edit:false, approve_invoice_edits:false, view_dashboard_profits: false, view_cost_prices: false, pos_sell: true, apply_discounts: false, view_sales: true, manage_returns: false, manage_inventory: false, manage_purchases: false, manage_customers: true, manage_finance: false, view_reports: false, delete_records: false, view_audit_logs: false, manage_users: false, manage_settings: false },
  inventory: { edit_invoices:false, edit_own_invoices:false, request_invoice_edit:false, approve_invoice_edits:false, view_dashboard_profits: false, view_cost_prices: true, pos_sell: false, apply_discounts: false, view_sales: false, manage_returns: false, manage_inventory: true, manage_purchases: true, manage_customers: false, manage_finance: false, view_reports: false, delete_records: false, view_audit_logs: false, manage_users: false, manage_settings: false },
  accountant: { edit_invoices:false, edit_own_invoices:false, request_invoice_edit:false, approve_invoice_edits:false, view_dashboard_profits: true, view_cost_prices: true, pos_sell: false, apply_discounts: false, view_sales: true, manage_returns: true, manage_inventory: false, manage_purchases: true, manage_customers: false, manage_finance: true, view_reports: true, delete_records: false, view_audit_logs: false, manage_users: false, manage_settings: false },
  custom: Object.fromEntries(PERMISSIONS.map((permission) => [permission, false])) as Record<Permission, boolean>,
};

export function presetPermissions(role: string | null | undefined) {
  return { ...(ROLE_PRESETS[role || 'custom'] || ROLE_PRESETS.custom) };
}

export const COST_REQUIRED = 'المشتريات والأرباح تتطلبان تفعيل أسعار التكلفة أولاً.';

export function needsCost(key: string) {
  return key === 'manage_purchases' || key === 'view_dashboard_profits';
}

export function invalidInvoiceGrants(role:string, g?:Record<string,boolean>|null){
  if(!g) return false;
  const own = g.edit_own_invoices || g.request_invoice_edit;
  return Boolean((own && (!g.view_sales || !g.pos_sell || g.edit_own_invoices && g.request_invoice_edit)) ||
    ((g.edit_invoices || g.approve_invoice_edits) && (role !== 'manager' || !g.view_sales || own)));
}

export function costConflict(grants?: Record<string, boolean> | null) {
  return grants?.view_cost_prices !== true &&
    (grants?.manage_purchases === true || grants?.view_dashboard_profits === true);
}

export function effectivePermissions(grants: Record<string, boolean>): Record<string, boolean> {
  return costConflict(grants) ? { ...grants, manage_purchases: false, view_dashboard_profits: false } : grants;
}

export function hasPermission(profile: StaffProfile, permission: Permission): boolean {
  if (!profile || profile.is_active === false) return false;
  if (profile.is_super_admin === true || profile.role === 'owner' || profile.role === 'admin') return true;
  if (needsCost(permission) && profile.permissions?.view_cost_prices !== true) return false;
  return profile.permissions?.[permission] === true;
}

// Match the invoice RPCs. A cached profile from another session grants no actions.
export function invoiceAccess(profile: StaffProfile, uid?: string) {
  const visible = !!uid && profile?.id === uid && hasPermission(profile, 'view_sales');
  const manager = visible && (profile?.is_super_admin === true ||
    ['owner', 'admin', 'manager'].includes(profile?.role ?? ''));
  const full = manager && hasPermission(profile, 'edit_invoices');
  const review = manager && hasPermission(profile, 'approve_invoice_edits');
  const own = visible && !full && hasPermission(profile, 'pos_sell');
  const request = own && hasPermission(profile, 'request_invoice_edit');
  const direct = own && !request && hasPermission(profile, 'edit_own_invoices');
  const canCorrect = (invoice: { user_id?: string; status?: string | null }) =>
    (direct || request) && invoice.user_id === uid && (invoice.status ?? 'completed') === 'completed';
  return { full, review, request, direct, canCorrect };
}

export function canAccessRoute(profile: StaffProfile, pathname: string) {
  if (!profile || profile.is_active === false) return false;
  pathname = pathname.replace(/\/+$/, '');
  if (pathname === '/dashboard/debts' && (!hasPermission(profile, 'view_sales') || !hasPermission(profile, 'manage_customers'))) return false;
  if (pathname === '/dashboard/returns' && !hasPermission(profile, 'view_sales')) return false;
  if (pathname === '/dashboard/shift') return !profile.is_super_admin && profile.role !== 'owner' && profile.role !== 'admin' && PERMISSIONS.some(key => hasPermission(profile, key));
  if (pathname === '/dashboard/account') return true;
  if (pathname === '/dashboard/admin') return profile.is_super_admin === true;
  if (pathname === '/dashboard') return hasPermission(profile, 'view_dashboard_profits');
  if (pathname === '/dashboard/reports/accounting/profit' && !hasPermission(profile, 'view_dashboard_profits')) return false;
  if (pathname === '/dashboard/reports/inventory/valuation' && !hasPermission(profile, 'view_cost_prices')) return false;
  const rules: Array<[string, Permission]> = [
    ['/dashboard/invoicing', 'pos_sell'], ['/dashboard/sales', 'view_sales'], ['/dashboard/returns', 'manage_returns'],
    ['/dashboard/customers', 'manage_customers'], ['/dashboard/inventory', 'manage_inventory'], ['/dashboard/purchases', 'manage_purchases'],
    ['/dashboard/finance', 'manage_finance'], ['/dashboard/accounts', 'manage_finance'], ['/dashboard/debts', 'manage_finance'], ['/dashboard/closing', 'manage_finance'],
    ['/dashboard/reports', 'view_reports'], ['/dashboard/audit-log', 'view_audit_logs'], ['/dashboard/trash', 'delete_records'], ['/dashboard/users', 'manage_users'], ['/dashboard/settings', 'manage_settings'],
  ];
  const rule = rules.find(([route]) => pathname === route || pathname.startsWith(`${route}/`));
  return !!rule && hasPermission(profile, rule[1]);
}

const LANDING_ROUTES = ['/dashboard/invoicing', '/dashboard/sales', '/dashboard/inventory', '/dashboard/purchases', '/dashboard/customers', '/dashboard/returns', '/dashboard/accounts', '/dashboard/reports', '/dashboard/audit-log', '/dashboard/users', '/dashboard/settings', '/dashboard/trash', '/dashboard/account'];
export function firstAllowedRoute(profile: StaffProfile) { return LANDING_ROUTES.find((route) => canAccessRoute(profile, route)) || null; }

export function isAdminRole(role?: string | null) { return role === 'owner' || role === 'admin' || role === 'manager'; }
export function isCashierRole(role?: string | null) { return role === 'cashier' || role === 'staff'; }
export function canManageProducts(role?: string | null) { return role === 'owner' || role === 'admin' || role === 'manager' || role === 'inventory'; }
export function canAddCustomers(role?: string | null) { return role !== null && role !== undefined; }
