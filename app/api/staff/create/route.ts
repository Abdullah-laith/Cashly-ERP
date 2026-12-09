import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getStaffRequestContext, logServerAudit } from '@/lib/staff-api';
import { ROLE_PRESETS, PERMISSIONS, type Permission } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const context = await getStaffRequestContext(request, 'manage_users');
  if ('error' in context) return context.error;
  const body = await request.json().catch(() => ({}));
  const { full_name, email, password, role = 'cashier', permissions } = body as { full_name?: string; email?: string; password?: string; role?: string; permissions?: Record<string, boolean> };
  if (!full_name?.trim() || !email?.trim() || !password || password.length < 8) return NextResponse.json({ error: 'الاسم والبريد وكلمة المرور (8 أحرف على الأقل) مطلوبة' }, { status: 422 });
  if (!context.organizationId) return NextResponse.json({ error: 'لم يتم العثور على مؤسسة الحساب الحالي' }, { status: 403 });
  if (role === 'owner' || !ROLE_PRESETS[role]) return NextResponse.json({ error: 'الدور الوظيفي غير صالح' }, { status: 422 });
  const safePermissions = Object.fromEntries(PERMISSIONS.map((key) => [key, Boolean(permissions?.[key] ?? ROLE_PRESETS[role][key]) ]));
  const { data: created, error: authError } = await context.admin.auth.admin.createUser({ email: email.trim().toLowerCase(), password, email_confirm: true, user_metadata: { full_name: full_name.trim() }, app_metadata: { staff: true } });
  if (authError || !created.user) return NextResponse.json({ error: authError?.message?.toLowerCase().includes('already') ? 'هذا البريد الإلكتروني مسجّل مسبقاً' : (authError?.message || 'تعذر إنشاء الحساب') }, { status: 400 });
  const { data: profile, error } = await context.admin.from('user_profiles').upsert({ id: created.user.id, email: created.user.email, full_name: full_name.trim(), organization_id: context.organizationId, role, permissions: safePermissions, invited_by: context.user.id, is_active: true }, { onConflict: 'id' }).select('*').single();
  if (error) { await context.admin.auth.admin.deleteUser(created.user.id); return NextResponse.json({ error: error.message }, { status: 400 }); }
  await logServerAudit(context.admin, { organizationId: context.organizationId, user: context.user, userName: context.actor.full_name, action: 'create_staff', entityType: 'staff', entityId: created.user.id, details: { email: created.user.email, role } });
  return NextResponse.json({ profile, credentials: { email: created.user.email, password } }, { status: 201 });
}
