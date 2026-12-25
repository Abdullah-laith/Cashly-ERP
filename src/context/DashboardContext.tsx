'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { setSystemCurrency } from '@/lib/currency';
import { effectivePermissions, hasPermission, type Permission, type StaffProfile } from '@/lib/staff-access';
import { periodRange } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';

export type OrganizationSettings = {
  id?: string; user_id?: string; business_name: string; org_name?: string; logo_url: string;
  sales_channel: string; business_category: string; business_phone: string; business_address: string;
  address?: string; default_currency: string; currency?: string; secondary_currency?: string | null; exchange_rate?: number | null; trial_starts_at?: string;
  trial_ends_at?: string; subscription_ends_at?: string; subscription_status: 'trial' | 'active' | 'lifetime' | 'expired' | 'suspended' | string;
  plan_name?: string; admin_notes?: string; onboarding_completed?: boolean; organization_id?: string | null;
  [key: string]: unknown;
};

const defaults: OrganizationSettings = { business_name: 'Cashly', logo_url: '', sales_channel: '', business_category: '', business_phone: '', business_address: '', default_currency: 'IQD', subscription_status: 'trial', plan_name: 'الباقة التجريبية' };
type DashboardContextValue = {
  user: User | null; profile: Record<string, unknown> | null; organization: OrganizationSettings; organizationId: string | null;
  role: string | null; userRole: string | null; isOwner: boolean; isAccountActive: boolean; can: (permission: Permission) => boolean;
  isSuperAdmin: boolean; loading: boolean; refreshOrganization: () => Promise<void>; trialDaysRemaining: number | null;
  subscriptionDaysRemaining: number | null; subscriptionExpired: boolean; trialExpired: boolean; returnedCount: number; trashCount: number;
};
const DashboardContext = createContext<DashboardContextValue | null>(null);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const RECHECK_MS = 120_000;

