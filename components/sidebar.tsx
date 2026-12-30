import { cn } from "@/lib/utils";
import {
  LayoutDashboard, ShoppingCart, Users, Boxes, Receipt, Activity as ActivityIcon,
  Wallet, UserShield, BarChart3, Settings,
  LogOut, ChevronDown, X, Crown, RotateCcw, Trash2, Shield, FileUp
} from 'lucide-react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { useEffect, useState } from 'react';
import { useOrganization } from '@/components/organization-provider';
import { useUserRole, type Permission } from '@/lib/permissions';
import { storeWords } from '@/lib/business-profiles';

const menuItems = [
  { name: 'مساحة العمل', path: '/dashboard/shift', icon: ActivityIcon },
  { name: 'لوحة التحكم', path: '/dashboard', icon: LayoutDashboard },
  {
    name: 'المبيعات', icon: Receipt, children: [
      { name: 'إنشاء فاتورة', path: '/dashboard/invoicing' },
      { name: 'سجل المبيعات', path: '/dashboard/sales' },
      { name: 'الطلبات الراجعة', path: '/dashboard/returns', icon: RotateCcw }
    ]
  },
  { name: 'العملاء', path: '/dashboard/customers', icon: Users },
  { name: 'المخزون والمنتجات', path: '/dashboard/inventory', icon: Boxes },
  {
    name: 'المشتريات', icon: ShoppingCart, children: [
      { name: 'سجل المشتريات', path: '/dashboard/purchases' },
      { name: 'الموردون', path: '/dashboard/purchases/suppliers' }
    ]
  },
  {
    name: 'المالية', icon: Wallet, children: [
      { name: 'المصاريف', path: '/dashboard/finance/expenses' },
      { name: 'حركة الصندوق', path: '/dashboard/accounts' },
      { name: 'الديون والتحصيل', path: '/dashboard/debts' },
      { name: 'تقفيل الصندوق', path: '/dashboard/closing' }
    ]
  },
  { name: 'المستخدمون', icon: UserShield, path: '/dashboard/users' },
  { name: 'التقارير', path: '/dashboard/reports', icon: BarChart3 },
  { name: 'عندك بيانات قديمة؟', path: '/dashboard/import', icon: FileUp },
  { name: 'الإعدادات', path: '/dashboard/settings', icon: Settings },
];

// Icon tones use only the dashboard's own palette: copper, emerald, amber, rose and warm grey.
const navTone: Record<string, string> = {
  'مساحة العمل': '#ff9249',
  'لوحة التحكم': '#E08A52',
  'المبيعات': '#34D399',
  'العملاء': '#E8B04B',
  'المخزون والمنتجات': '#E08A52',
  'المشتريات': '#F06B7E',
  'المالية': '#34D399',
  'المستخدمون': '#E8B04B',
  'التقارير': '#E08A52',
  'عندك بيانات قديمة؟': '#E8B04B',
  'الإعدادات': '#B9B3AC',
  'إدارة الاشتراكات': '#E08A52',
  'سجل الحركات': '#B9B3AC',
  'سلة المحذوفات': '#F06B7E',
};
const toneStyle = (name: string) => ({ '--nav-tone': navTone[name] } as React.CSSProperties);

