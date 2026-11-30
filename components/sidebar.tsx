import { cn } from "@/lib/utils";
import {
  LayoutDashboard, ShoppingCart, Users, Boxes, Receipt, Activity as ActivityIcon,
  Wallet, UserShield, BarChart3, Settings,
  LogOut, ChevronDown, X, Crown, RotateCcw, Trash2, Shield
} from 'lucide-react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { useState } from 'react';
import { useOrganization } from '@/components/organization-provider';
import { Icon3D } from '@/components/ui/Icon3D';
import { useUserRole, type Permission } from '@/lib/permissions';

const menuItems = [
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
      { name: 'المصروفات', path: '/dashboard/accounts' },
      { name: 'الديون والتحصيل', path: '/dashboard/debts' },
      { name: 'إغلاق الصندوق', path: '/dashboard/closing' },
      { name: 'سند جديد', path: '/dashboard/finance/vouchers/new' }
    ]
  },
  { name: 'المستخدمون', icon: UserShield, path: '/dashboard/users' },
  {
    name: 'التقارير', icon: BarChart3, children: [
      { name: 'المركز الرئيسي', path: '/dashboard/reports' },
      { name: 'الأرباح والخسائر', path: '/dashboard/reports/accounting/profit' },
      { name: 'أعمار الديون', path: '/dashboard/reports/customers/aging' },
      { name: 'جرد المخزون', path: '/dashboard/reports/inventory/valuation' }
    ]
  },
  {
    name: 'الإعدادات', icon: Settings, children: [
      { name: 'إعدادات النظام', path: '/dashboard/settings' },
      { name: 'العملات', path: '/dashboard/settings/currencies' }
    ]
  },
];

