import { supabase } from '@/lib/supabase';

/** Placeholder codes the forms generate when no barcode was typed (old forms used PRD- and PUR-<uuid>, AUTO- now). */
export const isAutoProductCode = (code?: string | null) => /^(AUTO|PRD)-|^PUR-[0-9a-f-]{36}$/.test(code || '');

/** The barcode to show and search by: the typed sku, else a real code, never a generated placeholder. */
export const productBarcode = (product: { sku?: string | null; code?: string | null }) =>
  [product.sku, product.code].find(code => code && !isAutoProductCode(code)) || '';

/** code column value: the barcode, else keep an existing placeholder so edits do not churn it. */
export const productCode = (sku: string | null, existingCode?: string | null) =>
  sku || (isAutoProductCode(existingCode) ? existingCode! : `AUTO-${crypto.randomUUID()}`);

/** Arabic error if another active product in this store (RLS scopes the query) already uses the barcode. */
export async function barcodeConflict(sku: string | null, exceptId?: string | null) {
  if (!sku) return null;
  let query = supabase.from('products').select('name').eq('sku', sku).is('deleted_at', null).limit(1);
  if (exceptId) query = query.neq('id', exceptId);
  const { data } = await query;
  return data?.[0] ? `هذا الباركود مستخدم للمنتج «${data[0].name}»` : null;
}

/** 12 random digits starting with 2 (the in-store range), so it never collides with factory barcodes. */
export const randomStoreBarcode = () => `2${Array.from(crypto.getRandomValues(new Uint8Array(11)), byte => byte % 10).join('')}`;
