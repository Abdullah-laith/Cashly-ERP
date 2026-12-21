'use client';
import { useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { PaperPicker } from '@/components/PosTools';
import { formatMoney } from '@/lib/currency';
type Choice = { id: string; name: string; is_default: boolean };
const action =
  'rounded-xl border border-white/15 px-3 py-2 text-sm font-bold hover:border-orange-400 disabled:opacity-50';
export function Setup({ store, base }: { store: string; base: string }) {
  const [state, set] = useState<{
    warehouses: Choice[];
    drawers: Choice[];
    warehouse: string;
    drawer: string;
  }>();
  const [busy, wait] = useState(false),
    [message, say] = useState('');
  async function open() {
    wait(true);
    say('');
    try {
      const [w, t] = await Promise.all([
        supabase
          .from('warehouses')
          .select('id,name,is_default')
          .eq('organization_id', store)
          .is('deleted_at', null)
          .order('name'),
        supabase
          .from('treasuries')
          .select('id,name,is_default')
          .eq('organization_id', store)
          .eq('currency', base)
          .order('name'),
      ]);
      if (w.error || t.error) throw Error();
      const first = (a: Choice[]) => a.find((x) => x.is_default)?.id || a[0]?.id || '';
      set({ warehouses: w.data, drawers: t.data, warehouse: first(w.data), drawer: first(t.data) });
    } catch {
      say('تعذّر تحميل إعدادات المتجر');
    } finally {
      wait(false);
    }
  }
  async function save() {
    if (!state) return;
    wait(true);
    try {
      const { error } = await supabase.rpc('setup_register', {
        p_store: store,
        p_warehouse: state.warehouse || null,
        p_drawer: state.drawer || null,
        p_currency: base,
      });
      if (error) throw Error();
      set(undefined);
      say('تم الحفظ. تسري الإعدادات عند فتح نقطة البيع مجدداً، مع أولوية إعدادات الجهاز والوردية المفتوحة.');
    } catch {
      say('تعذّر الحفظ. تأكد من الاتصال ومن عملة الصندوق.');
    } finally {
      wait(false);
    }
  }
  return (
    <div className="text-sm">
      <button
        className={action}
        disabled={busy}
        onClick={() => (state ? set(undefined) : open())}
        aria-expanded={!!state}
      >
        إعداد المتجر السريع
      </button>
      {state && (
        <fieldset
          disabled={busy}
          className="mt-3 flex flex-wrap items-center gap-4 rounded-xl border border-white/10 p-4"
        >
          <div>
            ١ · عملة المتجر {base}{' '}
            <Link className="text-orange-300" href="/dashboard/settings">
              مراجعة العملة
            </Link>
          </div>
          {(['warehouse', 'drawer'] as const).map((k) => (
            <label key={k}>
              {k === 'warehouse' ? '٢ · المخزن ' : '٣ · الصندوق '}
              <select value={state[k]} onChange={(e) => set({ ...state, [k]: e.target.value })}>
                {state[k === 'warehouse' ? 'warehouses' : 'drawers'].map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
                {!state[k] && (
                  <option value="">
                    {k === 'warehouse' ? 'إنشاء المخزن الرئيسي' : 'إنشاء صندوق برصيد صفر'}
                  </option>
                )}
              </select>
            </label>
          ))}
          <div>
            ٤ · طباعة هذا الجهاز (تُحفظ فوراً)
            <PaperPicker />
          </div>
          <button className={action} onClick={save}>
            حفظ المخزن والصندوق الافتراضيين
          </button>
        </fieldset>
      )}
      <span role="status">{message}</span>
    </div>
  );
}

export function EndDay({
  store,
  date,
  sales,
  expenses,
  profit,
}: {
  store: string;
  date: string;
  sales: number;
  expenses: number;
  profit: number;
}) {
  const [message, say] = useState(''),
    [busy, wait] = useState(false);
  async function report() {
    wait(true);
    const start = new Date(date + 'T00:00:00+03:00'),
      end = new Date(+start + 86400000);
    try {
      const [closings, shifts] = await Promise.all([
        supabase
          .from('cash_closings')
          .select('difference')
          .eq('organization_id', store)
          .gte('created_at', start.toISOString())
          .lt('created_at', end.toISOString())
          .limit(1000),
        supabase
          .from('drawer_shifts')
          .select('counted,expected')
          .eq('organization_id', store)
          .gte('closed_at', start.toISOString())
          .lt('closed_at', end.toISOString())
          .limit(1000),
      ]);
      if (closings.error || shifts.error || closings.data.length >= 1000 || shifts.data.length >= 1000)
        throw Error();
      const summary = (values: number[]) =>
        values.length
          ? 'عجز ' +
            formatMoney(values.reduce((n, v) => n + Math.max(0, -v), 0)) +
            ' · زيادة ' +
            formatMoney(values.reduce((n, v) => n + Math.max(0, v), 0))
          : 'لا يوجد جرد مسجّل';
      say(
        'الورديات المغلقة · ' +
          summary(shifts.data.map((s) => Number(s.counted) - Number(s.expected))) +
          '\nتقفيلات الصندوق · ' +
          summary(closings.data.map((s) => Number(s.difference))),
      );
    } catch {
      say('تعذّر التحقق من الجرد، أعد المحاولة');
    } finally {
      wait(false);
    }
  }
  return (
    <section className="rounded-xl border border-white/10 bg-white/[.025] p-4 text-sm">
      <button className={action} disabled={busy} onClick={report}>
        تقرير نهاية اليوم · {date}
      </button>
      {message && (
        <div className="mt-3 flex flex-wrap gap-5">
          <strong>صافي المبيعات {formatMoney(sales)}</strong>
          <span>المصاريف {formatMoney(expenses)}</span>
          <strong>صافي الربح {formatMoney(profit)}</strong>
          <p className="whitespace-pre-line">{message}</p>
        </div>
      )}
    </section>
  );
}