export default function Sidebar({ settings, onNavigate }: { settings?: any; onNavigate?: () => void } = {}) {
  const pathname = usePathname();
  const { organization, trialDaysRemaining, subscriptionDaysRemaining, isSuperAdmin, returnedCount, trashCount } = useOrganization();
  const [openItems, setOpenItems] = useState<string[]>([]);
  const { role, can } = useUserRole();
  const menuPermission = (path: string): Permission | null => {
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
  const visibleMenuItems = menuItems.map(item => item.children ? { ...item, children: item.children.filter(child => { const permission = menuPermission(child.path); return !permission || can(permission); }) } : item).filter(item => !item.children || item.children.length > 0).filter(item => { const permission = item.path ? menuPermission(item.path) : null; return !permission || can(permission); });

  const toggleAccordion = (name: string) => {
    setOpenItems(prev => prev.includes(name) ? prev.filter(i => i !== name) : [...prev, name]);
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    window.location.href = '/login';
  };

  return (
    <nav className="sidebar-glass flex h-screen w-64 flex-col overflow-y-auto p-4">
      <div className="brand-lockup mb-5 gap-2.5 px-4">
        {organization.logo_url ? <img src={organization.logo_url} alt="شعار المشروع" className="h-9 w-9 rounded-xl object-cover" /> : <span className="brand-mark flex h-9 w-9 items-center justify-center rounded-xl border border-orange-200 bg-orange-50 font-bold text-orange-700 shadow-sm">C</span>}
        <span className="min-w-0 text-xl font-bold text-slate-900"><span className="block truncate">{organization.business_name || 'Cashly'}</span><em className="block text-xs">ERP</em></span>
        {onNavigate && <button type="button" aria-label="إغلاق القائمة" onClick={onNavigate} className="icon-button mobile-sidebar-close mr-auto"><X className="h-4 w-4" /></button>}
      </div>
      <div className="sidebar-nav-list flex flex-col gap-1.5">
        {visibleMenuItems.map((item) => (
          <div key={item.name}>
            {item.children ? (
              <div>
                <button
                  onClick={() => toggleAccordion(item.name)}
                  className={cn("sidebar-link flex w-full items-center justify-between gap-3 px-3.5 py-3")}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Icon3D icon={item.icon} tone="orange" size="sm" /> <span className="truncate">{item.name}</span>
                  </div>
                  <ChevronDown className={cn("w-4 h-4 transition-transform", openItems.includes(item.name) ? "rotate-180" : "")} />
                </button>
                {openItems.includes(item.name) && (
                  <div className="pl-4 pr-8 py-1 space-y-1">
                    {item.children.map(child => (
                      <Link key={child.path} href={child.path} prefetch={true} onClick={onNavigate} className={cn("sidebar-sub-link flex items-center justify-between gap-2 px-4 py-2 text-sm", pathname === child.path ? "is-active font-medium" : "")}>
                        <span>{child.name}</span>
                        {child.path === '/dashboard/returns' && returnedCount > 0 && <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-rose-700">{returnedCount}</span>}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <Link href={item.path!} prefetch={true} onClick={onNavigate} className={cn("sidebar-link flex items-center gap-3 px-3.5 py-3", pathname === item.path ? "is-active font-medium" : "")}>
                <Icon3D icon={item.icon} tone="orange" size="sm" /> <span className="truncate">{item.name}</span>
              </Link>
            )}
          </div>
        ))}
      </div>
      {isSuperAdmin && <Link href="/dashboard/admin" prefetch={true} onClick={onNavigate} className={cn("sidebar-link mt-3 flex items-center gap-3 px-3.5 py-3", pathname === '/dashboard/admin' ? 'is-active font-medium' : '')}><Icon3D icon={Shield} tone="orange" size="sm" /><span>إدارة الاشتراكات</span></Link>}
      {can('view_audit_logs') && <>
        <Link href="/dashboard/audit-log" prefetch={true} onClick={onNavigate} className={cn("sidebar-link mt-3 flex items-center gap-3 px-3.5 py-3", pathname === '/dashboard/audit-log' ? 'is-active font-medium' : '')}><Icon3D icon={ActivityIcon} tone="orange" size="sm" /><span>سجل الحركات</span></Link>
        <Link href="/dashboard/trash" prefetch={true} onClick={onNavigate} className={cn("sidebar-link flex items-center justify-between gap-3 px-3.5 py-3", pathname === '/dashboard/trash' ? 'is-active font-medium' : '')}><span className="flex items-center gap-3"><Icon3D icon={Trash2} tone="orange" size="sm" /><span>سلة المحذوفات</span></span>{trashCount > 0 && <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-700">{trashCount}</span>}</Link>
      </>}
      <div className="mt-auto space-y-3 pt-5">
      {isSuperAdmin ? <div className="block rounded-xl border border-violet-200/80 bg-violet-50/90 px-3 py-2 shadow-sm" aria-label="مدير النظام، وصول كامل">
          <div className="flex items-center gap-2"><Shield className="h-3.5 w-3.5 shrink-0 text-violet-600" /><div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2"><p className="truncate text-xs font-semibold text-violet-900">مدير النظام</p><p className="shrink-0 text-xs text-violet-600">وصول كامل</p></div><div className="mt-1 h-1 overflow-hidden rounded-full bg-violet-200/70"><span className="block h-full w-full rounded-full bg-violet-500" /></div></div></div>
        </div> : organization.subscription_status === 'lifetime' ? <div className="block rounded-xl border border-violet-200/80 bg-violet-50/90 px-3 py-2 shadow-sm" aria-label="اشتراك دائمي، مدى الحياة"><div className="flex items-center gap-2"><Crown className="h-3.5 w-3.5 shrink-0 text-violet-600" /><p className="text-xs font-bold text-violet-900">اشتراك دائمي • مدى الحياة</p></div></div> : subscriptionDaysRemaining !== null && <Link href="/dashboard/settings" prefetch={true} className={`block rounded-xl border px-3 py-2 shadow-sm transition-transform duration-200 hover:-translate-y-0.5 ${organization.subscription_status === 'active' ? 'border-emerald-200/80 bg-emerald-50/90' : trialDaysRemaining !== null && trialDaysRemaining <= 2 ? 'border-rose-200/80 bg-rose-50/90' : 'border-orange-200/80 bg-orange-50/90'}`} aria-label={`${organization.subscription_status === 'active' ? 'اشتراك فعّال' : 'الباقة التجريبية'}، متبقي ${subscriptionDaysRemaining} أيام`}>
          <div className="flex items-center gap-2"><Crown className="h-3.5 w-3.5 shrink-0 text-orange-500" /><div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2"><p className={`truncate text-xs font-semibold ${organization.subscription_status === 'active' ? 'text-emerald-900' : trialDaysRemaining !== null && trialDaysRemaining <= 2 ? 'text-rose-900' : 'text-orange-900'}`}>{organization.subscription_status === 'active' ? 'اشتراك فعّال' : 'الباقة التجريبية'}</p><p className={`shrink-0 text-xs ${organization.subscription_status === 'active' ? 'text-emerald-600' : trialDaysRemaining !== null && trialDaysRemaining <= 2 ? 'text-rose-600' : 'text-orange-600'}`}>متبقي {subscriptionDaysRemaining} {organization.subscription_status === 'active' ? 'يوم' : 'أيام'}</p></div><div className="mt-1 h-1 overflow-hidden rounded-full bg-orange-200/70"><span className="block h-full rounded-full bg-orange-500 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(0, (subscriptionDaysRemaining || 0) / (organization.subscription_status === 'active' ? 365 : 7) * 100))}%` }} /></div></div></div>
        </Link>}
        <button onClick={handleLogout} className="sidebar-link sidebar-logout flex w-full items-center gap-3 px-3.5 py-3 text-slate-500">
          <LogOut className="w-5 h-5" /> تسجيل الخروج
        </button>
      </div>
    </nav>
  );
}
