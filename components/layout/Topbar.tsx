'use client';

import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { AlertTriangle, Bell, ChevronDown, CreditCard, Copy, LogOut, Menu, Moon, Settings, ShieldCheck, Sun, User, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import SoundToggle from '@/components/sound-toggle';
import { useDashboard } from '@/src/context/DashboardContext';
import { ROLE_LABELS } from '@/lib/permissions';
import { getWhatsAppUrl } from '@/lib/support';

type Notice = { id: string; text: string; href: string; kind: 'stock' | 'debt' };

export default function Topbar({ onMenuClick }: { onMenuClick?: () => void }) {
  useCurrencySubscription();
  const { organization, role: dashboardRole, user, isSuperAdmin, can, subscriptionDaysRemaining } = useDashboard();
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [name, setName] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const noticeBox = useRef<HTMLDivElement>(null);
  const accountBox = useRef<HTMLDivElement>(null);

  const loadNotices = async () => {
    const list: Notice[] = [];
    const { data: prods } = await supabase.from('products').select('id,name,quantity,min_quantity');
    for (const p of prods || []) if (Number(p.quantity) <= Number(p.min_quantity ?? 5)) list.push({ id: 'p' + p.id, kind: 'stock', href: '/dashboard/inventory', text: `مخزون منخفض: ${p.name} (${p.quantity} متبقي)` });
    const { data: debts } = await supabase.from('invoices').select('remaining_debt').is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0);
    if (debts?.length) { const total = debts.reduce((a, d) => a + Number(d.remaining_debt), 0); list.push({ id: 'debts', kind: 'debt', href: '/dashboard/debts', text: `${debts.length} فاتورة غير مسددة بإجمالي ${total.toLocaleString('en-US')} ${currencySymbol()}` }); }
    setNotices(list);
  };

  useEffect(() => {
    const current = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    setTheme(current);
    void loadNotices();
    setName(user?.user_metadata?.full_name || user?.email?.split('@')[0] || '');
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!noticeBox.current?.contains(target)) setNoticeOpen(false);
      if (!accountBox.current?.contains(target)) setAccountOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setNoticeOpen(false); setAccountOpen(false); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, [user]);

  const displayName = name || 'المستخدم';
  const roleLabel = isSuperAdmin ? 'مدير النظام' : ROLE_LABELS[dashboardRole || ''] || dashboardRole || 'موظف';
  const subscriptionLabel = isSuperAdmin || organization.subscription_status === 'lifetime'
    ? 'وصول دائم'
    : organization.subscription_status === 'active'
      ? `فعّال${subscriptionDaysRemaining === null ? '' : ` • متبقي ${subscriptionDaysRemaining} يوم`}`
      : `تجريبي${subscriptionDaysRemaining === null ? '' : ` • متبقي ${subscriptionDaysRemaining} يوم`}`;

  const logout = async () => { await supabase.auth.signOut(); window.location.href = '/login'; };
  const copyEmail = async () => { if (user?.email) await navigator.clipboard.writeText(user.email); };
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    document.documentElement.classList.toggle('light', next !== 'dark');
    try { localStorage.setItem('cashly-theme', next); } catch {}
  };

  return (
    <header className="topbar sticky top-0 z-40 flex items-center px-6">
      <div className="flex w-full items-center justify-between gap-4">
        <div className="relative order-2" ref={accountBox}>
          <button type="button" aria-expanded={accountOpen} aria-haspopup="menu" onClick={() => setAccountOpen((value) => !value)} className={`flex cursor-pointer items-center gap-2.5 rounded-xl border bg-white px-2.5 py-1.5 text-right shadow-xs transition-all hover:border-orange-300 hover:bg-orange-50/40 ${accountOpen ? 'border-orange-400 ring-2 ring-orange-100' : 'border-slate-200'}`}>
            <div className="avatar-glass flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-orange-100 to-amber-50 text-orange-700"><User className="h-5 w-5" /></div>
            <span className="hidden min-w-0 sm:block"><span className="block max-w-44 truncate text-sm font-bold text-slate-900">{displayName}</span><span className="block text-xs text-slate-500">{roleLabel}</span></span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${accountOpen ? 'rotate-180' : ''}`} />
          </button>
          {accountOpen && <div role="menu" className="glass-popover absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl bg-white text-slate-900">
            <div className="border-b border-slate-100 bg-gradient-to-l from-orange-50 to-white p-4">
              <div className="flex items-start gap-3"><div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-orange-100 text-orange-700"><UserRound className="h-5 w-5" /></div><div className="min-w-0"><p className="truncate font-black">{displayName}</p><p className="flex items-center gap-1 truncate text-xs text-slate-500">{user?.email || '—'}{user?.email && <button type="button" title="نسخ البريد" onClick={() => void copyEmail()} className="text-orange-600"><Copy className="h-3 w-3" /></button>}</p><div className="mt-2 flex flex-wrap gap-1.5"><span className="rounded-full bg-orange-100 px-2 py-1 text-[11px] font-bold text-orange-800">{roleLabel}</span><span className="rounded-full bg-emerald-100 px-2 py-1 text-[11px] font-bold text-emerald-800">{subscriptionLabel}</span></div></div></div>
            </div>
            <div className="space-y-1 p-2 text-sm">
              <Link role="menuitem" href="/dashboard/account" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-orange-50"><UserRound className="h-4 w-4 text-orange-600" />حسابي والبيانات الشخصية</Link>
              <Link role="menuitem" href="/dashboard/account?tab=security" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-orange-50"><ShieldCheck className="h-4 w-4 text-orange-600" />تغيير كلمة المرور والأمان</Link>
              {can('manage_settings') && <Link role="menuitem" href="/dashboard/settings" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-orange-50"><Settings className="h-4 w-4 text-orange-600" />إعدادات المتجر</Link>}
              <a role="menuitem" href={getWhatsAppUrl('مرحباً، أحتاج مساعدة في حسابي بنظام Cashly.')} target="_blank" rel="noopener noreferrer" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-green-50"><span className="text-green-600">◉</span>تواصل مع الدعم (واتساب)</a>
              <div className="my-1 border-t border-slate-100" />
              <button role="menuitem" type="button" onClick={() => void logout()} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-red-600 hover:bg-red-50"><LogOut className="h-4 w-4" />تسجيل الخروج</button>
            </div>
          </div>}
        </div>
        <div className="order-1 flex items-center gap-3">
          {onMenuClick && <button type="button" aria-label="فتح القائمة" title="القائمة" onClick={onMenuClick} className="icon-button mobile-menu-button"><Menu className="h-5 w-5" /></button>}
          <button type="button" aria-label={theme === 'dark' ? 'التبديل إلى الوضع النهاري' : 'التبديل إلى الوضع الليلي'} title={theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'} onClick={toggleTheme} className="icon-button text-orange-500 hover:text-orange-400">{theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}</button>
          <SoundToggle />
          <div className="relative" ref={noticeBox}>
            <button type="button" aria-label="الإشعارات" aria-expanded={noticeOpen} onClick={() => { if (!noticeOpen) void loadNotices(); setNoticeOpen((value) => !value); }} className="icon-button relative"><Bell className="h-5 w-5" />{notices.length > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-red-500 px-1 text-center text-[10px] leading-4 text-white">{notices.length}</span>}</button>
            {noticeOpen && <div className="glass-popover absolute left-0 z-50 mt-2 max-h-96 w-80 overflow-y-auto rounded-2xl"><div className="border-b border-slate-200/80 px-4 py-3 text-sm font-bold">الإشعارات</div>{notices.length === 0 && <div className="px-4 py-6 text-center text-sm text-slate-500">لا توجد إشعارات</div>}{notices.map((n) => <Link key={n.id} href={n.href} onClick={() => setNoticeOpen(false)} className="flex w-full items-start gap-3 border-b border-slate-100 px-4 py-3 text-right text-sm text-slate-800 last:border-0 hover:bg-orange-50">{n.kind === 'stock' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" /> : <CreditCard className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />}<span>{n.text}</span></Link>)}</div>}
          </div>
        </div>
      </div>
    </header>
  );
}
