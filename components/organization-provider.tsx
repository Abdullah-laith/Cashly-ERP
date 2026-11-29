'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';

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
};

const defaults: OrganizationSettings = {
  business_name: 'Cashly', logo_url: '', sales_channel: '', business_category: '',
  business_phone: '', business_address: '', default_currency: 'IQD', subscription_status: 'trial',
};

type OrganizationContextValue = {
  organization: OrganizationSettings;
  loading: boolean;
  refreshOrganization: () => Promise<void>;
  trialDaysRemaining: number | null;
  trialExpired: boolean;
  role: string | null;
  organizationId: string | null;
  returnedCount: number;
  trashCount: number;
};

const OrganizationContext = createContext<OrganizationContextValue | null>(null);

export function OrganizationProvider({ children }: { children: React.ReactNode }) {
  const [organization, setOrganization] = useState<OrganizationSettings>(defaults);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<string | null>(null);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [returnedCount, setReturnedCount] = useState(0);
  const [trashCount, setTrashCount] = useState(0);

  const refreshOrganization = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }
    const [{ data, error }, roleResult] = await Promise.all([
      supabase.from('organization_settings').select('*').eq('user_id', user.id).maybeSingle(),
      supabase.from('user_roles').select('role').eq('user_id', user.id).maybeSingle(),
    ]);
    if (error) console.error('Failed to load organization settings:', error.message);
    if (roleResult.error) console.error('Failed to load user role:', roleResult.error.message);
    if (data) {
      setOrganization({ ...defaults, ...data, business_name: data.business_name || data.org_name || 'Cashly', business_address: data.business_address || data.address || '' });
      setOrganizationId(data.organization_id || data.id || null);
    }
    setRole(roleResult.data?.role || null);
    const tables = ['invoices', 'products', 'customers', 'purchases', 'suppliers'];
    const [returned, ...trashCounts] = await Promise.all([
      supabase.from('invoices').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('status', 'returned').is('deleted_at', null),
      ...tables.map(table => supabase.from(table).select('id', { count: 'exact', head: true }).not('deleted_at', 'is', null)), // RLS scopes counts to the current tenant.
    ]);
    if (returned.error) console.error('Failed to load returned invoice count:', returned.error.message);
    for (const result of trashCounts) if (result.error) console.error('Failed to load deleted record count:', result.error.message);
    setReturnedCount(returned.count || 0);
    setTrashCount(trashCounts.reduce((sum, result) => sum + (result.count || 0), 0));
    setLoading(false);
  }, []);

  useEffect(() => { void refreshOrganization(); }, [refreshOrganization]);

  const trialDaysRemaining = useMemo(() => {
    if (!organization.trial_ends_at || organization.subscription_status !== 'trial') return null;
    return Math.max(0, Math.ceil((new Date(organization.trial_ends_at).getTime() - Date.now()) / 86400000));
  }, [organization]);
  const trialExpired = organization.subscription_status === 'expired' || (trialDaysRemaining !== null && trialDaysRemaining <= 0);

  return <OrganizationContext.Provider value={{ organization, loading, refreshOrganization, trialDaysRemaining, trialExpired, role, organizationId, returnedCount, trashCount }}>{children}</OrganizationContext.Provider>;
}

export function useOrganization() {
  const context = useContext(OrganizationContext);
  if (!context) throw new Error('useOrganization must be used inside OrganizationProvider');
  return context;
}
