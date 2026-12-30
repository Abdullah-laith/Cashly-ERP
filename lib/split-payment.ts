// One invoice paid in several ways: part cash, part card, and whatever is left is a debt.
export type Parts = Record<string, number>;
type Paid = {
  payments?: Parts | null; payment_method?: string | null; payment_type?: string | null;
  total_amount?: unknown; remaining_debt?: unknown;
};

/** What the sale has to say to the database for these parts. Fewer than two parts is an ordinary sale. */
export function settleParts(entered: Parts, total: number) {
  const parts = Object.fromEntries(Object.entries(entered).map(([key, value]) => [key, Math.round(value * 100) / 100] as const).filter(([, value]) => value > 0));
  const keys = Object.keys(parts);
  const received = Math.round(Object.values(parts).reduce((sum, value) => sum + value, 0) * 100) / 100;
  const debt = Math.max(0, Math.round((total - received) * 100) / 100);
  return {
    payments: keys.length > 1 ? parts : undefined,
    method: keys.length === 1 ? keys[0] : 'cash',
    type: debt > 0 ? ('credit' as const) : ('cash' as const),
    received, debt, over: Math.max(0, Math.round((received - total) * 100) / 100),
    hasCash: keys.length ? keys.includes('cash') : false,
  };
}

const isCredit = (type?: string | null) => type === 'credit' || type === 'آجل' || type === 'دين';
/** Cash and card taken with a split invoice itself (later debt payments are vouchers), and what stayed as a debt then. */
export function splitOf(invoice: Paid) {
  if (!invoice.payments) return null;
  const cash = Number(invoice.payments.cash || 0);
  const all = Object.values(invoice.payments).reduce((sum, value) => sum + Number(value || 0), 0);
  return { cash, card: all - cash, debt: Math.max(0, Number(invoice.total_amount || 0) - all) };
}
/** A split invoice is stored as credit even when nothing is left to pay: ask this instead of reading payment_type. */
export const isDebtSale = (invoice: Paid) => {
  const split = splitOf(invoice);
  return split ? split.debt > 0.004 || Number(invoice.remaining_debt || 0) > 0 : isCredit(invoice.payment_type);
};
