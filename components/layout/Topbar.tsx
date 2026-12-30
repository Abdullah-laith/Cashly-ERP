'use client';

import { useRegistrations } from './useRegistrations';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { AlertTriangle, ArrowRight, Bell, FilePenLine, ChevronDown, CreditCard, Copy, LogOut, Menu, Settings, ShieldCheck, User, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { catalogPages } from '@/lib/catalog-pages';
import SoundToggle from '@/components/sound-toggle';
import { SectionPicker } from './SectionPicker';
import InstallButton from '@/components/pwa/InstallButton';
import { useDashboard } from '@/src/context/DashboardContext';
import { invoiceAccess, ROLE_LABELS } from '@/lib/permissions';
import { getWhatsAppUrl, INSTAGRAM_URL } from '@/lib/support';
import { InstagramIcon } from '@/components/ui/InstagramIcon';

type Notice = { id: string; text: string; href: string; kind: 'stock' | 'debt' | 'review' | 'signup' };

export default function Topbar({ onMenuClick, desktopActions }: { onMenuClick?: () => void; desktopActions?: React.ReactNode }) {
  useCurrencySubscription();
  const router = useRouter();
  const pathname = usePathname();
  const { organization, organizationId, profile, isOwner, role: dashboardRole, user, isSuperAdmin, can, subscriptionDaysRemaining } = useDashboard();
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [noticeData, setNotices] = useState<{ scope: string; items: Notice[] }>();
  const stock = can('manage_inventory');
  const finance = can('manage_finance') && can('view_sales') && can('manage_customers');
  const review = invoiceAccess(profile, user?.id).review;
  const limits = isOwner || (dashboardRole === 'manager' && can('approve_invoice_edits') && can('view_sales'));
  const scope = [user?.id, organizationId, stock, finance, review, limits].join(':');
  const [pending, setPending] = useState<{ scope: string; invoices: number; sales: number }>();
  const registrations = useRegistrations(isSuperAdmin ? user?.id : undefined);
  const notices = noticeData?.scope === scope ? [...noticeData.items] : [];
  const href = isOwner ? '/dashboard' : '/dashboard/shift';
  if (registrations.count) notices.unshift({ id: 'registrations', kind: 'signup', href: '/dashboard/admin',
    text: 'حسابات جديدة · ' + (registrations.count > 50 ? 'أكثر من 50' : registrations.count) });
  if (pending?.scope === scope) {
    if (review && pending.invoices) notices.unshift({ id: 'invoice-reviews', kind: 'review', href, text: 'طلبات تعديل الفواتير بانتظارك · ' + pending.invoices });
    if (limits && pending.sales) notices.unshift({ id: 'sale-reviews', kind: 'review', href, text: 'طلبات تجاوز حد الخصم أو الدين · ' + pending.sales });
  }

  useEffect(() => {
    if ((!review && !limits) || !organizationId) return;
    let latest = 0;
    const reload = async () => {
      if (document.hidden || !navigator.onLine) return;
      const seq = ++latest;
      const query = (table: string) => supabase.from(table).select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('state', 'pending');
      const [a, b] = await Promise.all([
        review ? query('invoice_corrections') : null,
        limits ? query('sale_exceptions').gt('created_at', new Date(Date.now() - 1800000).toISOString()) : null
      ]);
      if (latest !== seq) return;
      setPending(old => ({
        scope,
        invoices: a?.count ?? (old?.scope === scope ? old.invoices : 0),
        sales: b?.count ?? (old?.scope === scope ? old.sales : 0),
      }));
      window.dispatchEvent(new CustomEvent('cashly-review-counts', {detail: { invoices: a?.count, sales: b?.count }}));
    };
    void reload();
    const timer = window.setInterval(reload, 60000);
    const events = ['focus', 'online', 'invoice-correction-saved', 'check-invoice-reviews'];
    document.addEventListener('visibilitychange', reload);
    events.forEach(event => window.addEventListener(event, reload));
    return () => {
      latest++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', reload);
      events.forEach(event => window.removeEventListener(event, reload));
    };
  }, [scope, organizationId, review, limits]);
  const name = user?.user_metadata?.full_name || user?.email?.split('@')[0] || '';
  // Pages opened inside the app, so «رجوع» never leaves it.
  const moves = useRef(-1);
  useEffect(() => { moves.current += 1; }, [pathname]);
  const noticeBox = useRef<HTMLDivElement>(null);
  const accountBox = useRef<HTMLDivElement>(null);

  const loadNotices = useCallback(async () => {
    const list: Notice[] = [];
    const [{ data: prods }, { data: debts }] = await Promise.all([
      stock ? catalogPages((a, b) => supabase.from('products').select('id,name,quantity,min_stock').eq('no_stock', false).is('deleted_at', null).order('id').range(a, b)) : { data: [] },
      finance ? catalogPages((a, b) => supabase.from('invoices').select('remaining_debt').is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0).order('id').range(a, b)) : { data: [] },
    ]);
    for (const p of prods || []) if (Number(p.quantity) <= Number(p.min_stock ?? 5)) list.push({ id: 'p' + p.id, kind: 'stock', href: '/dashboard/inventory', text: `مخزون منخفض: ${p.name} (${p.quantity} متبقي)` });
    if (debts?.length) { const total = debts.reduce((a, d) => a + Number(d.remaining_debt), 0); list.push({ id: 'debts', kind: 'debt', href: '/dashboard/debts', text: `${debts.length} فاتورة غير مسددة بإجمالي ${total.toLocaleString('en-US')} ${currencySymbol()}` }); }
    setNotices({ scope, items: list });
  }, [scope, stock, finance]);

  useEffect(() => {
    void loadNotices();
  }, [loadNotices]);
  useEffect(() => {
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!noticeBox.current?.contains(target)) setNoticeOpen(false);
      if (!accountBox.current?.contains(target)) setAccountOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setNoticeOpen(false); setAccountOpen(false); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, []);

  const displayName = name || 'المستخدم';
  const roleLabel = isSuperAdmin ? 'مدير النظام' : ROLE_LABELS[dashboardRole || ''] || dashboardRole || 'موظف';
  const subscriptionLabel = isSuperAdmin || organization.subscription_status === 'lifetime'
    ? 'وصول دائم'
    : organization.subscription_status === 'active'
      ? `فعّال${subscriptionDaysRemaining === null ? '' : ` • متبقي ${subscriptionDaysRemaining} يوم`}`
      : `تجريبي${subscriptionDaysRemaining === null ? '' : ` • متبقي ${subscriptionDaysRemaining} يوم`}`;

  const logout = async () => { await supabase.auth.signOut({ scope: 'local' }); window.location.href = '/login'; };
  const copyEmail = async () => { if (user?.email) await navigator.clipboard.writeText(user.email).catch(() => {}); };
  return (
    <header className="topbar sticky top-0 z-40 flex items-center px-6">
      <div className="flex w-full items-center justify-between gap-4">
        <div className="relative order-2" ref={accountBox}>
          <button type="button" aria-expanded={accountOpen} aria-haspopup="menu" aria-label={`حسابي: ${displayName}`} onClick={() => setAccountOpen((value) => !value)} className={`flex cursor-pointer items-center gap-2.5 rounded-xl border bg-[#141417] px-2.5 py-1.5 text-right shadow-xs transition-all hover:border-orange-300 hover:bg-orange-500/15 ${accountOpen ? 'border-orange-400 ring-2 ring-orange-100' : 'border-white/[0.07]'}`}>
            <div className="avatar-glass flex h-10 w-10 items-center justify-center rounded-full bg-orange-500/15 text-orange-300"><User className="h-5 w-5" /></div>
            <span className="hidden min-w-0 sm:block"><span className="block max-w-44 truncate text-sm font-bold text-slate-100">{displayName}</span><span className="block text-xs text-slate-400">{roleLabel}</span></span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${accountOpen ? 'rotate-180' : ''}`} />
          </button>
          {accountOpen && <div role="menu" className="glass-popover absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-2xl bg-[#141417] text-slate-100">
            <div className="border-b border-white/[0.07] bg-[#18181B] p-4">
              <div className="flex items-start gap-3"><div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-orange-500/15 text-orange-300"><UserRound className="h-5 w-5" /></div><div className="min-w-0"><p className="truncate font-black">{displayName}</p><p className="flex items-center gap-1 truncate text-xs text-slate-400">{user?.email || '—'}{user?.email && <button type="button" title="نسخ البريد" aria-label="نسخ البريد" onClick={() => void copyEmail()} className="text-orange-300"><Copy className="h-3 w-3" /></button>}</p><div className="mt-2 flex flex-wrap gap-1.5"><span className="rounded-full border border-orange-500/30 bg-orange-500/15 px-2 py-1 text-[11px] font-bold text-orange-300">{roleLabel}</span><span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-1 text-[11px] font-bold text-emerald-300">{subscriptionLabel}</span></div></div></div>
            </div>
            <div className="space-y-1 p-2 text-sm">
              <Link role="menuitem" href="/dashboard/account" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-orange-500/15"><UserRound className="h-4 w-4 text-orange-300" />حسابي والبيانات الشخصية</Link>
              <Link role="menuitem" href="/dashboard/account?tab=security" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-orange-500/15"><ShieldCheck className="h-4 w-4 text-orange-300" />تغيير كلمة المرور والأمان</Link>
              {can('manage_settings') && <Link role="menuitem" href="/dashboard/settings" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-orange-500/15"><Settings className="h-4 w-4 text-orange-300" />إعدادات المتجر</Link>}
              <a role="menuitem" href={getWhatsAppUrl('مرحباً، أحتاج مساعدة في حسابي بنظام Cashly.')} target="_blank" rel="noopener noreferrer" onClick={() => setAccountOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold hover:bg-emerald-500/15">
                <span className="text-emerald-300">◉</span>تواصل مع الدعم (واتساب)
              </a>
              <a role="menuitem" href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer"
                onClick={() => setAccountOpen(false)}
                className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm text-slate-400 hover:bg-white/5 hover:text-slate-100">
                <InstagramIcon className="h-4 w-4" />تابعنا على إنستغرام
              </a>
              <div className="my-1 border-t border-white/[0.07]" />
              <button role="menuitem" type="button" onClick={() => void logout()} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-rose-400 hover:bg-rose-500/15 hover:text-rose-300"><LogOut className="h-4 w-4" />تسجيل الخروج</button>
            </div>
          </div>}
        </div>
        <div className="order-1 flex items-center gap-3">
          {pathname !== href && <button type="button" onClick={() => { if (moves.current > 0) { moves.current -= 2; router.back(); } else router.push(href); }} className="print:hidden inline-flex items-center gap-2 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-1.5 text-sm font-semibold text-slate-200 transition hover:border-orange-500/50 hover:text-white" aria-label="رجوع" title="رجوع"><ArrowRight className="h-4 w-4" />رجوع</button>}
          {onMenuClick && <button type="button" aria-label="فتح القائمة" title="القائمة" onClick={onMenuClick} className="icon-button mobile-menu-button"><Menu className="h-5 w-5" /></button>}
          {desktopActions ?? (
            <>
              <div className="hidden md:flex">
                <SectionPicker onPick={route => router.push(route === 'dashboard' ? '/dashboard' : '/dashboard/' + route)} />
              </div>
              <InstallButton />
            </>
          )}
          <SoundToggle />

          <div className="relative" ref={noticeBox}>
            <button type="button" aria-label="الإشعارات" title="الإشعارات" aria-haspopup="true" aria-expanded={noticeOpen} onClick={() => { if (!noticeOpen) { void loadNotices(); window.dispatchEvent(new Event('check-invoice-reviews')); } setNoticeOpen((value) => !value); }} className="icon-button relative"><Bell className="h-5 w-5" />{notices.length > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-rose-500 px-1 text-center text-[10px] leading-4 text-white">{notices.length}</span>}</button>
            {noticeOpen && <div className="glass-popover fixed inset-x-3 top-16 z-50 max-h-96 overflow-y-auto rounded-2xl sm:absolute sm:inset-x-auto sm:left-0 sm:top-full sm:mt-2 sm:w-80"><div className="border-b border-white/[0.07] px-4 py-3 text-sm font-bold">الإشعارات</div>{notices.length === 0 && <div className="px-4 py-6 text-center text-sm text-slate-400">لا توجد إشعارات</div>}{notices.map((n) => <Link key={n.id} href={n.href} onClick={(event) => {
                setNoticeOpen(false);
                if (n.kind === 'signup') registrations.markSeen();
                if (n.kind === 'review' && pathname === n.href) {
                  event.preventDefault();
                  const queue = document.getElementById(n.id);
                  queue?.focus({ preventScroll: true });
                  queue?.scrollIntoView({ block: 'start' });
                }
              }} className="flex w-full items-start gap-3 border-b border-white/[0.07] px-4 py-3 text-right text-sm text-slate-100 last:border-0 hover:bg-orange-500/15">{n.kind === 'signup' ? <UserRound className="h-5 w-5 text-orange-400" /> : n.kind === 'review' ? <FilePenLine className="mt-0.5 h-4 w-4 shrink-0 text-orange-400" /> : n.kind === 'stock' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" /> : <CreditCard className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />}<span>{n.text}</span></Link>)}</div>}
          </div>
        </div>
      </div>
    </header>
  );
}
