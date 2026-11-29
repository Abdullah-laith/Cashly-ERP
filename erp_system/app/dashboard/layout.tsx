'use client';

import { useState, useEffect } from 'react';
import { Menu, X, Bell } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import Sidebar from "@/components/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState({ use_inventory: true, use_invoicing: true });
  const [userRole, setUserRole] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    const fetchData = async () => {
      // جلب الإعدادات
      const { data: settingsData } = await supabase.from('organization_settings').select('*').single();
      if (settingsData) {
        setSettings({
          use_inventory: settingsData.use_inventory ?? true,
          use_invoicing: settingsData.use_invoicing ?? true,
        });
      }

      // جلب صلاحية المستخدم
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: roleData } = await supabase.from('user_roles').select('role').eq('user_id', user.id).single();
        if (roleData) setUserRole(roleData.role);
      }
    };
    fetchData();
  }, []);

  const handleLogout = async () => {
    await supabase.auth.signOut();
    window.location.href = '/login';
  };

  return (
    <div className="flex min-h-screen w-full overflow-x-hidden bg-[#0F172A] text-white">
      {/* القائمة الجانبية */}
      <aside className="w-64 shrink-0 border-l border-slate-700/60 bg-[#0B1120] hidden md:flex flex-col">
        <div className="p-6 text-xl font-bold text-[#FF6B5B]">نظام ERP</div>
        <Sidebar settings={settings} />
      </aside>

      {mobileMenuOpen && (
        <button aria-label="إغلاق القائمة" className="fixed inset-0 z-40 bg-black/60 md:hidden" onClick={() => setMobileMenuOpen(false)} />
      )}
      <aside className={`fixed inset-y-0 right-0 z-50 flex w-[min(18rem,calc(100vw-2rem))] flex-col border-l border-slate-700/60 bg-[#0B1120] shadow-2xl transition-transform duration-200 md:hidden ${mobileMenuOpen ? 'translate-x-0' : 'translate-x-full'}`}>
        <div className="flex items-center justify-between p-5 text-xl font-bold text-[#FF6B5B]">
          <span>نظام ERP</span>
          <button aria-label="إغلاق القائمة" className="rounded-lg p-2 text-slate-300 hover:bg-slate-800" onClick={() => setMobileMenuOpen(false)}><X className="h-5 w-5" /></button>
        </div>
        <Sidebar settings={settings} onNavigate={() => setMobileMenuOpen(false)} />
      </aside>

      {/* المحتوى الرئيسي */}
      <div className="min-w-0 flex-1 flex flex-col">
        <header className="flex min-h-16 items-center justify-between gap-3 border-b border-slate-700/60 bg-[#0B1120] px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 sm:gap-4">
            <button aria-label="فتح القائمة" className="rounded-lg p-2 text-slate-200 hover:bg-slate-800 md:hidden" onClick={() => setMobileMenuOpen(true)}><Menu className="h-5 w-5" /></button>
            <span className="truncate font-semibold text-slate-200">لوحة التحكم</span>
            {userRole && (
              <span className="text-xs px-2 py-1 rounded-full bg-slate-800 text-[#FF6B5B] uppercase tracking-wider font-bold">
                {userRole}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button aria-label="الإشعارات" className="rounded-lg p-2 text-slate-300 hover:bg-slate-800"><Bell className="h-5 w-5" /></button>
          <DropdownMenu>
            <DropdownMenuTrigger>
              <Avatar className="cursor-pointer border border-slate-600">
                <AvatarImage src="/avatar.png" />
                <AvatarFallback className="bg-slate-700">أ</AvatarFallback>
              </Avatar>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56 bg-[#1E293B] border-slate-700" align="end">
              <DropdownMenuLabel className="text-slate-200">حساب المستخدم</DropdownMenuLabel>
              <DropdownMenuSeparator className="bg-slate-700" />
              <DropdownMenuItem className="text-slate-300">الملف الشخصي</DropdownMenuItem>
              <DropdownMenuItem onClick={handleLogout} className="text-red-400 cursor-pointer">
                تسجيل الخروج
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>
        </header>
        <main className="min-w-0 flex-1 p-3 sm:p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}
