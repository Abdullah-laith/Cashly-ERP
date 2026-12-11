import { friendlyError } from '@/lib/friendly-error';
import { supabase } from '@/lib/supabase';

export async function getSuppliers() {
  const { data, error } = await supabase.from('suppliers').select('*').is('deleted_at', null).order('created_at', { ascending: false });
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
