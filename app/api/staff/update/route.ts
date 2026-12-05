import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getStaffRequestContext, logServerAudit } from '@/lib/staff-api';
import { PERMISSIONS, ROLE_PRESETS } from '@/lib/permissions';

export async function PATCH(request: NextRequest) {
  const context = await getStaffRequestContext(request, 'manage_users');
  if ('error' in context) return context.error;
  const body = await request.json().catch(() => ({}));
  const { id, full_name, role, permissions, is_active, password } = body as { id?: string; full_name?: string; role?: string; permissions?: Record<string, boolean>; is_active?: boolean; password?: string };
  if (!id) return NextResponse.json({ error: 'معرّف الموظف مطلوب' }, { status: 422 });
  const { data: target } = await context.admin.from('user_profiles').select('*').eq('id', id).eq('organization_id', context.organizationId).maybeSingle();
  if (!target) return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 });
  if (target.role === 'owner' || target.is_super_admin) return NextResponse.json({ error: 'لا يمكن تعديل صاحب المتجر أو مدير النظام' }, { status: 403 });
  if (id === context.user.id && (role !== undefined || permissions !== undefined || is_active !== undefined)) return NextResponse.json({ error: 'لا يمكنك تعديل صلاحياتك بنفسك' }, { status: 403 });
  if (role && (role === 'owner' || !ROLE_PRESETS[role])) return NextResponse.json({ error: 'الدور الوظيفي غير صالح' }, { status: 422 });
  const nextRole = role || target.role || 'custom';
  const patch: Record<string, unknown> = {};
  if (full_name !== undefined) patch.full_name = full_name.trim();
  if (role !== undefined) patch.role = role;
  if (is_active !== undefined) patch.is_active = is_active;
  if (permissions !== undefined) patch.permissions = Object.fromEntries(PERMISSIONS.map((key) => [key, Boolean(permissions[key]) ]));
  if (role !== undefined && permissions === undefined) patch.permissions = ROLE_PRESETS[nextRole];
  const { data: profile, error } = await context.admin.from('user_profiles').update(patch).eq('id', id).eq('organization_id', context.organizationId).select('*').single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  if (password) { if (password.length < 8) return NextResponse.json({ error: 'كلمة المرور يجب أن تحتوي على 8 أحرف على الأقل' }, { status: 422 }); const { error: passwordError } = await context.admin.auth.admin.updateUserById(id, { password }); if (passwordError) return NextResponse.json({ error: passwordError.message }, { status: 400 }); }
  await logServerAudit(context.admin, { organizationId: context.organizationId, user: context.user, userName: context.actor.full_name, action: 'update_staff', entityType: 'staff', entityId: id, details: { changed: Object.keys(patch), role: profile.role, password_changed: Boolean(password) } });
  return NextResponse.json({ profile });
}
