import { supabase } from '@/lib/supabase';

export type AuditAction = 'create_sale' | 'return_invoice' | 'undo_return' | 'delete_invoice' | 'restore_deleted' | 'permanent_delete' | 'edit_invoice' | 'delete_customer' | 'update_stock' | 'stock_transfer' | 'delete_product' | 'create_purchase' | 'create_voucher' | 'create_product' | 'edit_product' | 'debt_payment' | 'supplier_payment' | 'convert_currency';
export type AuditEvent = { action: AuditAction; entityType: string; entityId?: string | null; details?: Record<string, unknown> };

export async function logAuditEvent(event: AuditEvent) {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data: profile } = await supabase.from('user_profiles').select('full_name').eq('id', user.id).maybeSingle();
    await supabase.from('audit_logs').insert({
      // organization_id is filled by the DB trigger (it was wrongly set to user.id, so RLS rejected every row)
      user_id: user.id,
      user_name: profile?.full_name || user.email || 'مستخدم',
      action: event.action,
      entity_type: event.entityType,
      entity_id: event.entityId || null,
      details: event.details || {},
    });
  } catch (error) {
    console.warn('Audit log failed:', error);
  }
}
