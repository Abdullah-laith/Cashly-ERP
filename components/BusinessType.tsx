'use client';

import { Check, Cog, MessageCircle, Pill, Shirt, ShoppingBasket, Smartphone, SprayCan, Store, UtensilsCrossed, Wrench, type LucideIcon } from 'lucide-react';
import { BUSINESS_CATEGORIES, businessProfile, FEATURES, type Features } from '@/lib/business-profiles';

const ICONS: Record<string, LucideIcon> = {
  'مطعم وكافيه': UtensilsCrossed, 'مواد غذائية': ShoppingBasket, 'صيدلية': Pill, 'أزياء': Shirt, 'متجر أونلاين': MessageCircle,
  'إلكترونيات': Smartphone, 'عطور ومستحضرات تجميل': SprayCan, 'قطع غيار': Cog, 'خدمات': Wrench, 'أخرى': Store,
};

/** One card per kind of shop, then what choosing it prepares. */
export function BusinessTypePicker({ value, onChange }: { value: string; onChange: (category: string) => void }) {
  return <div>
    <div role="radiogroup" aria-label="نوع الشغل" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
      {BUSINESS_CATEGORIES.map(key => {
        const { label, hint } = businessProfile(key); const Icon = ICONS[key]; const picked = value === key;
        return <label key={key} className={`relative flex min-w-0 cursor-pointer flex-col gap-1 rounded-2xl border p-3.5 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-orange-500/50 ${picked ? 'border-[#F97316] bg-[#F97316]/15' : 'border-white/[0.07] bg-[#18181B] hover:border-white/25'}`}>
          <input type="radio" name="business-type" className="sr-only" checked={picked} onChange={() => onChange(key)} />
          <Icon className={`mb-1.5 h-6 w-6 ${picked ? 'text-[#F97316]' : 'text-slate-300'}`} strokeWidth={1.6} aria-hidden />
          <strong className="text-sm leading-5 text-slate-100">{label}</strong>
          <span className="text-xs leading-5 text-slate-400">{hint}</span>
          {picked && <Check className="absolute left-3 top-3 h-4 w-4 text-[#F97316]" aria-hidden />}
        </label>;
      })}
    </div>
    {value && <div aria-live="polite" className="mt-3 rounded-2xl border border-white/[0.07] bg-[#18181B] px-4 py-3 text-sm">
      <p className="text-slate-400">النظام يتجهز إلك هيك:</p>
      <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1.5">{businessProfile(value).gets.map(item => <li key={item} className="flex items-center gap-1.5 text-slate-200"><Check className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />{item}</li>)}</ul>
    </div>}
  </div>;
}

export function FeatureSwitches({ value, onChange }: { value: Features; onChange: (next: Features) => void }) {
  return <div className="divide-y divide-white/[0.07]">{FEATURES.map(({ key, label, hint }) => <label key={key} className="flex cursor-pointer items-start justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
    <span><span className="text-sm font-bold text-slate-100">{label}</span><span className="mt-0.5 block text-xs leading-5 text-slate-400">{hint}</span></span>
    <input type="checkbox" role="switch" aria-label={label} checked={value[key]} onChange={event => onChange({ ...value, [key]: event.target.checked })} className="mt-1 h-5 w-5 shrink-0 accent-[#F97316]" />
  </label>)}</div>;
}
