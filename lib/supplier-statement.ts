// Every movement with one supplier and what was owed after it.
export type SupplierPurchase = { id: string; product_id?: string | null; by_weight?: boolean; product_name: string | null; quantity: number; unit_cost: number; total_cost: number; payment_type: string | null; money_applied?: boolean | null; created_at: string };
export type SupplierReturn = { id: string; purchase_id: string; product_name: string | null; quantity: number; amount: number; cash: boolean; note: string | null; created_at: string };
export type SupplierPayment = { id: string; amount: number; how: string | null; note: string | null; at: string };
export type StatementRow = {
  key: string; kind: 'purchase' | 'return' | 'payment'; at: string; title: string; quantity: number | null;
  /** full value of the movement */ amount: number;
  /** what it did to the debt: 0 when cash changed hands */ change: number;
  /** owed after it */ balance: number;
  cash: boolean; note: string | null; byWeight?: boolean; purchase?: SupplierPurchase;
};

const cents = (value: number) => Math.round(value * 100) / 100;

/** Newest first. The balance in the store is the truth, so whatever the movements do not explain is an opening balance. */
export function supplierStatement(balance: number, purchases: SupplierPurchase[], returns: SupplierReturn[], payments: SupplierPayment[]) {
  const weighed = new Set(purchases.filter(row => row.by_weight).map(row => row.id));
  const moves: Omit<StatementRow, 'balance'>[] = [
    ...purchases.map(row => ({ key: row.id, kind: 'purchase' as const, at: row.created_at, title: row.product_name || 'بضاعة', quantity: Number(row.quantity), amount: Number(row.total_cost), change: row.payment_type === 'credit' && row.money_applied !== false ? Number(row.total_cost) : 0, cash: row.payment_type !== 'credit', note: null, byWeight: row.by_weight, purchase: row })),
    ...returns.map(row => ({ key: row.id, kind: 'return' as const, at: row.created_at, title: row.product_name || 'بضاعة', quantity: Number(row.quantity), amount: Number(row.amount), change: row.cash ? 0 : -Number(row.amount), cash: row.cash, note: row.note, byWeight: weighed.has(row.purchase_id) })),
    ...payments.map(row => ({ key: row.id, kind: 'payment' as const, at: row.at, title: 'تسديد', quantity: null, amount: Number(row.amount), change: -Number(row.amount), cash: false, note: row.how })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const opening = cents(balance - moves.reduce((sum, row) => sum + row.change, 0));
  let owed = opening;
  const rows = moves.map(row => ({ ...row, balance: (owed = cents(owed + row.change)) })).reverse();
  const total = (kind: StatementRow['kind']) => cents(moves.reduce((sum, row) => row.kind === kind ? sum + row.amount : sum, 0));
  return { opening, rows, bought: total('purchase'), returned: total('return'), paid: total('payment') };
}

/** Pieces already sent back, per purchase. */
export function returnedByPurchase(returns: { purchase_id: string; quantity: number | string }[]) {
  const sums = new Map<string, number>();
  for (const row of returns) sums.set(row.purchase_id, Math.round(((sums.get(row.purchase_id) || 0) + Number(row.quantity)) * 1000) / 1000);
  return sums;
}
