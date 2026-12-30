// What the kitchen already has of an open order, and what it still has to hear about.
// No imports here: the Windows app and the checks load this file on its own.
export type KitchenLine = { name: string; qty: number; weight?: boolean; note?: string; /** taken off an order the kitchen already has */ off?: boolean; /** only its note changed */ changed?: boolean };
/** By product id. */
export type KitchenOrder = Record<string, KitchenLine>;

/** New dishes, cancelled ones and changed notes since the last ticket. */
export const kitchenNews = (now: KitchenOrder, sent: KitchenOrder = {}): KitchenLine[] =>
  [...new Set([...Object.keys(now), ...Object.keys(sent)])].flatMap(id => {
    const line = now[id] ?? { ...sent[id], qty: 0, note: '' };
    const qty = Math.round((line.qty - (sent[id]?.qty || 0)) * 1000) / 1000;
    if (!qty && (line.note || '') === (sent[id]?.note || '')) return [];
    return [{ ...line, qty: Math.abs(qty), off: qty < 0, changed: !qty }];
  });

/** «بدون بصل» is typed on the dish and kept with the invoice. */
export const orderNotes = (notes: string, lines: { name: string; note?: string }[]) =>
  [notes.trim(), lines.filter(line => line.note?.trim()).map(line => `${line.name}: ${line.note!.trim()}`).join('، ')].filter(Boolean).join(' · ');
