'use client';
import HelpTip from '@/components/HelpTip';
import { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useOrganization } from '@/components/organization-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { currencySymbol } from '@/lib/currency';

export const LocalPending = createContext(false);
const panel =
  'my-3 space-y-3 rounded-2xl border border-white/10 bg-[#141417] p-4 text-sm text-slate-100 print:hidden';
const field = 'h-10 min-w-0 rounded-lg border border-white/10 bg-[#202126] px-3 text-sm text-white';
const fmt = (n: number) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 4 });
const valid = (s: string) => /^\d+(\.\d{1,4})?$/.test(s) && Number(s) <= 99999999999999;
const msg = (error: { message: string }) =>
  error.message.match(/[ء-ي]/) ? error.message : 'تعذّر الاتصال بالمتجر، حدّث البيانات قبل المحاولة مجدداً';
type Ref = { id: string; name: string };
type Shift = {
  id: string;
  drawer: string;
  drawer_name: string;
  actor: string;
  employee: string;
  opened_at: string;
  closed_at: string | null;
  opening: number;
  expected: number;
  counted: number;
  currency: string;
  note: string;
};
export function DrawerShifts() {
  const { user, organizationId, can } = useOrganization();

  const [rows, set] = useState<Shift[]>([]),
    [boxes, list] = useState<Ref[]>([]);
  const [drawer, select] = useState(''),
    [amount, count] = useState(''),
    [note, write] = useState(''),
    [status, say] = useState('');
  const [busy, wait] = useState(false);
  const pending = useContext(LocalPending);
  const current = rows.find((s) => s.drawer === drawer && !s.closed_at);
  async function load() {
    wait(true);
    say('');
    try {
      const [a, b] = await Promise.all([
        supabase.from('treasuries').select('id,name').order('name'),
        supabase
          .from('drawer_shifts')
          .select(
            'id,drawer,drawer_name,actor,employee,opened_at,closed_at,opening,expected,counted,currency,note',
          )
          .eq('organization_id', organizationId)
          .order('closed_at', { ascending: false, nullsFirst: true })
          .order('opened_at', { ascending: false })
          .limit(50),
      ]);
      if (a.error || b.error) {
        say(msg((a.error || b.error)!));
        set([]);
        list([]);
        return;
      }
      const items = b.data as Shift[];
      set(items);
      list(a.data);
      select(items.find((s) => !s.closed_at && s.actor === user?.id)?.drawer || a.data[0]?.id || '');
      count('');
      write('');
    } finally {
      wait(false);
    }
  }
  async function save() {
    if (!drawer || busy || pending || !valid(amount)) return;
    wait(true);
    try {
      const { error } = await supabase.rpc('drawer_handover', {
        p_drawer: drawer,
        p_amount: Number(amount),
        p_shift: current?.id || null,
        p_note: note,
      });
      if (error) return say(msg(error));
      if (!current || current.actor === user?.id)
        window.dispatchEvent(
          new CustomEvent('cashly-shift', {
            detail: { actor: user?.id, org: organizationId, drawer: current ? null : drawer },
          }),
        );
      await load();
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className={panel}
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary className="cursor-pointer font-bold">استلام وتسليم الصندوق</summary>
      <div>الوردية<HelpTip title="الوردية">عند بداية العمل عدّ النقد وسجّل مبلغ الاستلام. عند التسليم عدّه مجدداً، وراجع الفرق بين المبلغ الفعلي والمتوقع قبل التأكيد.</HelpTip></div>
      <p className="text-slate-400">
        تأكد من صندوق الفاتورة، خصوصاً عند استعادة فاتورة معلّقة. تُحتسب كل حركات الصندوق خلال الوردية، حتى حركات
        موظف آخر. أكمل مزامنة الأجهزة قبل التسليم.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          الصندوق
          <select
            disabled={busy}
            className={field}
            value={drawer}
            onChange={(e) => {
              select(e.target.value);
              count('');
              write('');
              say('');
            }}
          >
            {boxes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {current ? 'النقد عند التسليم' : 'النقد عند الاستلام'}
          <Input
            disabled={busy || !drawer}
            type="number"
            min="0"
            value={amount}
            onChange={(e) => count(e.target.value)}
          />
        </label>
        {current && (
          <label>
            ملاحظة التسليم
            <Input
              value={note}
              maxLength={300}
              placeholder="مطلوبة عند وجود فرق"
              onChange={(e) => write(e.target.value)}
            />
          </label>
        )}
        <Button disabled={busy || pending || !drawer || !valid(amount)} onClick={save}>
          {current ? 'تسليم وردية ' + current.employee : 'استلام الصندوق'}
        </Button>
        <Button disabled={busy} variant="outline" onClick={load}>
          تحديث
        </Button>
      </div>
      {pending && <p role="alert">أكمل مزامنة العمليات المعلّقة أولاً.</p>}
      <p role="status">{status}</p>
      <div className="max-h-64 overflow-auto">
        {rows.map((x) => (
          <div key={x.id} className="flex flex-wrap gap-3 border-t border-white/10 py-3">
            <b>
              {x.employee} · {x.drawer_name}
            </b>
            <span>{new Date(x.opened_at).toLocaleString('ar-IQ-u-nu-latn')}</span>استلام {fmt(x.opening)}{' '}
            {x.currency}
            {x.closed_at ? (
              <>
                <span>تسليم {new Date(x.closed_at).toLocaleString('ar-IQ-u-nu-latn')}</span>المتوقع{' '}
                {fmt(x.expected)} · الفعلي {fmt(x.counted)}{' '}
                <strong className={x.counted === x.expected ? 'text-emerald-300' : 'text-orange-300'}>
                  {x.counted === x.expected
                    ? 'مطابق'
                    : (x.counted > x.expected ? 'زيادة ' : 'عجز ') + fmt(Math.abs(x.counted - x.expected))}
                </strong>
                {x.note}
              </>
            ) : (
              <b className="text-emerald-300">مفتوحة</b>
            )}
          </div>
        ))}
      </div>
      {can('manage_finance') && <small>آخر 50 وردية · التسليم يسجّل الفرق ولا يعدّل الرصيد.</small>}
    </details>
  );
}

export function SaleLimit({ kind, items }: { kind: 'credit' | 'discount'; items: Ref[] }) {
  const { isOwner, user, organizationId } = useOrganization();
  const [subject, pick] = useState(''),
    [cap, set] = useState(''),
    [status, say] = useState(''),
    [ready, enable] = useState(false),
    [busy, wait] = useState(false);
  const credit = kind === 'credit';
  useEffect(() => {
    let alive = true;
    if (subject && isOwner)
      void supabase
        .from('sale_limits')
        .select('cap')
        .eq('organization_id', organizationId)
        .eq('kind', kind)
        .eq('subject', subject)
        .maybeSingle()
        .then(({ data, error }) => {
          if (!alive) return;
          if (error) return say(msg(error));
          set(data ? String(data.cap) : '');
          enable(true);
        });
    return () => {
      alive = false;
    };
  }, [subject, kind, organizationId, isOwner]);
  if (!isOwner) return null;
  async function save(remove: boolean) {
    if (!ready || busy || !subject || (!remove && (!valid(cap) || (!credit && Number(cap) > 100)))) return;
    wait(true);
    try {
      const { error } = await supabase.rpc('set_sale_limit', {
        p_kind: kind,
        p_subject: subject,
        p_cap: remove ? null : Number(cap),
      });
      if (!error && remove) set('');
      say(error ? msg(error) : remove ? 'تم إلغاء السقف' : 'تم حفظ السقف');
    } finally {
      wait(false);
    }
  }
  return (
    <details className={panel}>
      <summary className="cursor-pointer font-bold">
        {credit ? 'سقف الدين لكل زبون' : 'سقف الخصم لكل موظف'}
      </summary>
      <div className="flex items-center">طريقة تطبيق الحد
        <HelpTip title={credit ? 'سقف الدين' : 'سقف الخصم'}>{credit ? 'مثلاً إذا كان الحد 100 ألف والزبون عليه 80 ألف، فبيع آجل بأكثر من 20 ألف يحتاج موافقة. إلغاء السقف لا يلغي الديون السابقة.' : 'إذا كان الحد 10% وطلب الموظف خصماً 15%، ينتظر الموافقة قبل إتمام البيع. لا تمنح هذه الخانة صلاحية الخصم للموظف.'}</HelpTip>
      </div>
      <p className="text-slate-400">
        {credit
          ? 'يُحسب الدين السابق مع المتبقي الجديد. صفر يمنع زيادة الدين دون موافقة.'
          : 'يُحسب الخصم مع أي تخفيض تحت أقل سعر معتمد. السقف لا يمنح صلاحية الخصم.'}{' '}
        عند التجاوز تُطلب موافقة الإدارة.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <select
          className={field + ' max-w-full'}
          aria-label={credit ? 'الزبون' : 'الموظف'}
          disabled={busy}
          value={subject}
          onChange={(e) => {
            enable(false);
            set('');
            say('');
            pick(e.target.value);
          }}
        >
          <option value="">{credit ? 'اختر الزبون' : 'اختر الموظف'}</option>
          {items
            .filter((x) => credit || x.id !== user?.id)
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
        </select>
        <label>
          {credit ? 'حد الدين ' + currencySymbol() : 'الخصم الأقصى %'}
          <Input
            disabled={!ready || busy}
            type="number"
            min="0"
            placeholder={ready ? 'بدون سقف' : '—'}
            value={cap}
            onChange={(e) => {
              set(e.target.value);
              say('');
            }}
          />
        </label>
        <Button
          disabled={!ready || busy || !valid(cap) || (!credit && Number(cap) > 100)}
          onClick={() => save(false)}
        >
          حفظ السقف
        </Button>
        <Button variant="outline" disabled={!ready || busy} onClick={() => save(true)}>
          إلغاء السقف
        </Button>
      </div>
      <p role="status">{status}</p>
    </details>
  );
}

type Request = {
  id: string;
  actor: string;
  employee: string;
  number: string;
  details: { amount: number; sale: { customer_name: string } };
  reason: string;
  created_at: string;
};
export function SaleRequests() {
  const { user, organizationId, can, isOwner, role } = useOrganization();
  const [rows, set] = useState<Request[]>([]),
    [status, say] = useState(''),
    [busy, wait] = useState(false),
    [revision, refresh] = useState(0);
  const allowed = isOwner || (role === 'manager' && can('approve_invoice_edits') && can('view_sales'));
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!allowed) return;
    const update = (event: Event) => {
      const count = (event as CustomEvent).detail.sales;
      if (count || (count === 0 && hasRows)) refresh(n => n + 1);
    };
    window.addEventListener('cashly-review-counts', update);
    return () => window.removeEventListener('cashly-review-counts', update);
  }, [allowed, hasRows]);
  useEffect(() => {
    if (!allowed || !organizationId) return;
    let live = true;
    function load() {
      void supabase
        .from('sale_exceptions')
        .select('id,actor,employee,number,details,reason,created_at')
        .eq('organization_id', organizationId)
        .eq('state', 'pending')
        .gt('created_at', new Date(Date.now() - 1800000).toISOString())
        .order('created_at')
        .limit(50)
        .then(({ data, error }) => {
          if (live) {
            if (!error) set((data || []) as Request[]);
            say(error ? msg(error) : '');
          }
        });
    }
    load();
    return () => { live = false; };
  }, [allowed, organizationId, revision]);
  if (!allowed || !rows.length) return null;
  async function decide(id: string, approve: boolean) {
    wait(true);
    try {
      const { error } = await supabase.rpc('decide_sale_exception', { p_id: id, p_approve: approve });
      if (error) return say(msg(error));
      refresh((x) => x + 1);
      window.dispatchEvent(new Event('check-invoice-reviews'));
    } finally {
      wait(false);
    }
  }
  return (
    <div id="sale-reviews" tabIndex={-1} className={panel + ' scroll-mt-24'}>
      <div className="flex flex-wrap items-center">
        <strong>طلبات تجاوز حد الخصم أو الدين · {rows.length}</strong>
        <HelpTip title="تجاوز حد الخصم أو الدين">طلب الموظف خصماً أعلى من المسموح، أو بيعاً يزيد دين الزبون فوق حدّه. راجع السبب والمبلغ. الموافقة تخص هذه الفاتورة فقط، والرفض يبقي الحد كما هو.</HelpTip>
      </div>
      {rows.length > 0 && (
        <p className="text-slate-400">
          تنتهي الموافقة بعد 30 دقيقة من إرسال الطلب. بعد الموافقة، يكمل الموظف نفس الفاتورة.
        </p>
      )}
      {status && <p role="alert">{status}</p>}
      {rows.map((x) => (
        <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-3" key={x.id}>
          <b>
            {x.employee} · {x.number}
          </b>
          {x.details.sale.customer_name} · {fmt(x.details.amount)} {currencySymbol()}{' '}
          <span className="text-orange-300">{x.reason}</span>
          {(x.actor !== user?.id || isOwner) && (
            <>
              <Button disabled={busy} onClick={() => decide(x.id, true)}>
                موافقة لمرة واحدة
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => decide(x.id, false)}>
                رفض
              </Button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
