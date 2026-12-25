import { friendlyError } from '@/lib/friendly-error';
import { supabase } from '@/lib/supabase';
import { catalogPages } from '@/lib/catalog-pages';

export async function getSuppliers() {
  const { data, error } = await catalogPages((start, end) => supabase.from('suppliers').select('*').is('deleted_at', null).order('created_at', { ascending: false }).order('id').range(start, end));
  if (error) {
    console.error('Failed to load suppliers:', error.message);
    throw new Error(`تعذر تحميل الموردين: ${friendlyError(error)}`);
  }
  return data;
}

export async function addSupplier(supplierData: any) {
  const { data, error } = await supabase.from('suppliers').insert([supplierData]).select();
  if (error) throw error;
  return data;
}
