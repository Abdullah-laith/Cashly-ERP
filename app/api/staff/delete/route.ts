import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getStaffRequestContext, logServerAudit } from '@/lib/staff-api';

export async function DELETE(request: NextRequest) {
  const context = await getStaffRequestContext(request, 'manage_users');
  if ('error' in context) return context.error;
  const body = await request.json().catch(() => ({}));
  const id = (body as { id?: string }).id;
  if (!id) return NextResponse.json({ error: 'معرّف الموظف مطلوب' }, { status: 422 });
  const { data: target } = await context.admin.from('user_profiles').select('id,role,is_super_admin').eq('id', id).eq('organization_id', context.organizationId).maybeSingle();
  if (!target) return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 });
  if (target.role === 'owner' || target.is_super_admin) return NextResponse.json({ error: 'لا يمكن حذف صاحب المتجر أو مدير النظام' }, { status: 403 });
  const { error: profileError } = await context.admin.from('user_profiles').update({ is_active: false }).eq('id', id);
  if (profileError) return NextResponse.json({ error: profileError.message }, { status: 400 });
  const { error: authError } = await context.admin.auth.admin.updateUserById(id, { ban_duration: '876000h' });
  if (authError) return NextResponse.json({ error: authError.message }, { status: 400 });
  await logServerAudit(context.admin, { organizationId: context.organizationId, user: context.user, userName: context.actor.full_name, action: 'deactivate_staff', entityType: 'staff', entityId: id, details: { role: target.role } });
  return NextResponse.json({ success: true });
}
