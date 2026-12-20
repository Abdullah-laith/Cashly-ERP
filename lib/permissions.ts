import { useOrganization } from '@/components/organization-provider';

import { isAdminRole, isCashierRole } from './staff-access';
export * from './staff-access';

export function useUserRole() {
  const { role, loading, isOwner, can } = useOrganization();
  return { role, loading, isAdmin: isAdminRole(role), isCashier: isCashierRole(role), isOwner, can };
}
