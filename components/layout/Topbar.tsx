'use client';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { Bell, Menu, User, AlertTriangle, CreditCard } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import SoundToggle from '@/components/sound-toggle';
import { useDashboard } from '@/src/context/DashboardContext';

type Notice = { id: string; text: string; href: string; kind: 'stock' | 'debt' };

export default function Topbar({ onMenuClick }: { onMenuClick?: () => void }) {
  useCurrencySubscription();
  const { organization, role: dashboardRole, user } = useDashboard();
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const box = useRef<HTMLDivElement>(null);

  const loadNotices = async () => {
    const list: Notice[] = [];
    const { data: prods } = await supabase.from('products').select('id,name,quantity,min_quantity');
    for (const p of prods || []) {
      if (Number(p.quantity) <= Number(p.min_quantity ?? 5)) {
        list.push({ id: 'p' + p.id, kind: 'stock', href: '/dashboard/inventory', text: `مخزون منخفض: ${p.name} (${p.quantity} متبقي)` });
      }
    }
    const { data: debts } = await supabase.from('invoices').select('remaining_debt').is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0);
    if (debts && debts.length) {
      const total = debts.reduce((a, d) => a + Number(d.remaining_debt), 0);
      list.push({ id: 'debts', kind: 'debt', href: '/dashboard/debts', text: `${debts.length} فاتورة غير مسددة بإجمالي ${total.toLocaleString('en-US')} ${currencySymbol()}` });
    }
    setNotices(list);
  };

  useEffect(() => {
    loadNotices();
    if (user) setName(user.user_metadata?.full_name || user.email?.split('@')[0] || '');
    const labels: Record<string, string> = { admin: 'مدير النظام', manager: 'مدير', cashier: 'كاشير' };
    setRole(dashboardRole ? labels[dashboardRole] || dashboardRole : '');
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [dashboardRole, user]);

  return (
    <header className="topbar sticky top-0 z-40 flex items-center px-6">
      <div className="flex w-full items-center justify-end gap-4">
                {onMenuClick && <button type="button" aria-label="فتح القائمة" title="القائمة" onClick={onMenuClick} className="icon-button mobile-menu-button"><Menu className="w-5 h-5" /></button>}
        <SoundToggle />
        <div className="relative" ref={box}>
          <button
            aria-label="الإشعارات"
            onClick={() => {
              if (!open) loadNotices();
              setOpen(!open);
            }}
            className="icon-button relative"
          >
            <Bell className="w-5 h-5" />
            {notices.length > 0 && (
              <span className="absolute top-1 right-1 min-w-4 h-4 px-1 text-[10px] leading-4 text-center bg-red-500 text-white rounded-full">{notices.length}</span>
            )}
          </button>
          {open && (
            <div className="glass-popover absolute left-0 mt-2 w-80 max-h-96 overflow-y-auto rounded-2xl z-50">
              <div className="px-4 py-3 border-b border-slate-200/80 font-bold text-sm">الإشعارات</div>
              {notices.length === 0 && <div className="px-4 py-6 text-sm text-slate-500 text-center">لا توجد إشعارات</div>}
              {notices.map((n) => (
                <Link
                  key={n.id}
                  href={n.href}
                  prefetch={true}
                  onClick={() => setOpen(false)}
                  className="w-full flex items-start gap-3 px-4 py-3 text-right text-sm text-slate-800 hover:bg-orange-50 border-b border-slate-100 last:border-0"
                >
                  {n.kind === 'stock' ? <AlertTriangle className="w-4 h-4 mt-0.5 text-amber-500 shrink-0" /> : <CreditCard className="w-4 h-4 mt-0.5 text-rose-500 shrink-0" />}
                  <span>{n.text}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 pl-2 border-l border-slate-200">
          <div className="text-right">
            <div className="text-sm font-medium text-slate-900">{organization.business_name || name || '...'}</div>
            <div className="text-xs text-slate-500">{role}</div>
          </div>
          <div className="avatar-glass flex h-9 w-9 items-center justify-center rounded-full">
            <User className="w-5 h-5" />
          </div>
        </div>
      </div>
    </header>
  );
}
