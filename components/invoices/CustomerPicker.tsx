'use client';

import { useId, useMemo, useState } from 'react';
import { UserPlus, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { formatMoney } from '@/lib/currency';
import { normalizeCustomerPhone, normalizeCustomerText } from '@/lib/customer-normalization';

type PickerCustomer = { id: string; name: string; phone?: string | null; address?: string | null; balance?: number | null };
export type CustomerDraft = { id?: string; name: string; phone: string; address: string };

const ADD_NEW = 'add-new';

/** Search box for the invoice customer: picks an existing customer by name or phone, or offers to add a new one. */
export function CustomerPicker({ customers, value, onChange, onAddNew, className }: {
  customers: PickerCustomer[];
  value: CustomerDraft;
  onChange: (next: CustomerDraft) => void;
  onAddNew?: () => void;
  className?: string;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const keyed = useMemo(() => customers.map(customer => ({ customer, name: normalizeCustomerText(customer.name), phone: normalizeCustomerPhone(customer.phone) })), [customers]);
  const nameKey = normalizeCustomerText(value.name);
  const phoneKey = normalizeCustomerPhone(value.name);
  const matches = useMemo(() => nameKey
    ? keyed.filter(item => item.name.includes(nameKey) || (phoneKey.length >= 3 && item.phone.includes(phoneKey))).slice(0, 8)
    : [], [keyed, nameKey, phoneKey]);
  const exact = matches.some(item => item.name === nameKey || (phoneKey.length >= 7 && item.phone === phoneKey));
  const options = [...matches.map(item => item.customer.id), ...(exact ? [] : [ADD_NEW])];
  const showList = open && Boolean(nameKey) && !value.id;
  const selected = value.id ? customers.find(customer => customer.id === value.id) : undefined;

  const choose = (id: string) => {
    setOpen(false);
    if (id === ADD_NEW) { onAddNew?.(); return; }
    const customer = customers.find(item => item.id === id);
    if (customer) onChange({ id: customer.id, name: customer.name, phone: customer.phone || '', address: customer.address || '' });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter' && showList && options[active]) {
      event.preventDefault();
      choose(options[active]);
    } else if (event.key === 'Escape') setOpen(false);
  };

  return <div className={`relative ${className || ''}`}>
    <Input
      role="combobox"
      aria-label="الزبون"
      aria-expanded={showList}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={showList && options[active] ? `${listId}-${active}` : undefined}
      autoComplete="off"
      placeholder="ابحث عن زبون بالاسم أو الهاتف (اختياري)"
      value={value.name}
      onChange={event => { onChange({ ...value, id: undefined, name: event.target.value }); setOpen(true); setActive(0); }}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={onKeyDown}
      className={`h-9 w-full border-white/[0.07] bg-[#141417] ${value.id ? 'pl-9' : ''}`}
    />
    {value.id && <button type="button" aria-label="إلغاء اختيار الزبون" onClick={() => onChange({ name: '', phone: '', address: '' })} className="absolute left-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"><X className="h-3.5 w-3.5" /></button>}
    {selected && Number(selected.balance || 0) > 0 && <p className="mt-1 text-xs text-orange-300">زبون مسجّل · المتبقي عليه {formatMoney(Number(selected.balance))}</p>}
    {showList && <ul id={listId} role="listbox" aria-label="نتائج الزبائن" className="absolute inset-x-0 top-10 z-30 max-h-64 overflow-auto rounded-xl border border-white/[0.08] bg-[#18181B] p-1 shadow-[0_14px_30px_-10px_rgba(0,0,0,0.72)]">
      {options.map((id, index) => {
        const customer = customers.find(item => item.id === id);
        return <li
          key={id}
          id={`${listId}-${index}`}
          role="option"
          aria-selected={index === active}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => setActive(index)}
          onClick={() => choose(id)}
          className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm ${index === active ? 'bg-white/[0.06]' : ''}`}
        >
          {customer
            ? <><span className="min-w-0"><span className="block truncate font-semibold text-slate-100">{customer.name}</span>{customer.phone && <span dir="ltr" className="block text-right text-xs tabular-nums text-slate-400">{customer.phone}</span>}</span>{Number(customer.balance || 0) > 0 && <span className="shrink-0 rounded-full bg-orange-500/15 px-2 py-0.5 text-xs font-semibold tabular-nums text-orange-300">{formatMoney(Number(customer.balance))}</span>}</>
            : <span className="flex items-center gap-2 font-semibold text-orange-300"><UserPlus className="h-4 w-4" />إضافة «{value.name.trim()}» كعميل جديد</span>}
        </li>;
      })}
    </ul>}
  </div>;
}
