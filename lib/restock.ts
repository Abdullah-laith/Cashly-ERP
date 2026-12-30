// What to buy before it runs out, from how fast each product sells.
// No imports here: the checks load this file on its own.
export type Movement = { product_id: string; sold_30: number | string; sold_90: number | string; first_sold: string | null; last_sold: string | null; supplier: string | null };
export type Stocked = { id: string; name: string; quantity: number | string | null; by_weight?: boolean | null; /** a dish or a service: nothing to buy */ no_stock?: boolean | null };
export type Restock = { id: string; name: string; byWeight: boolean; stock: number; perDay: number; daysLeft: number; suggest: number; supplier: string };

const DAY = 86_400_000;
/** Warn this many days before the shelf is empty, and buy enough for a month. */
export const WARN_DAYS = 7;
export const COVER_DAYS = 30;

export function restockList(products: Stocked[], movement: Movement[], now = Date.now()): Restock[] {
  const moves = new Map(movement.map(row => [row.product_id, row]));
  const list: Restock[] = [];
  for (const product of products) {
    const move = moves.get(product.id); const sold = Number(move?.sold_30 || 0);
    if (!move || !(sold > 0) || product.no_stock) continue;
    // A product that started selling yesterday is measured over a week at least, so one good day does not order a truckload.
    const age = move.first_sold ? (now - Date.parse(move.first_sold)) / DAY : 30;
    const perDay = sold / Math.min(30, Math.max(7, age));
    const stock = Math.max(0, Number(product.quantity || 0)); const daysLeft = stock / perDay;
    if (daysLeft > WARN_DAYS) continue;
    const need = perDay * COVER_DAYS - stock;
    list.push({ id: product.id, name: product.name, byWeight: Boolean(product.by_weight), stock, perDay, daysLeft: Math.floor(daysLeft), suggest: Math.max(1, Math.ceil(need - 1e-9)), supplier: move.supplier || '' });
  }
  return list.sort((a, b) => a.daysLeft - b.daysLeft || b.perDay - a.perDay);
}
