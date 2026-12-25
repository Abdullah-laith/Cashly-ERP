import type { PostgrestError } from '@supabase/supabase-js';

type Page<T> = PromiseLike<{ data: T[] | null; error: PostgrestError | null }>;
type Rows<T> = { data: T[]; error: null } | { data: null; error: PostgrestError };
const PAGE = 1000; // the API never returns more rows than this in one answer

/** Reads every row. The query needs a fixed order (end it with the id) so pages never overlap. */
export async function catalogPages<T>(get: (start: number, end: number) => Page<T>): Promise<Rows<T>> {
  const page = (index: number) => get(index * PAGE, index * PAGE + PAGE - 1);
  const first = await page(0);
  if (first.error) return { data: null, error: first.error };
  const rows = [...(first.data ?? [])];
  // Big stores: four pages at a time instead of one after another.
  for (let next = 1, full = rows.length === PAGE; full; next += 4) {
    const parts = await Promise.all([page(next), page(next + 1), page(next + 2), page(next + 3)]);
    const error = parts.find(part => part.error)?.error;
    if (error) return { data: null, error };
    for (const part of parts) rows.push(...(part.data ?? []));
    full = parts[3].data?.length === PAGE;
  }
  return { data: rows, error: null };
}

/** Rows that belong to many invoices: 80 ids per request keep the address short, and every group is read to its end. */
export async function rowsOfInvoices<T>(ids: string[], get: (ids: string[], start: number, end: number) => Page<T>): Promise<Rows<T>> {
  const groups = Array.from({ length: Math.ceil(ids.length / 80) }, (_, index) => ids.slice(index * 80, index * 80 + 80));
  const rows: T[] = [];
  for (let index = 0; index < groups.length; index += 6) {
    const parts = await Promise.all(groups.slice(index, index + 6).map(group => catalogPages<T>((start, end) => get(group, start, end))));
    const error = parts.find(part => part.error)?.error;
    if (error) return { data: null, error };
    for (const part of parts) rows.push(...(part.data ?? []));
  }
  return { data: rows, error: null };
}
