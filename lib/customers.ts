import { friendlyError } from '@/lib/friendly-error';
import { supabase } from '@/lib/supabase';
import { staleWhileRevalidate, invalidateCache } from '@/src/lib/fast-cache';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';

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
      throw new Error(`تعذر تحميل العملاء: ${friendlyError(error)}`);
    }
    return data as Customer[];
  });
}

/** Matches within the current store by normalized phone, then name (find_or_create_customer in the DB). */
export async function findOrCreateCustomer(input: Partial<CustomerInput>): Promise<{ customer: Customer; created: boolean }> {
  const { data, error } = await supabase.rpc('find_or_create_customer', {
    p_name: input.name || null,
    p_phone: input.phone || null,
    p_address: input.address || null,
    p_governorate: input.governorate || null,
    p_customer_type: input.customer_type || 'in_store',
  });
  if (error) throw error;
  invalidateCache('customers');
  return data as { customer: Customer; created: boolean };
}

export async function addCustomer(customerData: CustomerInput): Promise<Customer> {
  const { customer, created } = await findOrCreateCustomer(customerData);
  if (!created) {
    const samePhone = normalizeCustomerPhone(customerData.phone) && normalizeCustomerPhone(customer.phone) === normalizeCustomerPhone(customerData.phone);
    throw new Error(`يوجد عميل مسجّل مسبقاً ${samePhone ? 'بهذا الرقم' : 'بهذا الاسم'}: ${customer.name}`);
  }
  return customer;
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
