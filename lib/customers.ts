import { supabase } from '@/lib/supabase';
import { staleWhileRevalidate, invalidateCache } from '@/src/lib/fast-cache';

export type Customer = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  governorate: string | null;
  customer_type: 'online' | 'in_store' | null;
  customer_channel?: 'online' | 'store' | null;
  balance: number | null;
  created_at: string;
};

export type CustomerInput = Pick<Customer, 'name' | 'phone' | 'address' | 'governorate' | 'customer_type'>;

export async function getCustomers(): Promise<Customer[]> {
  return staleWhileRevalidate('customers', async () => {
    const { data, error } = await supabase.from('customers').select('*').is('deleted_at', null).order('created_at', { ascending: false });
    if (error) {
      console.error('Failed to load customers:', error.message);
      throw new Error(`تعذر تحميل العملاء: ${error.message}`);
    }
    return data as Customer[];
  });
}

export async function addCustomer(customerData: CustomerInput): Promise<Customer> {
  const { data, error } = await supabase.from('customers').insert([customerData]).select().single();
  if (error) throw error;
  invalidateCache('customers');
  return data;
}

export async function getCustomerById(id: string) {
  const { data, error } = await supabase.from('customers').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

export async function getCustomerTransactions(customerId: string) {
  const { data, error } = await supabase.from('vouchers')
    .select('*')
    .eq('account_id', customerId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data;
}
