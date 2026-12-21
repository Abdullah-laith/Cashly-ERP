import type { PostgrestError } from '@supabase/supabase-js';
export async function catalogPages<T>(
  get: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>,
) {
  const rows: T[] = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await get(start, start + 999);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return { data: rows, error: null };
  }
}
