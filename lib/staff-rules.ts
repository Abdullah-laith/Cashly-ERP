// Who may grant what and touch whom on the staff routes. No imports, so scripts/staff-rules-check.mjs can load it.
type StaffRow = { id?: string; role?: string | null; permissions?: Record<string, boolean> | null; is_super_admin?: boolean | null; is_active?: boolean | null } | null | undefined;

const isStoreBoss = (actor: StaffRow) => Boolean(actor?.is_super_admin) || actor?.role === 'owner' || actor?.role === 'admin';

// Only the owner/admin may grant freely; other user managers may grant only permissions they hold.
export function grantsBeyondActor(actor: StaffRow, permissions: Record<string, boolean>) {
  return !isStoreBoss(actor) && Object.entries(permissions).some(([key, on]) => on === true && !(actor?.is_active !== false && actor?.permissions?.[key] === true));
}

// A non-owner user manager may not change the password, role or status of admins or other user managers.
export function canManageTarget(actor: StaffRow, target: StaffRow) {
  return isStoreBoss(actor) || target?.id === actor?.id || (target?.role !== 'admin' && target?.permissions?.manage_users !== true);
}