export default function Sidebar({ onNavigate }: { onNavigate?: () => void } = {}) {
  const pathname = usePathname();
  const { organization, trialDaysRemaining, subscriptionDaysRemaining, isSuperAdmin, returnedCount, trashCount } = useOrganization();
  const [openItems, setOpenItems] = useState<string[]>([]);
  // Exact match for the dashboard home; prefix match elsewhere so nested pages (e.g. /customers/123) keep their section active. Query params never affect usePathname().
  const isActivePath = (path?: string) => !!path && (path === '/dashboard' ? pathname === path : pathname === path || pathname.startsWith(path + '/'));
  useEffect(() => {
    const activeGroup = menuItems.find(item => item.children?.some(child => isActivePath(child.path)));
    if (activeGroup) setOpenItems([activeGroup.name]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  const { can, isOwner } = useUserRole();
  const menuPermission = (path: string): Permission | null => {
    if (path === '/dashboard') return 'view_dashboard_profits';
    if (path.startsWith('/dashboard/invoicing')) return 'pos_sell';
    if (path.startsWith('/dashboard/sales')) return 'view_sales';
    if (path.startsWith('/dashboard/returns')) return 'manage_returns';
    if (path.startsWith('/dashboard/customers')) return 'manage_customers';
    if (path.startsWith('/dashboard/inventory')) return 'manage_inventory';
    if (path.startsWith('/dashboard/purchases')) return 'manage_purchases';
    if (path.startsWith('/dashboard/reports')) return 'view_reports';
    if (path.startsWith('/dashboard/finance') || path.startsWith('/dashboard/accounts') || path.startsWith('/dashboard/debts') || path.startsWith('/dashboard/closing')) return 'manage_finance';
    if (path.startsWith('/dashboard/users')) return 'manage_users';
    if (path.startsWith('/dashboard/settings')) return 'manage_settings';
    return null;
  };
  const visibleMenuItems = menuItems.filter(item => item.path !== (isOwner ? '/dashboard/shift' : '/dashboard/import')).map(item => item.children ? { ...item, children: item.children.filter(child => { if (child.path === '/dashboard/debts' && (!can('manage_customers') || !can('view_sales'))) return false;
    if (child.path === '/dashboard/returns' && !can('view_sales')) return false;
    const permission = menuPermission(child.path); return !permission || can(permission); }) } : item).filter(item => !item.children || item.children.length > 0).filter(item => { const permission = item.path ? menuPermission(item.path) : null; return !permission || can(permission); });

  // The same places under the words of this kind of shop: a restaurant sees «المنيو والمواد».
  const words = storeWords(organization);
  const called: Record<string, string> = { '/dashboard/invoicing': words.sell, '/dashboard/sales': words.sales, '/dashboard/inventory': words.stock };
  const toggleAccordion = (name: string) => {
    setOpenItems(prev => prev.includes(name) ? prev.filter(i => i !== name) : [...prev, name]);
  };

  const handleLogout = async () => {
    await supabase.auth.signOut({ scope: 'local' });
    window.location.href = '/login';
  };

  return (
    <nav className="sidebar-glass flex h-full w-64 flex-col overflow-hidden p-3">
      <div className="brand-lockup mb-3 shrink-0 gap-2.5 px-3">
        {organization.logo_url ? <img src={organization.logo_url} alt="شعار المشروع" className="h-9 w-9 rounded-xl object-cover" /> : <img src="/brand/cashly-icon.png" alt="" className="h-9 w-9" />}
        <span className="min-w-0 text-xl font-bold text-slate-100"><span className="block truncate">{organization.business_name || 'Cashly'}</span><em className="block text-xs">ERP</em></span>
        {onNavigate && <button type="button" aria-label="إغلاق القائمة" onClick={onNavigate} className="icon-button mobile-sidebar-close mr-auto"><X className="h-4 w-4" /></button>}
      </div>
      <div className="sidebar-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="sidebar-nav-list flex flex-col gap-0.5">
        {visibleMenuItems.map((item) => (
          <div key={item.name}>
            {item.children ? (
              <div>
                <button
                  onClick={() => toggleAccordion(item.name)}
                  className={cn("sidebar-link flex w-full items-center justify-between gap-3 px-3 py-1.5", item.children.some(child => isActivePath(child.path)) ? "is-active-group" : "")}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <item.icon className="nav-glyph h-[18px] w-[18px] shrink-0" strokeWidth={1.6} style={toneStyle(item.name)} /> <span className="truncate">{item.name}</span>
                  </div>
                  <ChevronDown className={cn("w-4 h-4 transition-transform", openItems.includes(item.name) ? "rotate-180" : "")} />
                </button>
                {openItems.includes(item.name) && (
                  <div className="pl-4 pr-8 py-1 space-y-1">
                    {item.children.map(child => (
                      <Link key={child.path} href={child.path} aria-current={pathname === child.path ? 'page' : undefined} prefetch={true} onClick={onNavigate} className={cn("sidebar-sub-link flex items-center justify-between gap-2 px-4 py-2 text-sm", pathname === child.path ? "is-active" : "")}>
                        <span>{called[child.path] || child.name}</span>
                        {child.path === '/dashboard/returns' && returnedCount > 0 && <span className="rounded-full border border-rose-500/35 bg-rose-500/20 px-2 py-0.5 text-xs font-semibold tabular-nums text-rose-300">{returnedCount}</span>}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <Link href={item.path!} prefetch={true} onClick={onNavigate} className={cn("sidebar-link flex items-center gap-3 px-3 py-1.5", isActivePath(item.path) ? "is-active" : "")}>
                <item.icon className="nav-glyph h-[18px] w-[18px] shrink-0" strokeWidth={1.6} style={toneStyle(item.name)} /> <span className="truncate">{called[item.path!] || item.name}</span>
              </Link>
            )}
          </div>
        ))}
      </div>
      {isSuperAdmin && <Link href="/dashboard/admin" prefetch={true} onClick={onNavigate} className={cn("sidebar-link mt-1 flex items-center gap-3 px-3 py-1.5", pathname === '/dashboard/admin' ? 'is-active font-medium' : '')}><Shield className="nav-glyph h-[18px] w-[18px] shrink-0" strokeWidth={1.6} style={toneStyle('إدارة الاشتراكات')} /><span>إدارة الاشتراكات</span></Link>}
      {can('view_audit_logs') && <Link href="/dashboard/audit-log" prefetch={true} onClick={onNavigate} className={cn("sidebar-link mt-1 flex items-center gap-3 px-3 py-1.5", pathname === '/dashboard/audit-log' ? 'is-active font-medium' : '')}><ActivityIcon className="nav-glyph h-[18px] w-[18px] shrink-0" strokeWidth={1.6} style={toneStyle('سجل الحركات')} /><span>سجل الحركات</span></Link>}
      {can('delete_records') && <Link href="/dashboard/trash" prefetch={true} onClick={onNavigate} className={cn("sidebar-link flex items-center justify-between gap-3 px-3 py-1.5", pathname === '/dashboard/trash' ? 'is-active font-medium' : '')}><span className="flex items-center gap-3"><Trash2 className="nav-glyph h-[18px] w-[18px] shrink-0" strokeWidth={1.6} style={toneStyle('سلة المحذوفات')} /><span>سلة المحذوفات</span></span>{trashCount > 0 && <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-xs font-bold text-orange-300">{trashCount}</span>}</Link>}
      </div>
      <div className="sidebar-footer mt-auto shrink-0 space-y-2 pt-3">
      {isSuperAdmin ? <div className="block rounded-xl border border-orange-500/40 bg-orange-500/15 px-3 py-2 shadow-sm" aria-label="مدير النظام، وصول كامل">
          <div className="flex items-center gap-2"><Shield className="h-3.5 w-3.5 shrink-0 text-orange-300" /><div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2"><p className="truncate text-xs font-semibold text-orange-200">مدير النظام</p><p className="shrink-0 text-xs text-orange-300">وصول كامل</p></div><div className="mt-1 h-1 overflow-hidden rounded-full bg-orange-500/30"><span className="block h-full w-full rounded-full bg-orange-500" /></div></div></div>
        </div> : organization.subscription_status === 'lifetime' ? <div className="block rounded-xl border border-orange-500/40 bg-orange-500/15 px-3 py-2 shadow-sm" aria-label="اشتراك دائمي، مدى الحياة"><div className="flex items-center gap-2"><Crown className="h-3.5 w-3.5 shrink-0 text-orange-300" /><p className="text-xs font-bold text-orange-200">اشتراك دائمي • مدى الحياة</p></div></div> : subscriptionDaysRemaining !== null && can('manage_settings') && <Link href="/dashboard/settings" prefetch={true} onClick={onNavigate} className={`block rounded-xl border px-3 py-2 shadow-sm transition-transform duration-200 hover:-translate-y-0.5 ${organization.subscription_status === 'active' ? 'border-emerald-500/40 bg-emerald-500/15' : trialDaysRemaining !== null && trialDaysRemaining <= 2 ? 'border-rose-500/40 bg-rose-500/15' : 'border-orange-500/40 bg-orange-500/15'}`} aria-label={`${organization.subscription_status === 'active' ? 'اشتراك فعّال' : 'الباقة التجريبية'}، متبقي ${subscriptionDaysRemaining} أيام`}>
          <div className="flex items-center gap-2"><Crown className="h-3.5 w-3.5 shrink-0 text-orange-500" /><div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2"><p className={`truncate text-xs font-semibold ${organization.subscription_status === 'active' ? 'text-emerald-200' : trialDaysRemaining !== null && trialDaysRemaining <= 2 ? 'text-rose-200' : 'text-orange-300'}`}>{organization.subscription_status === 'active' ? 'اشتراك فعّال' : 'الباقة التجريبية'}</p><p className={`shrink-0 text-xs ${organization.subscription_status === 'active' ? 'text-emerald-300' : trialDaysRemaining !== null && trialDaysRemaining <= 2 ? 'text-rose-300' : 'text-orange-300'}`}>متبقي {subscriptionDaysRemaining} {organization.subscription_status === 'active' ? 'يوم' : 'أيام'}</p></div><div className="mt-1 h-1 overflow-hidden rounded-full bg-orange-200/70"><span className="block h-full rounded-full bg-orange-500 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(0, (subscriptionDaysRemaining || 0) / (organization.subscription_status === 'active' ? 365 : 7) * 100))}%` }} /></div></div></div>
        </Link>}
        <button onClick={handleLogout} className="sidebar-link sidebar-logout flex w-full items-center gap-3 px-3 py-1.5 text-slate-400">
          <LogOut className="w-5 h-5" /> تسجيل الخروج
        </button>
      </div>
    </nav>
  );
}
