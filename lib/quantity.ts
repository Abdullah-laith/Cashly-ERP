// Pieces are whole. A product sold by weight is counted in kilograms with grams, so three decimals.
// No imports here: the Windows app and the checks load this file on its own.
export type Weighed = { by_weight?: boolean | null };

export const roundQty = (value: number) => Math.round(value * 1000) / 1000;
/** How much one tap on + or − changes. */
export const qtyStep = (product?: Weighed | null) => (product?.by_weight ? 0.25 : 1);
export const unitName = (product?: Weighed | null) => (product?.by_weight ? 'كغم' : 'قطعة');

export const qtyText = (value: unknown) => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
/** "1.25 كغم" for weight, a bare number for pieces. A fraction can only come from weight. */
export function qtyLabel(value: unknown, byWeight?: boolean | null) {
  return qtyText(value) + (byWeight || !Number.isInteger(Number(value || 0)) ? ' كغم' : '');
}

/** What the cashier typed, as an allowed quantity: grams for weight, whole pieces otherwise, never zero. */
export function allowedQty(value: number, product?: Weighed | null) {
  if (product?.by_weight) return value > 0 ? Math.max(0.001, roundQty(value)) : 1;
  return Math.max(1, Math.floor(Number.isFinite(value) ? value : 1));
}

/** Same rounding as line_total() in the database: a weighed line lands on the smallest coin, half goes up. */
export function lineTotal(price: number, qty: number, decimals: number) {
  if (Number.isInteger(qty)) return price * qty;
  const exact = BigInt(Math.round(price * 1e4)) * BigInt(Math.round(qty * 1e3)); // price ×10⁴ · quantity ×10³
  const unit = BigInt(10 ** (7 - decimals));
  return Number((exact + unit / BigInt(2)) / unit) / 10 ** decimals;
}

/** "3 مواد · 5 قطعة": a weighed line is one item, not 1.25 pieces. */
export const pieces = (lines: (Weighed & { qty: number })[]) =>
  lines.reduce((sum, line) => sum + (line.by_weight || !Number.isInteger(line.qty) ? 1 : line.qty), 0);
