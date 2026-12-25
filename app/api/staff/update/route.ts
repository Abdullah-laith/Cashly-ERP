import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { apiError, getStaffRequestContext, logServerAudit } from '@/lib/staff-api';
import { canManageTarget, canAssignRole, grantsBeyondActor } from '@/lib/staff-rules';
import { invalidInput, parseJson, staffUpdateSchema } from '@/lib/validation';
import { invalidInvoiceGrants, COST_REQUIRED, costConflict, PERMISSIONS, ROLE_PRESETS } from '@/lib/staff-access';

export async function PATCH(request: NextRequest) {
  const context = await getStaffRequestContext(request, 'manage_users');
  if ('error' in context) return context.error;
  const body = await parseJson(request, staffUpdateSchema);
  if (!body) return invalidInput();
  const { id, full_name, role, permissions, is_active, password } = body;
  const { data: target } = await context.admin.from('user_profiles').select('*').eq('id', id).eq('organization_id', context.organizationId).maybeSingle();
  if (!target) return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 });
  if (target.role === 'owner' || target.is_super_admin) return NextResponse.json({ error: 'لا يمكن تعديل صاحب المتجر أو مدير النظام' }, { status: 403 });
  if (!canManageTarget(context.actor, target)) return NextResponse.json({ error: 'لا يمكنك منح صلاحيات لا تملكها أو تعديل حساب مدير' }, { status: 403 });
  if (id === context.user.id && (role !== undefined || permissions !== undefined || is_active !== undefined)) return NextResponse.json({ error: 'لا يمكنك تعديل صلاحياتك بنفسك' }, { status: 403 });
  if (role !== undefined && !canAssignRole(context.actor, role)) return NextResponse.json({ error: 'لا يمكنك تعيين هذا الدور' }, { status: 403 });
  const nextRole = role || target.role || 'custom';
  const patch: Record<string, unknown> = {};
  if (full_name !== undefined) patch.full_name = full_name;
  if (role !== undefined) patch.role = role;
  if (is_active !== undefined) patch.is_active = is_active;
  if (permissions !== undefined) patch.permissions = Object.fromEntries(PERMISSIONS.map((key) => [key, Boolean(permissions[key]) ]));
  if (role !== undefined && permissions === undefined) patch.permissions = ROLE_PRESETS[nextRole];
  if (invalidInvoiceGrants(nextRole, (patch.permissions ?? target.permissions) as Record<string, boolean>)) return NextResponse.json({ error: "تأكد من صلاحيات تعديل الفواتير والبيع وسجل المبيعات" }, {status:400});
  if (costConflict(permissions)) return NextResponse.json({ error: COST_REQUIRED }, { status: 400 });
  if (patch.permissions && grantsBeyondActor(context.actor, Object.fromEntries(Object.entries(patch.permissions as Record<string, boolean>).filter(([key]) => target.permissions?.[key] !== true)))) return NextResponse.json({ error: 'لا يمكنك منح صلاحيات لا تملكها أو تعديل حساب مدير' }, { status: 403 });
  if (is_active === true) {
    // «حذف» also blocks the login itself; without this the employee stays locked out for ever.
    const { error: banError } = await context.admin.auth.admin.updateUserById(id, { ban_duration: 'none' });
    if (banError) return apiError(banError);
  }
  const { data: profile, error } = await context.admin.from('user_profiles').update(patch).eq('id', id).eq('organization_id', context.organizationId).select('*').single();
  if (error) return apiError(error);
  if (password) { const { error: passwordError } = await context.admin.auth.admin.updateUserById(id, { password }); if (passwordError) return apiError(passwordError); }
  await logServerAudit(context.admin, { organizationId: context.organizationId, user: context.user, userName: context.actor.full_name, action: 'update_staff', entityType: 'staff', entityId: id, details: { changed: Object.keys(patch), role: profile.role, password_changed: Boolean(password) } });
  return NextResponse.json({ profile });
}
