import { createServerClient } from '@supabase/ssr';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { authCallbackSchema } from '@/lib/validation';

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const parsed = authCallbackSchema.safeParse({ code: requestUrl.searchParams.get('code') ?? undefined, next: requestUrl.searchParams.get('next') || undefined });
  if (!parsed.success) return NextResponse.redirect(new URL('/login?error=invalid_link', requestUrl.origin));
  const { code, next } = parsed.data;
  const response = NextResponse.redirect(new URL(next, requestUrl.origin));

  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll() { return request.cookies.getAll(); },
      setAll(cookiesToSet) { cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options)); },
    },
  });
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return NextResponse.redirect(new URL('/login?error=invalid_link', requestUrl.origin));
  return response;
}
