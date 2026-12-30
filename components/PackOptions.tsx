import { baghdadDayKey } from '@/lib/month-selection';
export type Packs = { carton_size?: number | null; expiry_date?: string | null; dozen_enabled?: boolean };
export function Expiry({ date }: { date?: string | null }) {
  if (!date) return null;
  const days = (Date.parse(date) - Date.parse(baghdadDayKey())) / 86400000;
  if (days > 30) return null;
  return (
    <span className={'pos-expiry block text-xs ' + (days < 0 ? 'text-rose-300' : 'text-amber-300')}>
      {days < 0 ? 'منتهي الصلاحية' : days === 0 ? 'ينتهي اليوم' : 'ينتهي قريباً'} · <bdi dir="ltr" className="whitespace-nowrap">{date}</bdi>
    </span>
  );
}
export function PackOptions({
  product,
  qty,
  change,
  price,
  money,
}: {
  product?: Packs;
  qty: number;
  change: (delta: number) => void;
  price: number;
  money: (n: number) => string;
}) {
  if (!product) return null;
  const options: [string, number][] = [];
  if (product.dozen_enabled) options.push(['درزن', 12]);
  if (product.carton_size) options.push(['كارتون', product.carton_size]);
  return (
    <>
      <Expiry date={product.expiry_date} />
      {options.map(([name, size]) => (
        <div key={name} className="mt-2 flex items-center justify-between gap-1 text-xs">
          <span>
            {name} × {size} · {money(price * size)}
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              className="rounded-lg border border-white/15 px-2 py-1 disabled:opacity-40"
              disabled={qty <= size}
              onClick={() => change(-size)}
              aria-label={'طرح ' + name}
            >
              −
            </button>
            <button
              type="button"
              className="rounded-lg bg-orange-500/15 px-2 py-1 text-orange-300"
              onClick={() => change(qty === 1 ? size - 1 : size)}
            >
              {qty === 1 ? 'تحويل إلى ' : 'إضافة '}
              {name}
            </button>
          </div>
        </div>
      ))}
    </>
  );
}
