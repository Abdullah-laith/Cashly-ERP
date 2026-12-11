'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { KeyRound, Mail } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getWhatsAppUrl } from '@/lib/support';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => { event.preventDefault(); if (!email.trim()) { setError('اكتب بريدك الإلكتروني أولاً.'); return; } setLoading(true); setError(''); const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/auth/callback?next=/reset-password` }); if (resetError) setError('تعذر إرسال الرابط الآن. حاول مرة أخرى.'); else setSent(true); setLoading(false); };
  return <main className="auth-page grid min-h-screen place-items-center p-4 text-slate-100" dir="rtl"><div className="auth-card w-full max-w-md rounded-3xl p-8"><div className="mb-6 flex items-center gap-3"><img src="/brand/cashly-icon.png" alt="" className="h-12 w-12" /><div><p className="text-lg font-black">Cashly</p><p className="text-xs text-slate-400">استعادة الوصول إلى حسابك</p></div></div>{sent ? <div className="space-y-5"><div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/15 p-4 text-sm leading-7 text-emerald-300">تم إرسال رابط الاستعادة إن كان البريد مسجلاً لدينا. تفقد البريد الوارد ومجلد Spam.</div><a href={getWhatsAppUrl('مرحباً، لا أستطيع الوصول إلى بريدي وأحتاج مساعدة في حساب Cashly.')} target="_blank" rel="noopener noreferrer" className="block rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 text-center text-sm font-bold text-emerald-300">تواصل مع الدعم عبر واتساب</a><Link href="/login" className="block text-center text-sm font-bold text-orange-300 hover:underline">العودة إلى تسجيل الدخول</Link></div> : <form onSubmit={submit} className="space-y-5"><div><h1 className="text-2xl font-black">نسيت كلمة المرور؟</h1><p className="mt-2 text-sm leading-6 text-slate-400">أدخل بريدك وسنرسل لك رابطاً آمناً لإعادة تعيينها.</p></div><label className="block text-sm font-bold text-slate-300">البريد الإلكتروني<span className="relative mt-2 block"><Mail className="absolute right-3 top-3 h-5 w-5 text-slate-400" /><input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" className="auth-field h-12 w-full rounded-2xl border px-11 outline-none" /></span></label>{error && <p className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}<button disabled={loading} className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-orange-500 to-amber-500 font-black text-white disabled:opacity-60"><KeyRound className="h-4 w-4" />{loading ? 'جاري الإرسال...' : 'إرسال رابط الاستعادة'}</button><Link href="/login" className="block text-center text-sm font-bold text-slate-400 hover:text-orange-300">العودة إلى تسجيل الدخول</Link></form>}</div></main>;
}
