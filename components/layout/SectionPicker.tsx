'use client';

import { LayoutGrid } from 'lucide-react';
import { useDashboard } from '@/src/context/DashboardContext';
import { canAccessRoute } from '@/lib/permissions';

const sections = {
  dashboard: 'ملخص النشاط',
  invoicing: 'إنشاء فاتورة',
  account: 'حسابي والبيانات الشخصية',
  customers: 'إدارة العملاء',
  'customers/new': 'عميل جديد',
  sales: 'سجل فواتير المبيعات',
  returns: 'المرتجعات',
  inventory: 'إدارة المخزون والمخازن',
  'inventory/labels': 'ملصقات الباركود',
  purchases: 'سجل فواتير الشراء',
  'purchases/suppliers': 'الموردون',
  import: 'عندك بيانات قديمة؟',
  accounts: 'حركة الصندوق',
  'accounts?action=new-receipt': 'سند قبض جديد',
  'accounts?action=new-expense': 'سند صرف جديد',
  'finance/expenses': 'المصاريف',
  debts: 'الديون',
  closing: 'التقفيل اليومي',
  reports: 'التقارير',
  settings: 'إعدادات المشروع',
  users: 'الموظفون والصلاحيات',
  admin: 'إدارة الاشتراكات',
  'audit-log': 'سجل الحركات',
  trash: 'سلة المحذوفات',
};

export function SectionPicker({ onPick }: { onPick: (route: string) => void }) {
  const { profile, isSuperAdmin } = useDashboard();
  if (!profile) return null;
  return (
    <label className="icon-button relative" title="انتقل إلى قسم">
      <LayoutGrid size={18} aria-hidden="true" />
      <select
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        aria-label="انتقل إلى قسم"
        value=""
        onChange={(e) => onPick(e.target.value)}
      >
        <option disabled value="">
          انتقل إلى قسم
        </option>
        {Object.entries(sections)
          .filter(([route]) =>
            (route !== 'admin' || isSuperAdmin) &&
            canAccessRoute(profile, route === 'dashboard' ? '/dashboard' : '/dashboard/' + route.split('?')[0]),
          )
          .map(([route, label]) => (
            <option key={route} value={route}>
              {label}
            </option>
          ))}
      </select>
    </label>
  );
}
