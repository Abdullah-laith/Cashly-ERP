'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { setSystemCurrency } from '@/lib/currency';

export type OrganizationSettings = {
  id?: string;
  user_id?: string;
  business_name: string;
  org_name?: string;
  logo_url: string;
  sales_channel: string;
  business_category: string;
  business_phone: string;
  business_address: string;
  address?: string;
  default_currency: string;
  currency?: string;
  trial_starts_at?: string;
  trial_ends_at?: string;
  subscription_status: string;
  onboarding_completed?: boolean;
  organization_id?: string | null;
  [key: string]: unknown;
};

const defaults: OrganizationSettings = {
  business_name: 'Cashly', logo_url: '', sales_channel: '', business_category: '',
  business_phone: '', business_address: '', default_currency: 'IQD', subscription_status: 'trial',
};

type DashboardContextValue = {
  user: User | null;
  profile: Record<string, unknown> | null;
  organization: OrganizationSettings;
  organizationId: string | null;
  role: string | null;
  loading: boolean;
  refreshOrganization: () => Promise<void>;
  trialDaysRemaining: number | null;
  trialExpired: boolean;
  returnedCount: number;
  trashCount: number;
};

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function DashboardProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Record<string, unknown> | null>(null);
  const [organization, setOrganization] = useState<OrganizationSettings>(defaults);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<string | null>(null);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [returnedCount, setReturnedCount] = useState(0);
  const [trashCount, setTrashCount] = useState(0);

  const refreshOrganization = useCallback(async () => {
    const { data: { user: currentUser } } = await supabase.auth.getUser();
    setUser(currentUser);
    if (!currentUser) { setLoading(false); return; }

    const [{ data: settings, error }, roleResult] = await Promise.all([
      supabase.from('organization_settings').select('*').eq('user_id', currentUser.id).maybeSingle(),
      supabase.from('user_roles').select('role').eq('user_id', currentUser.id).maybeSingle(),
    ]);
    if (error) console.error('Failed to load organization settings:', error.message);
    if (roleResult.error) console.error('Failed to load user role:', roleResult.error.message);
    if (settings) {
      const normalized = { ...defaults, ...settings, business_name: settings.business_name || settings.org_name || 'Cashly', business_address: settings.business_address || settings.address || '' } as OrganizationSettings;
      setSystemCurrency(normalized.default_currency || normalized.currency || 'IQD');
      setOrganization(normalized);
      setProfile(settings as Record<string, unknown>);
      setOrganizationId(settings.organization_id || settings.id || null);
    }
    setRole(roleResult.data?.role || null);

    const tables = ['invoices', 'products', 'customers', 'purchases', 'suppliers'];
    const [returned, ...trashCounts] = await Promise.all([
      supabase.from('invoices').select('id', { count: 'exact', head: true }).eq('user_id', currentUser.id).eq('status', 'returned').is('deleted_at', null),
      ...tables.map(table => supabase.from(table).select('id', { count: 'exact', head: true }).not('deleted_at', 'is', null)),
    ]);
    setReturnedCount(returned.count || 0);
    setTrashCount(trashCounts.reduce((sum, result) => sum + (result.count || 0), 0));
    setLoading(false);
  }, []);

  useEffect(() => {
    void refreshOrganization();
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => setUser(session?.user || null));
    return () => listener.subscription.unsubscribe();
  }, [refreshOrganization]);

  const trialDaysRemaining = useMemo(() => {
    if (!organization.trial_ends_at || organization.subscription_status !== 'trial') return null;
    return Math.max(0, Math.ceil((new Date(organization.trial_ends_at).getTime() - Date.now()) / 86400000));
  }, [organization]);
  const trialExpired = organization.subscription_status === 'expired' || (trialDaysRemaining !== null && trialDaysRemaining <= 0);

  return <DashboardContext.Provider value={{ user, profile, organization, organizationId, role, loading, refreshOrganization, trialDaysRemaining, trialExpired, returnedCount, trashCount }}>{children}</DashboardContext.Provider>;
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) throw new Error('useDashboard must be used inside DashboardProvider');
  return context;
}

export type OrganizationContextValue = Omit<DashboardContextValue, 'user' | 'profile'>;
export function useOrganization(): OrganizationContextValue {
  const { user: _user, profile: _profile, ...organizationContext } = useDashboard();
  return organizationContext;
}
