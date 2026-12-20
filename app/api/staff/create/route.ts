import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { apiError, getStaffRequestContext, logServerAudit } from '@/lib/staff-api';
import { canAssignRole, grantsBeyondActor } from '@/lib/staff-rules';
import { invalidInput, parseJson, staffCreateSchema } from '@/lib/validation';
import { invalidInvoiceGrants, COST_REQUIRED, costConflict, ROLE_PRESETS, PERMISSIONS } from '@/lib/staff-access';

export async function POST(request: NextRequest) {
  const context = await getStaffRequestContext(request, 'manage_users');
  if ('error' in context) return context.error;
  const body = await parseJson(request, staffCreateSchema);
  if (!body) return invalidInput();
  const { full_name, email, password, role = 'cashier', permissions } = body;
  if (!context.organizationId) return NextResponse.json({ error: 'لم يتم العثور على مؤسسة الحساب الحالي' }, { status: 403 });
  if (!canAssignRole(context.actor, role)) return NextResponse.json({ error: 'لا يمكنك تعيين هذا الدور' }, { status: 403 });
  const safePermissions = Object.fromEntries(PERMISSIONS.map((key) => [key, Boolean(permissions?.[key] ?? ROLE_PRESETS[role][key]) ]));
  if (invalidInvoiceGrants(role, safePermissions)) return NextResponse.json({ error: "تأكد من صلاحيات تعديل الفواتير والبيع وسجل المبيعات" }, {status:400});
  if (costConflict(permissions) || costConflict(safePermissions)) return NextResponse.json({ error: COST_REQUIRED }, { status: 400 });
  if (grantsBeyondActor(context.actor, safePermissions)) return NextResponse.json({ error: 'لا يمكنك منح صلاحيات لا تملكها أو تعديل حساب مدير' }, { status: 403 });
  const { data: created, error: authError } = await context.admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name }, app_metadata: { staff: true } });
  if (authError || !created.user) return authError?.message?.toLowerCase().includes('already') ? NextResponse.json({ error: 'هذا البريد الإلكتروني مسجّل مسبقاً' }, { status: 400 }) : apiError(authError, 'تعذر إنشاء الحساب');
  const { data: profile, error } = await context.admin.from('user_profiles').upsert({ id: created.user.id, email: created.user.email, full_name, organization_id: context.organizationId, role, permissions: safePermissions, invited_by: context.user.id, is_active: true }, { onConflict: 'id' }).select('*').single();
  if (error) { await context.admin.auth.admin.deleteUser(created.user.id); return apiError(error); }
  await logServerAudit(context.admin, { organizationId: context.organizationId, user: context.user, userName: context.actor.full_name, action: 'create_staff', entityType: 'staff', entityId: created.user.id, details: { email: created.user.email, role } });
  return NextResponse.json({ profile, credentials: { email: created.user.email, password } }, { status: 201 });
}
