'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BarChart3, Boxes, Eye, EyeOff, KeyRound, Lock, Mail, ShieldCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { saveOrganizationSettings } from '@/lib/organization-settings';
import { AuthShowcase } from '@/components/auth/AuthShowcase';
import { soundEngine } from '@/lib/sound-engine';
import { getWhatsAppUrl } from '@/lib/support';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const updateEmail = (value: string) => { setEmail(value); setMessage(null); };
  const updatePassword = (value: string) => { setPassword(value); setMessage(null); };

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    soundEngine.playTap();
    setLoading(true);
    setMessage(null);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      soundEngine.playError();
      const text = error.message.toLowerCase().includes('invalid login credentials') ? 'البريد أو كلمة المرور غير صحيحة.' : /banned/i.test(error.message) ? 'هذا الحساب موقوف. راجع صاحب المتجر.' : 'تعذر تسجيل الدخول. حاول مرة أخرى.';
      setMessage({ type: 'error', text });
      setLoading(false);
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();
    let destination='/dashboard';
    if (user) {
      const { data: staffProfile } = await supabase.from('user_profiles').select('role').eq('id', user.id).maybeSingle();
      const isStaff = Boolean(staffProfile?.role) && staffProfile?.role !== 'owner' && staffProfile?.role !== 'admin';
      if(isStaff) destination='/dashboard/shift';
      const { data: settings, error: settingsError } = isStaff ? { data: { user_id: user.id }, error: null } : await supabase.from('organization_settings').select('user_id').eq('user_id', user.id).maybeSingle();
      // Only when there is really no row: a failed read must not reset an existing store.
      if (!settings && !settingsError) await saveOrganizationSettings(user.id, { default_currency: 'IQD', onboarding_completed: false, trial_starts_at: new Date().toISOString(), trial_ends_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(), subscription_status: 'trial' });
    }
    const next = new URLSearchParams(window.location.search).get('next') || '';
    if (/^\/(dashboard\/[\w/-]+|download)$/.test(next)) destination = next;
    soundEngine.playSuccess();
    setMessage({ type: 'success', text: 'تم تسجيل الدخول، جاري التحويل...' });
    window.location.href = destination;
  };

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('error') === 'invalid_link') setMessage({ type: 'error', text: 'الرابط غير صالح أو انتهت صلاحيته. اطلب رسالة جديدة.' });
  }, []);
  return (
    <main className="auth-page min-h-screen" dir="rtl">
      <div className="mx-auto grid min-h-screen max-w-[1440px] gap-6 p-0 lg:grid-cols-2 lg:p-6">
        <AuthShowcase />
        <section className="relative flex items-center justify-center px-4 py-8 sm:px-8"><div className="pointer-events-none absolute inset-0 opacity-5"><ShieldCheck className="absolute right-8 top-12 h-24 w-24 text-orange-500" /><KeyRound className="absolute bottom-16 left-10 h-32 w-32 text-orange-500" /></div>
          <div className="auth-card relative w-full max-w-lg rounded-3xl p-6 sm:p-10">
            <nav className="auth-tabs" aria-label="الحساب">
              <Link href="/login" aria-current="page">تسجيل الدخول</Link>
              <Link href="/signup">إنشاء حساب</Link>
            </nav>
            <div className="mb-8"><div className="mb-5 flex items-center gap-3"><img src="/brand/cashly-icon.png" alt="" className="h-12 w-12 drop-shadow-lg" /><div><p className="text-lg font-black text-slate-100">Cashly</p><p className="text-xs text-slate-300">مساحتك التجارية الذكية</p></div></div><h1 className="text-3xl font-black text-slate-100">مرحباً بعودتك</h1><p className="mt-2 text-sm text-slate-300">سجّل دخولك واستكمل إدارة تجارتك.</p></div>
            <form onSubmit={handleLogin} className="space-y-5">
              <Field label="البريد الإلكتروني" icon={<Mail />} type="email" value={email} onChange={updateEmail} placeholder="name@example.com" />
              <div className="space-y-2"><div className="flex items-center justify-between"><label className="text-sm font-bold text-slate-300">كلمة المرور</label><Link href="/forgot-password" onClick={() => soundEngine.playTap()} className="text-xs font-bold text-orange-300 hover:underline">نسيت كلمة المرور؟</Link></div><div className="relative"><Lock className="absolute right-3 top-3 h-5 w-5 text-slate-400" /><input aria-label="كلمة المرور" autoComplete="current-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => updatePassword(e.target.value)} className="auth-field h-12 w-full rounded-2xl border px-11 text-sm outline-none" required /><button type="button" onClick={() => { soundEngine.playTap(); setShowPassword(!showPassword); }} aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'} className="absolute left-3 top-3 text-slate-400 hover:text-orange-300">{showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button></div></div>
              {message && <div role={message.type === 'error' ? 'alert' : 'status'} className={`rounded-2xl border p-3 text-sm ${message.type === 'error' ? 'border-rose-500/40 bg-rose-500/15 font-medium text-rose-300' : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'}`}>{message.text}</div>}
              <button type="submit" disabled={loading} className="auth-shimmer h-13 flex w-full items-center justify-center rounded-2xl bg-gradient-to-l from-orange-500 to-amber-500 text-base font-black text-white shadow-lg shadow-orange-500/25 transition-all hover:from-orange-600 hover:to-amber-600 active:scale-[.98]">{loading ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : 'دخول النظام'}</button>
            </form>
            <a href={getWhatsAppUrl('مرحباً، أحتاج مساعدة بخصوص تسجيل الدخول أو الاشتراك في نظام Cashly.')} target="_blank" rel="noopener noreferrer" className="mt-6 flex items-center justify-center gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 text-sm font-bold text-emerald-300 hover:bg-emerald-500/25"><span className="text-lg text-green-500">◉</span><span><span className="block">تواصل معنا عبر واتساب</span><small className="font-normal text-emerald-300">هل تحتاج مساعدة أو ترغب بتفعيل حساب؟</small></span></a>
            <p className="mt-7 text-center text-sm text-slate-300">ليس لديك حساب؟ <Link href="/signup" className="font-black text-orange-300 hover:underline">أنشئ حساباً مجاناً</Link></p>
          </div>
        </section>
      </div>
      <section className="auth-login-explainer" aria-labelledby="login-explainer-title">
        <div className="auth-explainer-inner">
          <div className="auth-explainer-heading">
            <span className="auth-explainer-kicker">ابدأ بخطوة صغيرة، وشاهد الفرق يومياً</span>
            <h2 id="login-explainer-title">نظامك التجاري أوضح من أول أسبوع.</h2>
            <p>جرّب Cashly على شغلك الحقيقي لمدة 7 أيام، ثم راقب المبيعات والمخزون والفواتير من مكان واحد.</p>
          </div>
          <div className="auth-explainer-grid">
            <article className="auth-explainer-card">
              <span className="auth-explainer-icon orange"><KeyRound /></span>
              <div><h3>تجربة كاملة 7 أيام</h3><p>ابدأ بدون بطاقة ائتمان، وجهّز متجرك واكتشف الأدوات على بياناتك الحقيقية.</p></div>
            </article>
            <article className="auth-explainer-card">
              <span className="auth-explainer-icon emerald"><BarChart3 /></span>
              <div><h3>راقب يومك بوضوح</h3><p>تابع مبيعات اليوم، عدد الفواتير، والأداء من لوحة تحكم بسيطة وسريعة.</p></div>
            </article>
            <article className="auth-explainer-card">
              <span className="auth-explainer-icon sky"><Boxes /></span>
              <div><h3>مخزون وفواتير مرتبة</h3><p>اعرف ما الذي انباع وما تبقى، وأصدر فواتير PDF وشاركها بسهولة.</p></div>
            </article>
          </div>
          <div className="auth-explainer-proof"><span><strong>7</strong> أيام مجانية</span><span><strong>100%</strong> من أدواتك الأساسية</span><span><strong>24/7</strong> بياناتك متزامنة</span></div>
        </div>
      </section>
    </main>
  );
}

function Field({ label, icon, type, value, onChange, placeholder }: { label: string; icon: React.ReactNode; type: string; value: string; onChange: (value: string) => void; placeholder: string }) { return <div className="space-y-2"><label className="text-sm font-bold text-slate-300">{label}</label><div className="relative"><span className="absolute right-3 top-3 text-slate-400">{icon}</span><input aria-label={label} autoComplete="email" type={type} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="auth-field h-12 w-full rounded-2xl border px-11 text-sm outline-none" required /></div></div>; }
