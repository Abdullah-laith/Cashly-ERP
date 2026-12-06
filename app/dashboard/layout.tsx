'use client';

import { Suspense, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useDashboard } from '@/src/context/DashboardContext';
import { canAccessRoute, firstAllowedRoute, hasPermission } from '@/lib/permissions';
import Sidebar from '@/components/sidebar';
import Topbar from '@/components/layout/Topbar';
import GlobalSoundProvider from '@/components/global-sound-provider';
import { DashboardProvider } from '@/src/context/DashboardContext';
import InstallPrompt from '@/components/pwa/InstallPrompt';
import TrialGuard from '@/components/trial-guard';
import OfflineBanner from '@/components/ui/OfflineBanner';
import { UndoToastProvider } from '@/components/ui/UndoToastProvider';

function DashboardContent({ children }: { children: React.ReactNode }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [checkingOnboarding, setCheckingOnboarding] = useState(true);
  const [accessDenied, setAccessDenied] = useState<string | false>(false);
  const pathname = usePathname();
  const { role, user, profile, isAccountActive, isSuperAdmin, loading } = useDashboard();

  useEffect(() => {
    let active = true;
    const fetchData = async () => {
      if (loading) return;
      // staff (any non-owner role) never go through onboarding
      const isStaff = Boolean(role) && role !== 'owner' && role !== 'admin' && !isSuperAdmin;
      if (user && !isStaff) {
        const { data: settingsData, error } = await supabase.from('organization_settings').select('onboarding_completed').eq('user_id', user.id).maybeSingle();
        if (error) console.error('Failed to load onboarding status:', error.message);
        if (settingsData?.onboarding_completed === false) { window.location.replace('/onboarding'); return; }
      }
      if (active) setCheckingOnboarding(false);
    };
    void fetchData();
    return () => { active = false; };
  }, [user, role, isSuperAdmin, loading]);

  useEffect(() => {
    if (!profile) return;
    const p = { ...profile, role, is_super_admin: isSuperAdmin, is_active: isAccountActive };
    const denied = !canAccessRoute(p, pathname);
    // staff without dashboard-profit access skip the home page
    const target = pathname === '/dashboard' && !hasPermission(p, 'view_dashboard_profits') ? firstAllowedRoute(p) : null;
    if (target) { window.location.replace(target); return; }
    setAccessDenied(denied ? firstAllowedRoute(p) || '/login' : false);
  }, [profile, role, isSuperAdmin, isAccountActive, pathname]);

  if (checkingOnboarding) return <div className="grid min-h-screen place-items-center bg-[#09090B] text-slate-300" dir="rtl">جاري التحقق من إعداد مشروعك...</div>;
  if (!isAccountActive && !isSuperAdmin) return <div dir="rtl" className="grid min-h-screen place-items-center bg-[#09090B] p-6 text-center"><div><h1 className="text-2xl font-bold text-slate-100">تم إيقاف حسابك</h1><p className="mt-2 text-slate-300">تم إيقاف حسابك من قبل إدارة المتجر. تواصل مع صاحب المتجر للمساعدة.</p><button type="button" onClick={() => void supabase.auth.signOut().then(() => { window.location.href = '/login'; })} className="mt-6 rounded-xl bg-orange-500 px-5 py-3 font-semibold text-white hover:bg-orange-600">تسجيل الخروج</button></div></div>;
  if (accessDenied) return <div dir="rtl" className="grid min-h-screen place-items-center bg-[#09090B] p-6 text-center"><div><h1 className="text-2xl font-bold text-slate-100">ليس لديك صلاحية للوصول لهذه الصفحة</h1><p className="mt-2 text-slate-300">يمكنك العودة إلى صفحتك ومتابعة العمليات المسموحة لك.</p><a href={accessDenied} className="mt-6 inline-flex rounded-xl bg-orange-500 px-5 py-3 font-semibold text-white hover:bg-orange-600">العودة</a></div></div>;

  return <GlobalSoundProvider><UndoToastProvider><div className="dashboard-shell bg-[#09090B] text-slate-100"><OfflineBanner /><InstallPrompt /><aside className="sidebar-slot hidden md:flex"><Sidebar /></aside>{mobileMenuOpen && <button type="button" aria-label="إغلاق القائمة" className="mobile-sidebar-backdrop md:hidden" onClick={() => setMobileMenuOpen(false)} />}<aside className={`mobile-sidebar ${mobileMenuOpen ? 'is-open' : ''}`} aria-hidden={!mobileMenuOpen}><Sidebar onNavigate={() => setMobileMenuOpen(false)} /></aside><div className="workspace"><Topbar onMenuClick={() => setMobileMenuOpen(true)} /><main className="dashboard-main"><TrialGuard>{children}</TrialGuard></main></div></div></UndoToastProvider></GlobalSoundProvider>;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <DashboardProvider><Suspense fallback={<div className="min-h-screen bg-[#09090B]" />}><DashboardContent>{children}</DashboardContent></Suspense></DashboardProvider>;
}
