'use client';

import { FormEvent, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const rules = [(v: string) => v.length >= 10, (v: string) => /[A-Z]/.test(v) && /[a-z]/.test(v), (v: string) => /\d/.test(v), (v: string) => /[^A-Za-z\d]/.test(v)];

export default function ResetPasswordPage() {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent) => { event.preventDefault(); if (!rules.every((rule) => rule(password)) || password !== confirm) { setMessage('كلمة المرور لا تطابق المتطلبات أو التأكيد غير متطابق.'); return; } setSaving(true); const { error } = await supabase.auth.updateUser({ password }); setMessage(error ? 'تعذر تحديث كلمة المرور. أعد طلب رابط جديد.' : 'تم تحديث كلمة المرور بنجاح. يمكنك تسجيل الدخول الآن.'); setSaving(false); };
  return <main className="auth-page grid min-h-screen place-items-center p-4 text-slate-900" dir="rtl"><form onSubmit={submit} className="auth-card w-full max-w-md space-y-5 rounded-3xl p-8"><h1 className="text-2xl font-black">تعيين كلمة مرور جديدة</h1><p className="text-sm text-slate-600">اختر كلمة مرور قوية لحماية حسابك.</p><Input type="password" value={password} onChange={(e) => { setPassword(e.target.value); setMessage(''); }} placeholder="كلمة المرور الجديدة" className="auth-field border text-slate-900" /><Input type="password" value={confirm} onChange={(e) => { setConfirm(e.target.value); setMessage(''); }} placeholder="تأكيد كلمة المرور" className="auth-field border text-slate-900" />{message && <p className={`rounded-xl border p-3 text-sm font-medium ${message.startsWith('تم') ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700'}`}>{message}</p>}<Button disabled={saving} className="h-12 w-full bg-gradient-to-l from-orange-500 to-amber-500 font-bold text-white">{saving ? 'جاري الحفظ...' : 'حفظ كلمة المرور'}</Button></form></main>;
}
