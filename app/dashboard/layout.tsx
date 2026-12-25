'use client';

import { Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useDashboard } from '@/src/context/DashboardContext';
import { canAccessRoute, firstAllowedRoute } from '@/lib/permissions';
import Sidebar from '@/components/sidebar';
import Topbar from '@/components/layout/Topbar';
import GlobalSoundProvider from '@/components/global-sound-provider';
import { DashboardProvider } from '@/src/context/DashboardContext';
import TrialGuard from '@/components/trial-guard';
import OfflineBanner from '@/components/ui/OfflineBanner';
import { UndoToastProvider } from '@/components/ui/UndoToastProvider';

/** The account is read again by itself every few seconds; say so when the connection is the problem. */
function Checking() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = window.setTimeout(() => setSlow(true), 8000); return () => window.clearTimeout(timer); }, []);
  return <div className="grid min-h-screen place-items-center bg-[#09090B] p-6 text-center text-slate-300" dir="rtl"><div role="status">جاري التحقق من إعداد مشروعك...{slow && <><p className="mt-3 text-sm text-slate-400">الاتصال بالخادم بطيء أو مقطوع. نحاول من جديد تلقائياً.</p><button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-xl bg-orange-500 px-5 py-2 font-semibold text-white hover:bg-orange-600">إعادة المحاولة</button></>}</div></div>;
}

const noChange = () => () => {};

function DashboardContent({ children }: { children: React.ReactNode }) {
  // The account can arrive before this part hydrates; the first render must still match the static page.
  const hydrated = useSyncExternalStore(noChange, () => true, () => false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const pathname = usePathname();
  const { role, user, profile, organization, isAccountActive, isSuperAdmin, loading } = useDashboard();
  // Only the owner finishes the store setup; staff never go through it.
  const needsOnboarding = !loading && Boolean(user) && profile?.id === user?.id && organization.user_id === user?.id
    && (!role || role === 'owner' || role === 'admin' || isSuperAdmin) && organization.onboarding_completed === false;
  useEffect(() => { if (needsOnboarding) window.location.replace('/onboarding'); }, [needsOnboarding]);

  const actor = user && profile?.id === user.id ? { ...profile, role, is_super_admin: isSuperAdmin, is_active: isAccountActive } : null;
  const accessDenied = canAccessRoute(actor, pathname) ? null : firstAllowedRoute(actor) || '/login';
  const redirect = pathname === '/dashboard/shift' && accessDenied && canAccessRoute(actor, '/dashboard')
    ? '/dashboard'
    : pathname === '/dashboard' && actor && isAccountActive ? (accessDenied && canAccessRoute(actor, '/dashboard/shift') ? '/dashboard/shift' : accessDenied) : null;
  useEffect(() => {
    if (!loading && !needsOnboarding && redirect) window.location.replace(redirect);
  }, [loading, needsOnboarding, redirect]);

  if (!hydrated || loading || needsOnboarding || redirect) return <Checking />;
  if (!isAccountActive) return <div dir="rtl" className="grid min-h-screen place-items-center bg-[#09090B] p-6 text-center"><div><h1 className="text-2xl font-bold text-slate-100">تم إيقاف حسابك</h1><p className="mt-2 text-slate-300">تم إيقاف حسابك من قبل إدارة المتجر. تواصل مع صاحب المتجر للمساعدة.</p><button type="button" onClick={() => void supabase.auth.signOut({ scope: 'local' }).then(() => { window.location.href = '/login'; })} className="mt-6 rounded-xl bg-orange-500 px-5 py-3 font-semibold text-white hover:bg-orange-600">تسجيل الخروج</button></div></div>;
  if (accessDenied) return <div dir="rtl" className="grid min-h-screen place-items-center bg-[#09090B] p-6 text-center"><div><h1 className="text-2xl font-bold text-slate-100">ليس لديك صلاحية للوصول لهذه الصفحة</h1><p className="mt-2 text-slate-300">يمكنك العودة إلى صفحتك ومتابعة العمليات المسموحة لك.</p><a href={accessDenied} className="mt-6 inline-flex rounded-xl bg-orange-500 px-5 py-3 font-semibold text-white hover:bg-orange-600">العودة</a></div></div>;

  return <GlobalSoundProvider key={user?.id}><UndoToastProvider><div className="dashboard-shell bg-[#09090B] text-slate-100"><aside className="sidebar-slot hidden md:flex"><Sidebar /></aside>{mobileMenuOpen && <button type="button" aria-label="إغلاق القائمة" className="mobile-sidebar-backdrop md:hidden" onClick={() => setMobileMenuOpen(false)} />}<aside className={`mobile-sidebar ${mobileMenuOpen ? 'is-open' : ''}`} aria-hidden={!mobileMenuOpen}><Sidebar onNavigate={() => setMobileMenuOpen(false)} /></aside><div className="workspace"><OfflineBanner /><Topbar onMenuClick={() => setMobileMenuOpen(true)} /><main className="dashboard-main"><TrialGuard>{children}</TrialGuard></main></div></div></UndoToastProvider></GlobalSoundProvider>;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <DashboardProvider><Suspense fallback={<div className="min-h-screen bg-[#09090B]" />}><DashboardContent>{children}</DashboardContent></Suspense></DashboardProvider>;
}
