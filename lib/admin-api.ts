import { createServerClient } from '@supabase/ssr';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase-admin';

export async function requireSuperAdmin(request: NextRequest) {
  const response = NextResponse.next();
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => request.cookies.getAll(), setAll: (cookies) => cookies.forEach(({ name, value, options }) => response.cookies.set(name, value, options)) },
  });
  const authorization = request.headers.get('authorization');
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
  const { data: { user }, error: authError } = token ? await supabase.auth.getUser(token) : await supabase.auth.getUser();
  if (authError || !user) return { error: NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 }) };
  const admin = getSupabaseAdmin();
  if (!admin) return { error: NextResponse.json({ error: 'إعداد SUPABASE_SERVICE_ROLE_KEY مفقود على الخادم' }, { status: 503 }) };
  const { data: profile, error: profileError } = await admin.from('user_profiles').select('id,is_super_admin,organization_id').eq('id', user.id).maybeSingle();
  if (profileError) return { error: NextResponse.json({ error: `تعذر التحقق من الصلاحيات: ${profileError.message}` }, { status: 500 }) };
  if (!profile?.is_super_admin) return { error: NextResponse.json({ error: 'هذه العملية متاحة للسوبر أدمن فقط' }, { status: 403 }) };
  return { admin, user, profile };
}

export function adminError(error: unknown) {
  const message = error instanceof Error ? error.message : typeof error === 'object' && error && 'message' in error ? String(error.message) : 'حدث خطأ غير متوقع';
  return NextResponse.json({ error: message }, { status: 500 });
}
