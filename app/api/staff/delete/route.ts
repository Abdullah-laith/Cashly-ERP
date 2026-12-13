import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { apiError, getStaffRequestContext, logServerAudit } from '@/lib/staff-api';
import { canManageTarget } from '@/lib/staff-rules';
import { invalidInput, parseJson, staffDeleteSchema } from '@/lib/validation';

export async function DELETE(request: NextRequest) {
  const context = await getStaffRequestContext(request, 'manage_users');
  if ('error' in context) return context.error;
  const body = await parseJson(request, staffDeleteSchema);
  if (!body) return invalidInput();
  const { id } = body;
  const { data: target } = await context.admin.from('user_profiles').select('id,role,is_super_admin,permissions').eq('id', id).eq('organization_id', context.organizationId).maybeSingle();
  if (!target) return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 });
  if (target.role === 'owner' || target.is_super_admin) return NextResponse.json({ error: 'لا يمكن حذف صاحب المتجر أو مدير النظام' }, { status: 403 });
  if (!canManageTarget(context.actor, target)) return NextResponse.json({ error: 'لا يمكنك منح صلاحيات لا تملكها أو تعديل حساب مدير' }, { status: 403 });
  const { error: profileError } = await context.admin.from('user_profiles').update({ is_active: false }).eq('id', id);
  if (profileError) return apiError(profileError);
  const { error: authError } = await context.admin.auth.admin.updateUserById(id, { ban_duration: '876000h' });
  if (authError) return apiError(authError);
  await logServerAudit(context.admin, { organizationId: context.organizationId, user: context.user, userName: context.actor.full_name, action: 'deactivate_staff', entityType: 'staff', entityId: id, details: { role: target.role } });
  return NextResponse.json({ success: true });
}
