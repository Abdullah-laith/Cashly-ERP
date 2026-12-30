import { CurrencyInput } from './ui/CurrencyInput';
import { PaymentMark } from './PaymentMethod';
import { methodKeys } from '../lib/payment-methods';
import { settleParts } from '../lib/split-payment';
import { addPeriod, buildPlan, type Every, type Installment } from '../lib/installments';

/** An amount for each way of paying. Tapping a name gives it whatever is still missing. */
export function SplitPay({ total, value, onChange, money }: {
  total: number;
  value: Record<string, string>;
  onChange: (value: Record<string, string>) => void;
  money: (amount: number) => string;
}) {
  const parts = Object.fromEntries(Object.entries(value).map(([key, text]) => [key, Number(text) || 0]));
  const { debt, over } = settleParts(parts, total);
  return (
    <div className="split-pay" role="group" aria-label="تقسيم الدفع">
      <div className="split-pay-grid">
        {methodKeys.map(key => (
          <div key={key}>
            <button type="button" title="حط الباقي هنا"
              onClick={() => onChange({ ...value, [key]: String(settleParts({ ...parts, [key]: 0 }, total).debt || '') })}>
              <PaymentMark method={key} />
            </button>
            <CurrencyInput aria-label={`المدفوع ${key}`} placeholder="0" value={value[key] || ''}
              onValueChange={text => onChange({ ...value, [key]: text })} className="pos-field h-8 min-w-0 flex-1" />
          </div>
        ))}
      </div>
      <p className={over ? 'is-over' : debt ? 'is-debt' : 'is-full'} aria-live="polite">
        {over ? `المجموع أكثر من الفاتورة بـ ${money(over)}` : debt ? `الباقي دين على الزبون: ${money(debt)}` : 'المبلغ مدفوع بالكامل'}
      </p>
    </div>
  );
}

export type PlanDraft = { count: string; first: string; every: Every };
export const newPlan = (today: string): PlanDraft => ({ count: '3', first: addPeriod(today, 'month', 1), every: 'month' });
export const planRows = (plan: PlanDraft | null, debt: number, decimals: number): Installment[] =>
  plan ? buildPlan(debt, Number(plan.count), plan.first, plan.every, decimals) : [];

/** Turns the debt of this invoice into dated parts. */
export function InstallmentPicker({ debt, plan, onChange, today, decimals, money }: {
  debt: number;
  plan: PlanDraft | null;
  onChange: (plan: PlanDraft | null) => void;
  today: string;
  decimals: number;
  money: (amount: number) => string;
}) {
  const rows = planRows(plan, debt, decimals);
  const last = rows.at(-1);
  return (
    <div className="split-pay">
      <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs font-bold">
        <input type="checkbox" checked={!!plan} onChange={event => onChange(event.target.checked ? newPlan(today) : null)} className="h-4 w-4 accent-[#F97316]" />
        تقسيط المبلغ الباقي على دفعات
      </label>
      {plan && (
        <>
          <div className="flex flex-wrap items-end gap-2 text-xs">
            <label>عدد الدفعات<input type="text" inputMode="numeric" value={plan.count} onChange={event => onChange({ ...plan, count: event.target.value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/\D/g, '').slice(0, 2) })} className="pos-field mt-1 block h-9 w-20 px-2 text-center" /></label>
            <label>كل<select value={plan.every} onChange={event => onChange({ ...plan, every: event.target.value as Every })} className="pos-field mt-1 block h-9 px-2"><option value="month">شهر</option><option value="week">أسبوع</option></select></label>
            <label className="min-w-[8rem] flex-1">أول دفعة<input type="date" value={plan.first} min={today} onChange={event => onChange({ ...plan, first: event.target.value })} className="pos-field mt-1 block h-9 w-full px-2 [color-scheme:dark]" /></label>
          </div>
          <p className={last ? 'is-debt' : 'is-over'} aria-live="polite">
            {last
              ? rows.length === 1 ? `دفعة وحدة ${money(last.amount)} بتاريخ ${last.due}` : `${rows.length} دفعات · كل دفعة ${money(rows[0].amount)}${last.amount === rows[0].amount ? '' : ` والأخيرة ${money(last.amount)}`} · آخرها ${last.due}`
              : debt > 0 ? 'راجع عدد الدفعات (من 1 إلى 60) وتاريخ أول دفعة' : 'ما باقي مبلغ حتى يتقسّط'}
          </p>
        </>
      )}
    </div>
  );
}
