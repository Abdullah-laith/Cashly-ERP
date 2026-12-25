import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin, adminError } from '@/lib/admin-api';
import { logServerAudit } from '@/lib/staff-api';
import { getEffectiveStatus } from '@/lib/admin-status';
import { friendlyError } from '@/lib/friendly-error';
import { catalogPages } from '@/lib/catalog-pages';
import { invalidInput, orgIdSchema, orgPatchSchema, parseJson } from '@/lib/validation';

type Admin = NonNullable<ReturnType<typeof import('@/lib/supabase-admin').getSupabaseAdmin>>;

async function allUsers(admin: Admin) {
  const users = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    users.push(...data.users);
    if (data.users.length < 1000) return users;
  }
}

const daysLeft = (status: string, org: { subscription_ends_at?: string | null; trial_ends_at?: string | null }) => {
  if (status === 'admin' || status === 'lifetime') return null;
  const end = status === 'active' ? org.subscription_ends_at : status === 'trial' ? org.trial_ends_at : null;
  return end ? Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 86400000)) : 0;
};

// A login belongs to the store it works in, even when it also owns another (empty) store row.
const worksElsewhere = (owner: { organization_id?: string | null } | null, orgId: string) => Boolean(owner?.organization_id && owner.organization_id !== orgId);

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if ('error' in auth) return auth.error;
  try {
    const { admin } = auth;
    if (request.nextUrl.searchParams.get('registrations') === 'recent') {
      const { data, error } = await admin.from('user_profiles').select('created_at')
        .order('created_at', { ascending: false, nullsFirst: false }).limit(51);
      if (error) throw error;
      return NextResponse.json({ registrations: data.map(row => row.created_at).filter(Boolean) },
        { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const [organizationRows, profileRows, settingRows, noteRows, countRows, users] = await Promise.all([
      catalogPages((a, b) => admin.from('organizations').select('*').order('created_at', { ascending: false }).order('id').range(a, b)),
      catalogPages((a, b) => admin.from('user_profiles').select('id,email,full_name,organization_id,role,is_super_admin,is_active').order('created_at').order('id').range(a, b)),
      catalogPages((a, b) => admin.from('organization_settings').select('user_id,organization_id,business_name,org_name,business_phone').order('id').range(a, b)),
      catalogPages((a, b) => admin.from('organization_notes').select('organization_id,notes').order('organization_id').range(a, b)),
      catalogPages<{ organization_id: string; invoices: number; products: number }>((a, b) => admin.rpc('admin_store_counts').order('organization_id').range(a, b)),
      allUsers(admin),
    ]);
    const failure = [organizationRows, profileRows, settingRows, noteRows, countRows].find(result => result.error)?.error;
    if (failure) throw failure;
    const organizations = organizationRows.data, profiles = profileRows.data, settings = settingRows.data;
    const notes = new Map((noteRows.data || []).map(row => [row.organization_id, row.notes]));
    const counts = new Map((countRows.data || []).map(row => [row.organization_id, row]));
    const userMap = new Map(users.map((user) => [user.id, user]));
    const profileMap = new Map((profiles || []).map((profile) => [profile.id, profile]));
    const settingsMap = new Map((settings || []).map((setting) => [setting.organization_id || setting.user_id, setting]));
    const rows = (organizations || []).map((org) => {
      const owner = org.owner_id ? userMap.get(org.owner_id) : undefined;
      const profile = org.owner_id ? profileMap.get(org.owner_id) : undefined;
      const setting = settingsMap.get(org.id) || settingsMap.get(org.owner_id);
      const isSuperAdminOrg = profile?.is_super_admin === true;
      const effectiveStatus = getEffectiveStatus({ ...org, is_super_admin_org: isSuperAdminOrg });
      const staff = (profiles || []).filter(row => row.organization_id === org.id && row.id !== org.owner_id).map(({ id, email, full_name, role, is_active }) => ({ id, email, full_name, role, is_active }));
      return { ...org, admin_notes: notes.get(org.id) || '', is_super_admin_org: isSuperAdminOrg, effective_status: effectiveStatus, staff, organization_name: org.name || setting?.business_name || setting?.org_name || 'Cashly', owner_email: owner?.email || profile?.email || null, owner_name: profile?.full_name || owner?.user_metadata?.full_name || null, phone: setting?.business_phone || null, registered_at: owner?.created_at || org.created_at, last_sign_in_at: owner?.last_sign_in_at || null, staff_count: staff.length, invoice_count: Number(counts.get(org.id)?.invoices || 0), product_count: Number(counts.get(org.id)?.products || 0), days_remaining: daysLeft(effectiveStatus, org) };
    });
    return NextResponse.json({ organizations: rows });
  } catch (error) { return adminError(error); }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if ('error' in auth) return auth.error;
  try {
    const body = await parseJson(request, orgPatchSchema);
    if (!body) return invalidInput();
    const { orgId, action, days, mode = 'add', notes } = body;
    const { admin } = auth;
    const audit = (details: Record<string, unknown>) => logServerAudit(admin, { organizationId: auth.profile.organization_id, user: auth.user, action: `admin_${action}`, entityType: 'organization', entityId: orgId, details: { store: org?.name, ...details } });
    const { data: org, error: lookupError } = await admin.from('organizations').select('*').eq('id', orgId).maybeSingle();
    if (lookupError) throw lookupError;
    if (!org) return NextResponse.json({ error: 'المتجر غير موجود' }, { status: 404 });
    const { data: ownerProfile, error: ownerProfileError } = await admin.from('user_profiles').select('is_super_admin,organization_id').eq('id', org.owner_id).maybeSingle();
    if (ownerProfileError) throw ownerProfileError;
    if (ownerProfile?.is_super_admin) return NextResponse.json({ error: 'لا يمكن تعديل أو إيقاف متجر السوبر أدمن' }, { status: 403 });
    if (worksElsewhere(ownerProfile, orgId) && (action === 'reset_password' || action === 'update_email')) return NextResponse.json({ error: 'صاحب هذا المتجر موظف في متجر آخر. غيّر بياناته من متجره.' }, { status: 409 });
    if (action === 'reset_password') {
      const { password } = body;
      if (!password) return invalidInput();
      const { error: passwordError } = await admin.auth.admin.updateUserById(org.owner_id, { password });
      if (passwordError) throw passwordError;
      await audit({ password_changed: true });
      return NextResponse.json({ organization: org, passwordReset: true });
    }
    if (action === 'update_email') {
      const cleanEmail = body.newEmail;
      if (!cleanEmail) return NextResponse.json({ error: 'أدخل بريداً إلكترونياً صحيحاً' }, { status: 400 });
      const { error: emailError } = await admin.auth.admin.updateUserById(org.owner_id, { email: cleanEmail, email_confirm: true });
      if (emailError) {
        const message = emailError.message.toLowerCase().includes('already') || emailError.message.toLowerCase().includes('exist') ? 'البريد الإلكتروني مستخدم بالفعل لحساب آخر' : friendlyError(emailError, 'تعذر تحديث البريد الإلكتروني');
        return NextResponse.json({ error: message }, { status: emailError.message.toLowerCase().includes('already') || emailError.message.toLowerCase().includes('exist') ? 409 : 400 });
      }
      const { error: profileEmailError } = await admin.from('user_profiles').update({ email: cleanEmail }).eq('id', org.owner_id);
      if (profileEmailError && !/column .*email|schema cache/i.test(profileEmailError.message)) throw profileEmailError;
      await audit({ new_email: cleanEmail });
      return NextResponse.json({ organization: { ...org, owner_email: cleanEmail }, owner_email: cleanEmail, profileSyncError: profileEmailError?.message || null });
    }
    if (action === 'lifetime') { org.subscription_status = 'lifetime'; org.subscription_ends_at = null; org.plan_name = 'اشتراك دائمي'; }
    else if (action === 'suspend') org.subscription_status = 'suspended';
    else if (action !== 'update_notes') {
      if (!days) return NextResponse.json({ error: 'عدد الأيام يجب أن يكون رقماً صحيحاً بين -3660 و3660' }, { status: 400 });
      const safeDays = days;
      if (action !== 'set_days' && safeDays < 1) return NextResponse.json({ error: 'عدد الأيام يجب أن يكون موجباً لهذا الإجراء' }, { status: 400 });
      const column = action === 'extend_trial' ? 'trial_ends_at' : 'subscription_ends_at';
      const current = org[column] && new Date(org[column]).getTime() > Date.now() ? new Date(org[column]) : new Date();
      const target = action === 'set_days' && mode === 'exact' ? new Date(Date.now() + safeDays * 86400000) : new Date(current.getTime() + safeDays * 86400000);
      org[column] = target.toISOString(); org.subscription_status = action === 'extend_trial' ? 'trial' : 'active'; org.plan_name = action === 'extend_trial' ? 'الباقة التجريبية' : 'اشتراك مدفوع';
    }
    if (notes !== undefined) {
      // Kept apart from the store row, which the store's own users can read.
      const { error: notesError } = await admin.from('organization_notes').upsert({ organization_id: orgId, notes, updated_at: new Date().toISOString() });
      if (notesError) throw notesError;
    }
    const { data: updated, error } = await admin.from('organizations').update({ subscription_status: org.subscription_status, trial_ends_at: org.trial_ends_at, subscription_ends_at: org.subscription_ends_at, plan_name: org.plan_name, admin_notes: null }).eq('id', orgId).select('*').single();
    if (error) throw error;
    await audit({ days, mode, status: updated.subscription_status, trial_ends_at: updated.trial_ends_at, subscription_ends_at: updated.subscription_ends_at });
    let settingsSyncError: string | null = null;
    if (updated.owner_id) {
      const { error: settingsError } = await admin.from('organization_settings').update({ organization_id: orgId, subscription_status: updated.subscription_status, trial_ends_at: updated.trial_ends_at, subscription_ends_at: updated.subscription_ends_at, plan_name: updated.plan_name, admin_notes: null }).eq('user_id', updated.owner_id);
      if (settingsError) settingsSyncError = friendlyError(settingsError);
    }
    return NextResponse.json({ organization: { ...updated, admin_notes: notes ?? '', days_remaining: daysLeft(getEffectiveStatus({ ...updated, is_super_admin_org: false }), updated) }, settingsSyncError });
  } catch (error) { return adminError(error); }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if ('error' in auth) return auth.error;
  try {
    const parsed = orgIdSchema.safeParse(new URL(request.url).searchParams.get('orgId'));
    if (!parsed.success) return invalidInput();
    const orgId = parsed.data;
    const { admin, user } = auth;
    const { data: org, error } = await admin.from('organizations').select('id,owner_id').eq('id', orgId).maybeSingle();
    if (error) throw error;
    if (!org) return NextResponse.json({ error: 'المتجر غير موجود' }, { status: 404 });
    if (org.owner_id === user.id) return NextResponse.json({ error: 'لا يمكن للسوبر أدمن حذف متجر حسابه الحالي' }, { status: 403 });
    // All rows go in one transaction (or none). It returns the logins that worked only in this store.
    const { data: members, error: deleteError } = await admin.rpc('admin_delete_store', { p_org: orgId });
    if (deleteError) throw deleteError;
    const memberIds = (members || []) as string[];
    const left: string[] = [];
    for (const memberId of memberIds) {
      const result = await admin.auth.admin.deleteUser(memberId);
      if (result.error && result.error.status !== 404) left.push(memberId);
    }
    // Pictures are only leftovers at this point: a failure here must not report the store as still there.
    for (const [bucket, folder] of [['product-images', orgId], ['company-logos', org.owner_id]] as const) {
      if (!folder || (bucket === 'company-logos' && !memberIds.includes(folder))) continue;
      for (;;) {
        const { data: files } = await admin.storage.from(bucket).list(folder, { limit: 1000 });
        if (!files?.length) break;
        const { data: removed } = await admin.storage.from(bucket).remove(files.map(file => `${folder}/${file.name}`));
        if (!removed?.length) break;
      }
    }
    await logServerAudit(admin, { organizationId: auth.profile.organization_id, user, action: 'admin_delete_organization', entityType: 'organization', entityId: orgId, details: { deleted_users: memberIds.length - left.length, logins_left: left } });
    return NextResponse.json({ deleted: true });
  } catch (error) { return adminError(error); }
}
