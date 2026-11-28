'use client';

import { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import Sidebar from "@/components/sidebar";
import Topbar from "@/components/layout/Topbar";
import GlobalSoundProvider from "@/components/global-sound-provider";
import { OrganizationProvider } from '@/components/organization-provider';
import TrialGuard from '@/components/trial-guard';
import OfflineBanner from '@/components/ui/OfflineBanner';
import { UndoToastProvider } from '@/components/ui/UndoToastProvider';
import { canAccessRoute } from '@/lib/permissions';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [userRole, setUserRole] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [checkingOnboarding, setCheckingOnboarding] = useState(true);
  const [accessDenied, setAccessDenied] = useState(false);

  useEffect(() => {
    const fetchData = async () => {
      // جلب صلاحية المستخدم
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const [{ data: roleData }, { data: settingsData }] = await Promise.all([
          supabase.from('user_roles').select('role').eq('user_id', user.id).maybeSingle(),
          supabase.from('organization_settings').select('onboarding_completed').eq('user_id', user.id).maybeSingle(),
        ]);
        if (roleData) {
          setUserRole(roleData.role);
          if (!canAccessRoute(roleData.role, window.location.pathname)) setAccessDenied(true);
        }
        if (settingsData && settingsData.onboarding_completed === false) {
          window.location.replace('/onboarding');
          return;
        }
      }
    };
    fetchData().finally(() => setCheckingOnboarding(false));
  }, []);

  if (checkingOnboarding) return <div className="grid min-h-screen place-items-center bg-[#F8FAFC] text-slate-500" dir="rtl">جاري التحقق من إعداد مشروعك...</div>;
  if (accessDenied) return <div dir="rtl" className="grid min-h-screen place-items-center bg-[#F8FAFC] p-6 text-center"><div><h1 className="text-2xl font-bold text-slate-900">ليس لديك صلاحية للوصول لهذه الصفحة</h1><p className="mt-2 text-slate-500">يمكنك العودة إلى نقطة البيع ومتابعة العمليات المسموحة لك.</p><a href="/dashboard/invoicing" className="mt-6 inline-flex rounded-xl bg-orange-500 px-5 py-3 font-semibold text-white hover:bg-orange-600">العودة إلى نقطة البيع</a></div></div>;

  return (
    <OrganizationProvider>
      <GlobalSoundProvider>
      <UndoToastProvider>
      <div className="dashboard-shell min-h-screen bg-[#F8FAFC] text-[#0F172A]">
        <OfflineBanner />
        <aside className="sidebar-slot hidden md:flex">
          <Sidebar />
        </aside>
        {mobileMenuOpen && (
          <button
            type="button"
            aria-label="إغلاق القائمة"
            className="mobile-sidebar-backdrop md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}
        <aside className={`mobile-sidebar ${mobileMenuOpen ? 'is-open' : ''}`} aria-hidden={!mobileMenuOpen}>
          <Sidebar onNavigate={() => setMobileMenuOpen(false)} />
        </aside>
        <div className="workspace">
          <Topbar onMenuClick={() => setMobileMenuOpen(true)} />
          <main className="dashboard-main"><TrialGuard>{children}</TrialGuard></main>
        </div>
      </div>
      </UndoToastProvider>
      </GlobalSoundProvider>
    </OrganizationProvider>
  );
}
