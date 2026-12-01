'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { supabase } from '@/lib/supabase';

const rules = [(value: string) => value.length >= 6, (value: string) => /[A-Z]/.test(value) && /[a-z]/.test(value), (value: string) => /\d/.test(value), (value: string) => /[^A-Za-z\d]/.test(value)];

export default function ResetPasswordPage() {
  const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState(''); const [message, setMessage] = useState(''); const [saving, setSaving] = useState(false); const [ready, setReady] = useState(false); const [show, setShow] = useState(false);
  useEffect(() => {
    let mounted = true;
    const initialize = async () => {
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const accessToken = hash.get('access_token'); const refreshToken = hash.get('refresh_token');
      if (accessToken && refreshToken) await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      const { data: { session } } = await supabase.auth.getSession();
      if (mounted) { setReady(Boolean(session)); if (!session) setMessage('رابط الاستعادة غير صالح أو انتهت صلاحيته. اطلب رابطاً جديداً.'); }
    };
    void initialize();
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => { if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') { setReady(Boolean(session)); setMessage(''); } });
    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, []);
  const submit = async (event: FormEvent) => { event.preventDefault(); if (!ready) return setMessage('افتح رابط الاستعادة من بريدك أولاً.'); if (!rules.every((rule) => rule(password)) || password !== confirm) return setMessage('كلمة المرور يجب أن تكون 6 أحرف وتحتوي حروفاً ورقماً ورمزاً، مع تطابق التأكيد.'); setSaving(true); const { error } = await supabase.auth.updateUser({ password }); if (error) setMessage('تعذر تحديث كلمة المرور. اطلب رابطاً جديداً.'); else { setMessage('تم تحديث كلمة المرور بنجاح. جاري تحويلك إلى لوحة التحكم...'); setTimeout(() => { window.location.href = '/dashboard'; }, 800); } setSaving(false); };
  return <main className="auth-page grid min-h-screen place-items-center p-4 text-slate-100" dir="rtl"><form onSubmit={submit} className="auth-card w-full max-w-md space-y-5 rounded-3xl p-8"><div className="flex items-center gap-3"><span className="grid h-11 w-11 place-items-center rounded-2xl bg-orange-100 text-orange-700"><KeyRound className="h-5 w-5" /></span><div><h1 className="text-2xl font-black">تعيين كلمة مرور جديدة</h1><p className="text-sm text-slate-400">اختر كلمة مرور قوية لحماية حسابك.</p></div></div><label className="block text-sm font-bold text-slate-300">كلمة المرور الجديدة<span className="relative mt-2 block"><input required disabled={!ready} type={show ? 'text' : 'password'} value={password} onChange={(event) => { setPassword(event.target.value); setMessage(''); }} className="auth-field h-12 w-full rounded-2xl border px-3 pl-11 outline-none" /><button type="button" onClick={() => setShow((value) => !value)} className="absolute left-3 top-3 text-slate-400">{show ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button></span></label><label className="block text-sm font-bold text-slate-300">تأكيد كلمة المرور<input required disabled={!ready} type={show ? 'text' : 'password'} value={confirm} onChange={(event) => { setConfirm(event.target.value); setMessage(''); }} className="auth-field mt-2 h-12 w-full rounded-2xl border px-3 outline-none" /></label>{message && <p className={`rounded-xl border p-3 text-sm font-medium ${message.startsWith('تم') ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : 'border-rose-500/40 bg-rose-500/150/15 text-rose-300'}`}>{message}</p>}{!ready ? <Link href="/forgot-password" className="block text-center text-sm font-bold text-orange-600 hover:underline">طلب رابط استعادة جديد</Link> : <button disabled={saving} className="h-12 w-full rounded-2xl bg-gradient-to-l from-orange-500 to-amber-500 font-bold text-white disabled:opacity-60">{saving ? 'جاري الحفظ...' : 'حفظ كلمة المرور'}</button>}</form></main>;
}
