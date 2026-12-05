import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin, adminError } from '@/lib/admin-api';
import { logServerAudit } from '@/lib/staff-api';
import { getEffectiveStatus } from '@/lib/admin-status';

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if ('error' in auth) return auth.error;
  try {
    const { admin } = auth;
    const [{ data: organizations, error: orgError }, { data: profiles, error: profileError }, { data: settings, error: settingsError }, usersResult] = await Promise.all([
      admin.from('organizations').select('*').order('created_at', { ascending: false }),
      admin.from('user_profiles').select('id,email,full_name,organization_id,role,is_super_admin,is_active'),
      admin.from('organization_settings').select('*'),
      admin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);
    if (orgError || profileError || settingsError || usersResult.error) throw new Error([orgError, profileError, settingsError, usersResult.error].filter(Boolean).map((e) => e!.message).join(' | '));
    const userMap = new Map((usersResult.data.users || []).map((user) => [user.id, user]));
    const profileMap = new Map((profiles || []).map((profile) => [profile.id, profile]));
    const settingsMap = new Map((settings || []).map((setting) => [setting.organization_id || setting.user_id, setting]));
    const rows = await Promise.all((organizations || []).map(async (org) => {
      const owner = org.owner_id ? userMap.get(org.owner_id) : undefined;
      const profile = org.owner_id ? profileMap.get(org.owner_id) : undefined;
      const setting = settingsMap.get(org.id) || settingsMap.get(org.owner_id);
      const isSuperAdminOrg = profile?.is_super_admin === true;
      const effectiveStatus = getEffectiveStatus({ ...org, is_super_admin_org: isSuperAdminOrg });
      const counts = await Promise.all(['user_profiles', 'invoices', 'products'].map((table) => admin.from(table).select('id', { count: 'exact', head: true }).eq('organization_id', org.id)));
      const { data: staff } = await admin.from('user_profiles').select('id,email,full_name,role,is_active').eq('organization_id', org.id).neq('id', org.owner_id || '00000000-0000-0000-0000-000000000000').order('created_at', { ascending: true });
      const end = effectiveStatus === 'active' ? org.subscription_ends_at : effectiveStatus === 'trial' ? org.trial_ends_at : null;
      return { ...org, is_super_admin_org: isSuperAdminOrg, effective_status: effectiveStatus, staff: staff || [], organization_name: org.name || setting?.business_name || setting?.org_name || 'Cashly', owner_email: owner?.email || profile?.email || null, owner_name: profile?.full_name || owner?.user_metadata?.full_name || null, phone: setting?.business_phone || setting?.phone || null, registered_at: owner?.created_at || org.created_at, last_sign_in_at: owner?.last_sign_in_at || null, staff_count: staff?.length || Math.max(0, (counts[0].count || 0) - 1), invoice_count: counts[1].count || 0, product_count: counts[2].count || 0, days_remaining: effectiveStatus === 'admin' || effectiveStatus === 'lifetime' ? null : end ? Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 86400000)) : 0 };
    }));
    return NextResponse.json({ organizations: rows });
  } catch (error) { return adminError(error); }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if ('error' in auth) return auth.error;
  try {
    const body = await request.json() as { orgId?: string; action?: string; days?: number; mode?: 'add' | 'exact'; notes?: string; password?: string; newEmail?: string };
    const { orgId, action, days, mode = 'add', notes } = body;
    if (!orgId || !action) return NextResponse.json({ error: 'orgId و action مطلوبان' }, { status: 422 });
    const { admin } = auth;
    const audit = (details: Record<string, unknown>) => logServerAudit(admin, { organizationId: auth.profile.organization_id, user: auth.user, action: `admin_${action}`, entityType: 'organization', entityId: orgId, details: { store: org?.name, ...details } });
    const { data: org, error: lookupError } = await admin.from('organizations').select('*').eq('id', orgId).maybeSingle();
    if (lookupError) throw lookupError;
    if (!org) return NextResponse.json({ error: 'المتجر غير موجود' }, { status: 404 });
    const { data: ownerProfile, error: ownerProfileError } = await admin.from('user_profiles').select('is_super_admin').eq('id', org.owner_id).maybeSingle();
    if (ownerProfileError) throw ownerProfileError;
    if (ownerProfile?.is_super_admin) return NextResponse.json({ error: 'لا يمكن تعديل أو إيقاف متجر السوبر أدمن' }, { status: 403 });
    if (action === 'reset_password') {
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 8) return NextResponse.json({ error: 'كلمة المرور يجب أن تحتوي على 8 أحرف على الأقل' }, { status: 422 });
      const { error: passwordError } = await admin.auth.admin.updateUserById(org.owner_id, { password });
      if (passwordError) throw passwordError;
      await audit({ password_changed: true });
      return NextResponse.json({ organization: org, passwordReset: true });
    }
    if (action === 'update_email') {
      const cleanEmail = typeof body.newEmail === 'string' ? body.newEmail.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(cleanEmail) || cleanEmail.split('.').at(-1)!.length < 2) return NextResponse.json({ error: 'أدخل بريداً إلكترونياً صحيحاً' }, { status: 422 });
      const { error: emailError } = await admin.auth.admin.updateUserById(org.owner_id, { email: cleanEmail, email_confirm: true });
      if (emailError) {
        const message = emailError.message.toLowerCase().includes('already') || emailError.message.toLowerCase().includes('exist') ? 'البريد الإلكتروني مستخدم بالفعل لحساب آخر' : `تعذر تحديث البريد الإلكتروني: ${emailError.message}`;
        return NextResponse.json({ error: message }, { status: emailError.message.toLowerCase().includes('already') || emailError.message.toLowerCase().includes('exist') ? 409 : 400 });
      }
      const { error: profileEmailError } = await admin.from('user_profiles').update({ email: cleanEmail }).eq('id', org.owner_id);
      if (profileEmailError && !/column .*email|schema cache/i.test(profileEmailError.message)) throw profileEmailError;
      await audit({ new_email: cleanEmail });
      return NextResponse.json({ organization: { ...org, owner_email: cleanEmail }, owner_email: cleanEmail, profileSyncError: profileEmailError?.message || null });
    }
    if (action === 'lifetime') { org.subscription_status = 'lifetime'; org.subscription_ends_at = null; org.plan_name = 'اشتراك دائمي'; }
    else if (action === 'suspend') org.subscription_status = 'suspended';
    else if (action === 'update_notes') org.admin_notes = notes ?? '';
    else {
      if (!Number.isInteger(days) || days === 0 || Math.abs(days as number) > 3660) return NextResponse.json({ error: 'عدد الأيام يجب أن يكون رقماً صحيحاً بين -3660 و3660' }, { status: 422 });
      const safeDays = days as number;
      if (!['activate', 'extend_trial', 'set_days'].includes(action)) return NextResponse.json({ error: 'الإجراء غير مدعوم' }, { status: 422 });
      if (action !== 'set_days' && safeDays < 1) return NextResponse.json({ error: 'عدد الأيام يجب أن يكون موجباً لهذا الإجراء' }, { status: 422 });
      const column = action === 'extend_trial' ? 'trial_ends_at' : 'subscription_ends_at';
      const current = org[column] && new Date(org[column]).getTime() > Date.now() ? new Date(org[column]) : new Date();
      const target = action === 'set_days' && mode === 'exact' ? new Date(Date.now() + safeDays * 86400000) : new Date(current.getTime() + safeDays * 86400000);
      org[column] = target.toISOString(); org.subscription_status = action === 'extend_trial' ? 'trial' : 'active'; org.plan_name = action === 'extend_trial' ? 'الباقة التجريبية' : 'اشتراك مدفوع';
    }
    if (notes !== undefined) org.admin_notes = notes;
    const { data: updated, error } = await admin.from('organizations').update({ subscription_status: org.subscription_status, trial_ends_at: org.trial_ends_at, subscription_ends_at: org.subscription_ends_at, plan_name: org.plan_name, admin_notes: org.admin_notes }).eq('id', orgId).select('*').single();
    if (error) throw error;
    await audit({ days, mode, status: updated.subscription_status, trial_ends_at: updated.trial_ends_at, subscription_ends_at: updated.subscription_ends_at });
    let settingsSyncError: string | null = null;
    if (updated.owner_id) {
      const { error: settingsError } = await admin.from('organization_settings').update({ organization_id: orgId, subscription_status: updated.subscription_status, trial_ends_at: updated.trial_ends_at, subscription_ends_at: updated.subscription_ends_at, plan_name: updated.plan_name, admin_notes: updated.admin_notes }).eq('user_id', updated.owner_id);
      if (settingsError) settingsSyncError = settingsError.message;
    }
    return NextResponse.json({ organization: updated, settingsSyncError });
  } catch (error) { return adminError(error); }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if ('error' in auth) return auth.error;
  try {
    const orgId = new URL(request.url).searchParams.get('orgId');
    if (!orgId) return NextResponse.json({ error: 'orgId مطلوب' }, { status: 422 });
    const { admin, user } = auth;
    const { data: org, error } = await admin.from('organizations').select('id,owner_id').eq('id', orgId).maybeSingle();
    if (error) throw error;
    if (!org) return NextResponse.json({ error: 'المتجر غير موجود' }, { status: 404 });
    if (org.owner_id === user.id) return NextResponse.json({ error: 'لا يمكن للسوبر أدمن حذف متجر حسابه الحالي' }, { status: 403 });
    const { data: ownerProfile, error: ownerProfileError } = await admin.from('user_profiles').select('is_super_admin').eq('id', org.owner_id).maybeSingle();
    if (ownerProfileError) throw ownerProfileError;
    if (ownerProfile?.is_super_admin) return NextResponse.json({ error: 'لا يمكن حذف متجر السوبر أدمن' }, { status: 403 });
    const { data: members, error: membersError } = await admin.from('user_profiles').select('id').eq('organization_id', orgId);
    if (membersError) throw membersError;
    const memberIds = new Set((members || []).map((member) => member.id));
    if (org.owner_id) memberIds.add(org.owner_id);
    for (const memberId of memberIds) {
      if (memberId === user.id) throw new Error('تعذر الحذف لأن المتجر مرتبط بحساب السوبر أدمن الحالي');
      const result = await admin.auth.admin.deleteUser(memberId);
      if (result.error && result.error.status !== 404) throw result.error;
    }
    const { error: deleteError } = await admin.from('organizations').delete().eq('id', orgId);
    if (deleteError) throw deleteError;
    await logServerAudit(admin, { organizationId: auth.profile.organization_id, user, action: 'admin_delete_organization', entityType: 'organization', entityId: orgId, details: { deleted_users: memberIds.size } });
    return NextResponse.json({ deleted: true });
  } catch (error) { return adminError(error); }
}
