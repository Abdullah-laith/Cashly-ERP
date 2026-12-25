import { useOrganization } from '@/components/organization-provider';

export * from './staff-access';

export function useUserRole() {
  const { role, loading, isOwner, can } = useOrganization();
  return { role, loading, isOwner, can };
}
