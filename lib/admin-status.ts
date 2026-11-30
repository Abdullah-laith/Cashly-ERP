export type EffectiveStatus = 'admin' | 'lifetime' | 'active' | 'trial' | 'expired' | 'suspended';

export type OrganizationStatusInput = {
  subscription_status?: string | null;
  subscription_ends_at?: string | null;
  trial_ends_at?: string | null;
  is_super_admin_org?: boolean;
};

export function getEffectiveStatus(org: OrganizationStatusInput): EffectiveStatus {
  if (org.is_super_admin_org) return 'admin';
  if (org.subscription_status === 'lifetime') return 'lifetime';
  if (org.subscription_status === 'suspended') return 'suspended';
  if (org.subscription_status === 'active') {
    if (org.subscription_ends_at && new Date(org.subscription_ends_at).getTime() <= Date.now()) return 'expired';
    return 'active';
  }
  if (org.subscription_status === 'trial') {
    if (org.trial_ends_at && new Date(org.trial_ends_at).getTime() <= Date.now()) return 'expired';
    return 'trial';
  }
  return 'expired';
}

export function statusMatchesFilter(status: EffectiveStatus, filter: string) {
  if (filter === 'all') return true;
  if (filter === 'inactive') return status === 'expired' || status === 'suspended';
  return status === filter;
}
