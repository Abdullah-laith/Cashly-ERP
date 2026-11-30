import { createServerClient } from '@supabase/ssr';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase-admin';
import { hasPermission, type Permission } from '@/lib/permissions';

export async function getStaffRequestContext(request: NextRequest, permission: Permission) {
  const response = NextResponse.next();
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => request.cookies.getAll(), setAll: (cookies) => cookies.forEach(({ name, value, options }) => response.cookies.set(name, value, options)) },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 }) };
  const admin = getSupabaseAdmin();
  if (!admin) return { error: NextResponse.json({ error: 'مفتاح SUPABASE_SERVICE_ROLE_KEY غير مضاف في البيئة' }, { status: 503 }) };
  const { data: actor, error } = await admin.from('user_profiles').select('*').eq('id', user.id).maybeSingle();
  if (error) return { error: NextResponse.json({ error: 'تعذر التحقق من صلاحيات الحساب' }, { status: 500 }) };
  if (!actor || !hasPermission(actor, permission) || actor.is_active === false) return { error: NextResponse.json({ error: 'ليس لديك صلاحية إدارة الموظفين' }, { status: 403 }) };
  let organizationId = actor.organization_id as string | null;
  if (!organizationId) {
    const { data: owned } = await admin.from('organizations').select('id').eq('owner_id', user.id).maybeSingle();
    organizationId = owned?.id || null;
  }
  if (!organizationId) return { error: NextResponse.json({ error: 'لم يتم العثور على مؤسسة الحساب الحالي' }, { status: 403 }) };
  return { user, actor, organizationId, admin };
}

export function apiError(error: unknown, fallback = 'حدث خطأ غير متوقع') {
  const message = error instanceof Error ? error.message : fallback;
  return NextResponse.json({ error: message }, { status: 400 });
}
