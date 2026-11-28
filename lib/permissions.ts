import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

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
  const [role, setRole] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) { if (active) setLoading(false); return; }
      const { data } = await supabase.from('user_roles').select('role').eq('user_id', user.id).maybeSingle();
      if (active) { setRole(data?.role || null); setLoading(false); }
    });
    return () => { active = false; };
  }, []);
  return { role, loading, isAdmin: isAdminRole(role), isCashier: isCashierRole(role) };
}