export function DashboardProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null); const [profile, setProfile] = useState<Record<string, unknown> | null>(null);
  const [organization, setOrganization] = useState<OrganizationSettings>(defaults); const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<string | null>(null); const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [returnedCount, setReturnedCount] = useState(0); const [trashCount, setTrashCount] = useState(0);
  const request = useRef(0);
  const loaded = useRef({ user: '', at: 0 });
  const refreshOrganization = useCallback(async () => {
    const seq = ++request.current;
    // Only tells who is signed in; every read below is checked by the database.
    const { data: { session } } = await supabase.auth.getSession();
    const currentUser = session?.user ?? null;
    if (seq !== request.current) return;
    setUser(prev => same(prev, currentUser) ? prev : currentUser);
    if (!currentUser) { loaded.current = { user: '', at: 0 }; setProfile(null); setRole(null); setOrganizationId(null); setLoading(false); return; }
    const [{ data: ownSettings, error }, profileResult, orgResult, orgRows] = await Promise.all([
      supabase.from('organization_settings').select('*').eq('user_id', currentUser.id).maybeSingle(),
      supabase.from('user_profiles').select('*').eq('id', currentUser.id).maybeSingle(),
      supabase.rpc('get_my_org_id'),
      supabase.from('organizations').select('*'), // row security returns only this user's store
    ]);
    if (seq !== request.current) return;
    const failure = profileResult.error || orgResult.error || orgRows.error;
    if (failure) {
      console.error('Failed to load the account:', failure.message);
      // A weak connection must not lock a working cashier out: keep what is loaded, or try again.
      if (loaded.current.user === currentUser.id) return;
      if (!failure.code) { window.setTimeout(() => { if (seq === request.current) void refreshOrganization(); }, 4000); return; }
    }
    if (error) console.error('Failed to load organization settings:', error.message);
    const nextProfile = (profileResult.data || null) as Record<string, unknown> | null;
    const grants = nextProfile?.permissions as Record<string, boolean> | undefined;
    if (nextProfile && grants && !nextProfile.is_super_admin && nextProfile.role !== 'owner' && nextProfile.role !== 'admin') {
      nextProfile.permissions = effectivePermissions(grants);
    }
    const nextRole = (nextProfile?.role as string | undefined) || null;
    const nextOrganizationId = (orgResult.data as string | null) || (nextProfile?.organization_id as string | undefined) || (ownSettings?.organization_id as string | undefined) || null;
    let settings = ownSettings;
    let resolvedSettings = settings;
    if (nextOrganizationId) {
      const org = (orgRows.data || []).find(row => row.id === nextOrganizationId);
      // Staff use the store owner's settings (logo, currency, address), even if an old row of their own exists.
      if (org?.owner_id && org.owner_id !== currentUser.id) settings = (await supabase.from('organization_settings').select('*').eq('user_id', org.owner_id).maybeSingle()).data || ownSettings;
      if (org) resolvedSettings = { ...settings, ...org, organization_id: nextOrganizationId };
    }
    if (seq !== request.current) return;
    if (resolvedSettings) { const normalized = { ...defaults, ...resolvedSettings, business_name: resolvedSettings.business_name || resolvedSettings.org_name || resolvedSettings.name || 'Cashly', business_address: resolvedSettings.business_address || resolvedSettings.address || '' } as OrganizationSettings; setSystemCurrency(normalized.default_currency || normalized.currency || 'IQD'); setOrganization(prev => JSON.stringify(prev) === JSON.stringify(normalized) ? prev : normalized); }
    setOrganizationId(nextOrganizationId); setProfile(prev => same(prev, nextProfile) ? prev : nextProfile); setRole(nextRole);
    loaded.current = { user: currentUser.id, at: Date.now() };
    setLoading(false);
    if (!hasPermission(nextProfile, 'delete_records')) {
      setTrashCount(0); return;
    }
    const tables = ['invoices', 'products', 'customers', 'purchases', 'suppliers'];
    const trashCounts = await Promise.all(tables.map(table => supabase.from(table).select('id', { count: 'exact', head: true }).not('deleted_at', 'is', null)));
    if (seq !== request.current) return;
    setTrashCount(trashCounts.reduce((sum, result) => sum + (result.count || 0), 0));
  }, []);
  // The sidebar's returns badge follows the shared period, like the returns page (by returned_at).
  const [period] = useSharedPeriod();
  useEffect(() => {
    if (!user || !hasPermission(profile, 'manage_returns')) { setReturnedCount(0); return; }
    let stale = false;
    const range = periodRange(period);
    let query = supabase.from('invoices').select('id', { count: 'exact', head: true }).eq('status', 'returned').is('deleted_at', null);
    if (organizationId) query = query.eq('organization_id', organizationId);
    if (range) query = query.gte('returned_at', range.start.toISOString()).lte('returned_at', range.end.toISOString());
    void query.then(({ count }) => { if (!stale) setReturnedCount(count || 0); });
    return () => { stale = true; };
  }, [user, organizationId, period, profile]);
  useEffect(() => { void refreshOrganization(); const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      ++request.current; loaded.current = { user: '', at: 0 };
      setUser(null); setProfile(null); setRole(null); setOrganizationId(null); setOrganization(defaults); setLoading(false);
      return;
    }
    // The first load is already running, and coming back to the tab fires SIGNED_IN again for the same user.
    if (event === 'INITIAL_SESSION') return;
    if (event !== 'USER_UPDATED' && session?.user.id === loaded.current.user && Date.now() - loaded.current.at < RECHECK_MS) return;
    // Outside the callback: auth calls made inside it can wait for each other.
    window.setTimeout(() => void refreshOrganization(), 0);
  }); return () => listener.subscription.unsubscribe(); }, [refreshOrganization]);
  const isSuperAdmin = profile?.is_super_admin === true;
  const isOwner = isSuperAdmin || role === 'owner' || role === 'admin';
  const isAccountActive = profile?.is_active !== false;
  const can = useCallback((permission: Permission) => hasPermission({ ...(profile || {}), role, is_super_admin: isSuperAdmin, is_active: isAccountActive } as StaffProfile, permission), [profile, role, isSuperAdmin, isAccountActive]);
  const subscriptionEnd = organization.subscription_status === 'active' ? organization.subscription_ends_at : organization.trial_ends_at;
  const daysRemaining = useMemo(() => organization.subscription_status === 'lifetime' ? null : subscriptionEnd ? Math.max(0, Math.ceil((new Date(subscriptionEnd).getTime() - Date.now()) / 86400000)) : null, [organization.subscription_status, subscriptionEnd]);
  const trialDaysRemaining = organization.subscription_status === 'trial' ? daysRemaining : null;
  const subscriptionDaysRemaining = daysRemaining;
  const subscriptionExpired = !isSuperAdmin && organization.subscription_status !== 'lifetime' && (organization.subscription_status === 'suspended' || (organization.subscription_status !== 'active' && organization.subscription_status !== 'trial') || (daysRemaining !== null && daysRemaining <= 0));
  return <DashboardContext.Provider value={{ user, profile, organization, organizationId, role, userRole: role, isOwner, isAccountActive, can, isSuperAdmin, loading, refreshOrganization, trialDaysRemaining, subscriptionDaysRemaining, subscriptionExpired, trialExpired: subscriptionExpired, returnedCount, trashCount }}>{children}</DashboardContext.Provider>;
}
export function useDashboard() { const context = useContext(DashboardContext); if (!context) throw new Error('useDashboard must be used inside DashboardProvider'); return context; }
export type OrganizationContextValue = Omit<DashboardContextValue, 'user' | 'profile'>;
export function useOrganization(): OrganizationContextValue { const { user: _user, profile: _profile, ...value } = useDashboard(); return value; }
