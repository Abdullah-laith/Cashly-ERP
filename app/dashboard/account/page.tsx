'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Eye, EyeOff, KeyRound, LogOut, Mail, Phone, ShieldCheck, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { friendlyError } from '@/lib/friendly-error';
import { PASSWORD_MIN, passwordRules } from '@/lib/password-rules';
import { useDashboard } from '@/src/context/DashboardContext';
import { ROLE_LABELS } from '@/lib/permissions';
import { getWhatsAppUrl } from '@/lib/support';

export default function AccountPage() {
  const { user, profile, organization, role, isOwner, isSuperAdmin, refreshOrganization, loading } = useDashboard();
  const wantedTab = useSearchParams().get('tab') === 'security' ? 'security' : 'profile';
  const [tab, setTab] = useState<'profile' | 'security'>(wantedTab);
  useEffect(() => setTab(wantedTab), [wantedTab]);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [endingSessions, setEndingSessions] = useState(false);

  useEffect(() => {
    setFullName(String(profile?.full_name || user?.user_metadata?.full_name || ''));
    setPhone(String(profile?.phone || user?.user_metadata?.phone || ''));
  }, [profile, user]);

  const passwordScore = useMemo(() => passwordRules.filter((rule) => rule.test(password)).length, [password]);
  const passwordFields: Array<[string, string, (value: string) => void]> = [['الحالية', currentPassword, setCurrentPassword], ['الجديدة', password, setPassword], ['التأكيد', confirm, setConfirm]];
  const roleLabel = isSuperAdmin ? 'مدير النظام' : ROLE_LABELS[role || ''] || role || 'موظف';
  const subscriptionEnd = organization.subscription_status === 'active' ? organization.subscription_ends_at : organization.trial_ends_at;
  const subscriptionText = isSuperAdmin || organization.subscription_status === 'lifetime' ? 'وصول دائم' : organization.subscription_status === 'active' ? 'اشتراك فعّال' : 'باقة تجريبية';
  const days = organization.subscription_status === 'lifetime' || isSuperAdmin ? null : subscriptionEnd ? Math.max(0, Math.ceil((new Date(subscriptionEnd).getTime() - Date.now()) / 86400000)) : null;

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!user || !fullName.trim()) return toast.error('اكتب الاسم الكامل أولاً');
    setSavingProfile(true);
    const profileResult = await supabase.from('user_profiles').update({ full_name: fullName.trim() }).eq('id', user.id);
    const authResult = await supabase.auth.updateUser({ data: { full_name: fullName.trim(), phone: phone.trim() } });
    const failure = profileResult.error || authResult.error;
    if (failure) toast.error(friendlyError(failure, 'تعذر حفظ البيانات الشخصية'));
    else { toast.success('تم حفظ بياناتك الشخصية'); await refreshOrganization(); }
    setSavingProfile(false);
  };

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!user?.email) return toast.error('تعذر معرفة بريد الحساب');
    if (!passwordRules.every((rule) => rule.test(password))) return toast.error(`كلمة المرور يجب أن تكون ${PASSWORD_MIN} أحرف على الأقل وفيها حرف كبير وصغير ورقم ورمز`);
    if (password !== confirm) return toast.error('تأكيد كلمة المرور غير متطابق');
    setSavingPassword(true);
    const verification = await supabase.auth.signInWithPassword({ email: user.email, password: currentPassword });
    if (verification.error) { toast.error(/invalid login credentials/i.test(verification.error.message) ? 'كلمة المرور الحالية غير صحيحة' : friendlyError(verification.error)); setSavingPassword(false); return; }
    const { error } = await supabase.auth.updateUser({ password });
    if (error) toast.error(friendlyError(error, 'تعذر تغيير كلمة المرور')); else { toast.success('تم تغيير كلمة المرور بنجاح'); setCurrentPassword(''); setPassword(''); setConfirm(''); }
    setSavingPassword(false);
  };

  const sendReset = async () => {
    if (!user?.email) return;
    setSendingReset(true);
    const { error } = await supabase.auth.resetPasswordForEmail(user.email, { redirectTo: `${window.location.origin}/auth/callback?next=/reset-password` });
    if (error) toast.error('تعذر إرسال الرابط'); else toast.success('تم إرسال رابط إعادة التعيين إلى بريدك');
    setSendingReset(false);
  };

  const signOutOthers = async () => {
    if (!window.confirm('هل تريد تسجيل الخروج من جميع الأجهزة الأخرى؟')) return;
    setEndingSessions(true);
    const { error } = await supabase.auth.signOut({ scope: 'others' });
    if (error) toast.error('تعذر إنهاء الجلسات الأخرى'); else toast.success('تم تسجيل الخروج من الأجهزة الأخرى');
    setEndingSessions(false);
  };

  if (loading) return <div className="p-8 text-slate-300" dir="rtl">جاري تحميل بيانات الحساب...</div>;
  return <div dir="rtl" className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
    <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-6 sm:flex-row sm:items-end"><div><p className="text-sm font-bold text-orange-300">الحساب والأمان</p><h1 className="mt-1 text-3xl font-black text-slate-100">حسابي والبيانات الشخصية</h1><p className="mt-2 text-sm text-slate-400">تحكم في بياناتك، كلمة المرور، والجلسات المتصلة.</p></div><Link href="/dashboard" className="text-sm font-bold text-orange-300 hover:underline">العودة إلى لوحة التحكم</Link></div>
    <div className="flex gap-2 rounded-2xl border border-white/[0.07] bg-[#141417] p-2 shadow-sm"><button type="button" onClick={() => setTab('profile')} className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold ${tab === 'profile' ? 'bg-orange-500/15 text-orange-300' : 'text-slate-400 hover:bg-[#18181B]'}`}><UserRound className="h-4 w-4" />البيانات الشخصية</button><button type="button" onClick={() => setTab('security')} className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold ${tab === 'security' ? 'bg-orange-500/15 text-orange-300' : 'text-slate-400 hover:bg-[#18181B]'}`}><ShieldCheck className="h-4 w-4" />الأمان وكلمة المرور</button></div>
    {tab === 'profile' ? <div className="grid gap-6 lg:grid-cols-[1.3fr_.7fr]">
      <form onSubmit={saveProfile} className="rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-sm"><h2 className="text-lg font-black text-slate-100">معلوماتك الأساسية</h2><div className="mt-5 space-y-4"><label className="block text-sm font-bold text-slate-300">الاسم الكامل<input value={fullName} onChange={(event) => setFullName(event.target.value)} className="mt-2 h-12 w-full rounded-xl border border-white/[0.07] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="block text-sm font-bold text-slate-300">رقم الهاتف<input value={phone} onChange={(event) => setPhone(event.target.value)} className="mt-2 h-12 w-full rounded-xl border border-white/[0.07] px-3 font-normal outline-none focus:border-orange-400" /></label><div className="rounded-xl bg-[#18181B] p-3 text-sm text-slate-300"><span className="flex items-center gap-2"><Mail className="h-4 w-4 text-orange-300" />{user?.email || '—'}</span><span className="mt-2 flex items-center gap-2"><Phone className="h-4 w-4 text-orange-300" />{phone || 'لم يضف رقماً بعد'}</span></div></div><button disabled={savingProfile} className="mt-5 rounded-xl bg-orange-500 px-5 py-3 font-bold text-white hover:bg-orange-600 disabled:opacity-60">{savingProfile ? 'جاري الحفظ...' : 'حفظ البيانات'}</button></form>
      <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-sm"><h2 className="text-lg font-black text-slate-100">ملخص الحساب</h2><dl className="mt-5 space-y-4 text-sm"><div><dt className="text-slate-400">الدور</dt><dd className="mt-1 font-bold text-slate-100">{roleLabel}</dd></div><div><dt className="text-slate-400">تاريخ الانضمام</dt><dd className="mt-1 font-bold text-slate-100">{user?.created_at ? new Date(user.created_at).toLocaleDateString('ar-IQ-u-nu-latn') : '—'}</dd></div></dl></div>
    </div> : <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={changePassword} className="rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-sm"><div className="flex items-center gap-3"><KeyRound className="h-5 w-5 text-orange-300" /><div><h2 className="text-lg font-black text-slate-100">تغيير كلمة المرور</h2><p className="text-sm text-slate-400">تحقق من كلمة المرور الحالية أولاً.</p></div></div><div className="mt-5 space-y-3">{passwordFields.map(([label, value, setter]) => <label key={String(label)} className="block text-sm font-bold text-slate-300">كلمة المرور {label}<span className="relative mt-2 block"><input type={showPasswords ? 'text' : 'password'} value={String(value)} onChange={(event) => (setter as (value: string) => void)(event.target.value)} className="h-11 w-full rounded-xl border border-white/[0.07] px-3 pl-10 font-normal outline-none focus:border-orange-400" />{label === 'الجديدة' && <button type="button" aria-label={showPasswords ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'} onClick={() => setShowPasswords((value) => !value)} className="absolute left-3 top-3 text-slate-400">{showPasswords ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>}</span></label>)}</div><div className="mt-3 flex gap-1">{[0, 1, 2, 3].map((score) => <span key={score} className={`h-1.5 flex-1 rounded-full ${passwordScore > score ? passwordScore >= 3 ? 'bg-emerald-500' : 'bg-amber-400' : 'bg-[#27272A]'}`} />)}</div><button disabled={savingPassword} className="mt-5 w-full rounded-xl bg-orange-500 px-5 py-3 font-bold text-white hover:bg-orange-600 disabled:opacity-60">{savingPassword ? 'جاري التحديث...' : 'تحديث كلمة المرور'}</button></form>
      <div className="space-y-6"><div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-sm"><h2 className="text-lg font-black text-slate-100">خيارات الأمان</h2><p className="mt-2 text-sm text-slate-400">إذا نسيت كلمة المرور الحالية، استخدم رابط البريد.</p><button type="button" disabled={sendingReset} onClick={() => void sendReset()} className="mt-4 flex items-center gap-2 rounded-xl border border-orange-500/40 bg-orange-500/15 px-4 py-3 text-sm font-bold text-orange-300">{sendingReset ? 'جاري الإرسال...' : 'إرسال رابط إعادة التعيين إلى بريدي'}</button><button type="button" disabled={endingSessions} onClick={() => void signOutOthers()} className="mt-3 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm font-bold text-rose-300"><LogOut className="h-4 w-4" />{endingSessions ? 'جاري الإنهاء...' : 'تسجيل الخروج من الأجهزة الأخرى'}</button></div>{isOwner && <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-sm"><h2 className="text-lg font-black text-slate-100">الاشتراك والباقة</h2><p className="mt-3 text-2xl font-black text-orange-300">{subscriptionText}</p>{days !== null && <p className="mt-2 text-sm text-slate-400">متبقي {days} يوم{subscriptionEnd ? ` • ينتهي ${new Date(subscriptionEnd).toLocaleDateString('ar-IQ-u-nu-latn')}` : ''}</p>}<p className="mt-2 text-sm text-slate-400">{organization.plan_name || 'الباقة الحالية'}</p>{!isSuperAdmin && organization.subscription_status !== 'lifetime' && <a href={getWhatsAppUrl('مرحباً، أرغب بتجديد اشتراكي في Cashly.')} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex rounded-xl bg-green-600 px-4 py-3 text-sm font-bold text-white">تواصل للتجديد عبر واتساب</a>}</div>}</div>
    </div>}
  </div>;
}
