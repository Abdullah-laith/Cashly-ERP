'use client';
import { useState } from 'react';
import { useOrganization } from '@/components/organization-provider';
import { supabase } from '@/lib/supabase';
import { formatMoney } from '@/lib/currency';
import { normalizeIraqiPhone } from '@/lib/whatsapp-invoice';
import { catalogPages } from '@/lib/catalog-pages';
import { isOldDebt } from '@/lib/old-debt';
import { baghdadDayKey } from '@/lib/month-selection';
export function CustomerShare({ id }: { id: string | null }) {
  const { can, organizationId: org, isOwner } = useOrganization();
  const [preview, set] = useState<{ phone: string; text: string }>(),
    [status, say] = useState(''),
    [busy, wait] = useState(false);
  if (!id || !org || (!isOwner && !(can('manage_finance') && can('view_sales') && can('manage_customers'))))
    return null;
  async function load() {
    wait(true);
    say('');
    try {
      const [customer, sales, paid] = await Promise.all([
        supabase
          .from('customers')
          .select('name,phone')
          .eq('organization_id', org)
          .eq('id', id)
          .is('deleted_at', null)
          .single(),
        catalogPages((a, b) =>
          supabase
            .from('invoices')
            .select('invoice_number,total_amount,remaining_debt,created_at,payment_type')
            .eq('organization_id', org)
            .eq('customer_id', id)
            .is('deleted_at', null)
            .neq('status', 'returned')
            .order('created_at', { ascending: false })
            .order('id')
            .range(a, b),
        ),
        catalogPages((a, b) =>
          supabase
            .from('vouchers')
            .select('amount,transaction_date,created_at')
            .eq('organization_id', org)
            .eq('account_id', id)
            .eq('type', 'receipt')
            .order('created_at', { ascending: false })
            .order('id')
            .range(a, b),
        ),
      ]);
      if (customer.error || sales.error || paid.error) throw Error();
      const phone = normalizeIraqiPhone(customer.data.phone);
      if (!/^9647\d{9}$/.test(phone)) return say('راجع رقم هاتف الزبون العراقي قبل المشاركة');
      const bought = sales.data.filter((x) => !isOldDebt(x.invoice_number));
      const total = bought.reduce((n, x) => n + Number(x.total_amount), 0);
      const debt = sales.data.reduce(
        (n, x) =>
          n +
          Math.max(
            0,
            Number(
              x.remaining_debt ?? (['آجل', 'دين', 'credit'].includes(x.payment_type) ? x.total_amount : 0),
            ),
          ),
        0,
      );
      const received = paid.data.reduce((n, x) => n + Number(x.amount), 0);
      const lines = [
        'كشف حساب · ' + customer.data.name + ' · ' + baghdadDayKey(),
        'إجمالي المشتريات (' + bought.length + '): ' + formatMoney(total),
        'سندات القبض: ' + formatMoney(received),
        'المتبقي: ' + formatMoney(debt),
      ];
      if (bought.length)
        lines.push(
          'آخر المشتريات',
          ...bought
            .slice(0, 4)
            .map((x) => baghdadDayKey(new Date(x.created_at)) + ' · ' + formatMoney(Number(x.total_amount))),
        );
      if (paid.data.length)
        lines.push(
          'آخر التسديدات',
          ...paid.data
            .slice(0, 4)
            .map(
              (x) =>
                (x.transaction_date || baghdadDayKey(new Date(x.created_at))) +
                ' · ' +
                formatMoney(Number(x.amount)),
            ),
        );
      set({ phone, text: lines.join('\n') });
    } catch {
      say('تعذر تحميل كشف كامل، حاول مجدداً');
    } finally {
      wait(false);
    }
  }
  return (
    <div className="my-3 text-sm">
      <button
        className="rounded-lg border border-emerald-500/40 px-3 py-2 text-emerald-300"
        type="button"
        disabled={busy}
        onClick={() => (preview ? set(undefined) : load())}
      >
        {preview ? 'إغلاق المعاينة' : 'معاينة كشف واتساب'}
      </button>
      {preview && (
        <div className="mt-2 rounded-xl bg-white/5 p-4">
          <p className="whitespace-pre-line">{preview.text}</p>
          <p className="my-3">
            راجع الرقم والمبالغ قبل المشاركة · <bdi dir="ltr">+{preview.phone}</bdi>
          </p>
          <a
            className="text-emerald-300"
            href={'https://wa.me/' + preview.phone + '?text=' + encodeURIComponent(preview.text)}
            target="_blank"
            rel="noopener noreferrer"
          >
            فتح واتساب
          </a>
          <button
            className="mx-4"
            type="button"
            onClick={() =>
              navigator.clipboard.writeText(preview.text).then(
                () => say('تم نسخ الكشف'),
                () => say('حدّد النص وانسخه يدوياً'),
              )
            }
          >
            نسخ النص
          </button>
        </div>
      )}
      <span role="status">{busy ? 'جارٍ إعداد الكشف…' : status}</span>
    </div>
  );
}
