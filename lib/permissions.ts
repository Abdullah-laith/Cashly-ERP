import { useOrganization } from '@/components/organization-provider';

export type UserRole = 'admin' | 'owner' | 'manager' | 'cashier' | 'staff' | string;
export const ADMIN_ROLES = ['admin', 'owner', 'manager'];
export const CASHIER_ROLES = ['cashier', 'staff'];

export function isAdminRole(role?: string | null) { return !!role && ADMIN_ROLES.includes(role.toLowerCase()); }
export function isCashierRole(role?: string | null) { return !!role && CASHIER_ROLES.includes(role.toLowerCase()); }
export function canAccessRoute(role: string | null | undefined, pathname: string) {
  if (!role || isAdminRole(role)) return true;
  if (!isCashierRole(role)) return false;
  const allowed = ['/dashboard/invoicing', '/dashboard/sales', '/dashboard/returns', '/dashboard/customers', '/dashboard/inventory'];
  return allowed.some(route => pathname === route || pathname.startsWith(`${route}/`));
}
export function canViewSensitiveInventory(role?: string | null) { return isAdminRole(role); }
export function canDeleteSales(role?: string | null) { return isAdminRole(role); }
export function canManageProducts(role?: string | null) { return isAdminRole(role); }
export function canAddCustomers(role?: string | null) { return isAdminRole(role) || isCashierRole(role); }

export function useUserRole() {
  const { role, loading } = useOrganization();
  return { role, loading, isAdmin: isAdminRole(role), isCashier: isCashierRole(role) };
}
