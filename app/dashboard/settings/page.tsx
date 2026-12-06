'use client';

import { friendlyError } from '@/lib/friendly-error';
import { ChangeEvent, useEffect, useState } from 'react';
import { Building2, Image as ImageIcon, Save, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { saveOrganizationSettings } from '@/lib/organization-settings';
import { useOrganization, OrganizationSettings } from '@/components/organization-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

const channels = [{ value: 'online', label: 'متجر إلكتروني' }, { value: 'physical', label: 'محل / معرض فعلي' }, { value: 'both', label: 'الاثنين معاً' }];
const categories = ['إلكترونيات', 'أزياء', 'مواد غذائية', 'صيدلية', 'قطع غيار', 'أخرى'];
const inputClass = 'bg-[#141417] border-white/[0.07] text-slate-100';

export default function SettingsPage() {
  const { organization, loading: organizationLoading, refreshOrganization } = useOrganization();
  const [settings, setSettings] = useState<OrganizationSettings>(organization);
  const [logo, setLogo] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => setSettings(organization), [organization]);

  const update = (field: keyof OrganizationSettings, value: string | boolean | number) => setSettings((current) => ({ ...current, [field]: value }));
  const handleLogo = (event: ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; if (!file || !file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) { setMessage('اختر صورة صالحة بحجم لا يتجاوز 5 ميغابايت'); return; } setLogo(file); setPreview(URL.createObjectURL(file)); setMessage(''); };

  const handleSave = async () => {
    setSaving(true); setMessage('');
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setMessage('انتهت جلسة الدخول'); setSaving(false); return; }
    let logoUrl = settings.logo_url;
    if (logo) {
      const extension = logo.name.split('.').pop()?.toLowerCase() || 'png';
      const path = `${user.id}/logo-${Date.now()}.${extension}`;
      const upload = await supabase.storage.from('company-logos').upload(path, logo, { upsert: true, contentType: logo.type });
      if (upload.error) { setMessage(`تعذر رفع الشعار: ${friendlyError(upload.error)}`); setSaving(false); return; }
      logoUrl = supabase.storage.from('company-logos').getPublicUrl(path).data.publicUrl;
    }
    const payload = { user_id: user.id, business_name: settings.business_name.trim(), org_name: settings.business_name.trim(), logo_url: logoUrl, sales_channel: settings.sales_channel, business_category: settings.business_category, business_phone: settings.business_phone.trim(), business_address: settings.business_address.trim(), address: settings.business_address.trim(), default_currency: settings.default_currency, supports_usd_pricing: Boolean(settings.supports_usd_pricing), usd_exchange_rate: Math.max(1, Number(settings.usd_exchange_rate) || 1500) };
    const { error } = await saveOrganizationSettings(user.id, payload);
    if (error) setMessage(`تعذر حفظ الإعدادات: ${friendlyError(error)}`); else { setMessage('تم حفظ بيانات المشروع بنجاح'); setLogo(null); await refreshOrganization(); }
    setSaving(false);
  };

  if (organizationLoading) return <div className="p-8 text-slate-100">جاري تحميل بيانات المشروع...</div>;
  return <div className="mx-auto max-w-4xl space-y-8 p-4 md:p-8" dir="rtl">
    <div className="border-b border-white/[0.07] pb-6"><h1 className="text-2xl font-bold text-slate-100">إعدادات المشروع</h1><p className="mt-1 text-sm text-slate-400">حدّث هوية مشروعك وبياناتها التي تظهر في النظام والفواتير.</p></div>
    <Card className="rounded-xl border border-white/[0.07] bg-[#141417] text-slate-100 shadow-md"><CardHeader className="border-b border-white/[0.07]"><CardTitle className="flex items-center gap-2 text-slate-100"><Building2 className="h-5 w-5 text-emerald-400" /> معلومات المشروع</CardTitle></CardHeader><CardContent className="space-y-6 p-6">
      <div className="grid gap-6 md:grid-cols-[180px_1fr]"><div><Label className="mb-2 block text-slate-400">شعار المشروع</Label><label className="flex h-40 cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-slate-600 bg-[#141417] p-3 text-center"><input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleLogo} className="hidden" />{preview || settings.logo_url ? <img src={preview || settings.logo_url} alt="شعار المشروع" className="h-24 w-24 rounded-xl object-cover" /> : <ImageIcon className="h-10 w-10 text-emerald-400" />}<span className="mt-2 flex items-center gap-1 text-xs text-slate-400"><Upload className="h-3 w-3" /> تغيير الشعار</span></label></div><div className="grid gap-5 sm:grid-cols-2"><div className="space-y-2 sm:col-span-2"><Label className="text-slate-400">اسم المشروع / البراند</Label><Input value={settings.business_name} onChange={(e) => update('business_name', e.target.value)} className={inputClass} /></div><div className="space-y-2"><Label className="text-slate-400">نوع البيع</Label><select value={settings.sales_channel} onChange={(e) => update('sales_channel', e.target.value)} className={`${inputClass} w-full rounded-md px-3 py-2`}>{channels.map((channel) => <option key={channel.value} value={channel.value}>{channel.label}</option>)}</select></div><div className="space-y-2"><Label className="text-slate-400">مجال العمل</Label><select value={settings.business_category} onChange={(e) => update('business_category', e.target.value)} className={`${inputClass} w-full rounded-md px-3 py-2`}><option value="">اختر المجال</option>{categories.map((category) => <option key={category} value={category}>{category}</option>)}</select></div></div></div>
      <div className="grid gap-5 sm:grid-cols-2"><div className="space-y-2"><Label className="text-slate-400">هاتف المشروع</Label><Input value={settings.business_phone} onChange={(e) => update('business_phone', e.target.value)} className={inputClass} /></div><div className="space-y-2"><Label className="text-slate-400">العملة الأساسية للنظام</Label><select value={settings.default_currency} onChange={(e) => update('default_currency', e.target.value)} className={inputClass + " w-full rounded-md px-3 py-2"}><option value="IQD">الدينار العراقي د.ع</option><option value="USD">الدولار الأمريكي $</option></select></div><div className="space-y-2 sm:col-span-2"><Label className="text-slate-400">عنوان المشروع</Label><Input value={settings.business_address} onChange={(e) => update('business_address', e.target.value)} className={inputClass} /></div></div>
      <div className="rounded-2xl border border-white/[0.07] bg-[#18181B] p-5 sm:col-span-2"><div className="flex items-start gap-3"><input id="supports-usd-pricing" type="checkbox" checked={Boolean(settings.supports_usd_pricing)} onChange={(e) => update('supports_usd_pricing', e.target.checked)} className="mt-1 h-4 w-4 accent-emerald-600" /><div className="flex-1"><Label htmlFor="supports-usd-pricing" className="cursor-pointer text-sm font-bold text-slate-100">دعم تسعير المنتجات بالدولار مع تحويل تلقائي عند البيع</Label><p className="mt-1 text-xs text-slate-400">فعّل الخيار لإظهار عملة الدفع في نقطة البيع وتحويلها تلقائياً إلى العملة الأساسية وتسجيلها في الفاتورة والصندوق.</p>{Boolean(settings.supports_usd_pricing) && <div className="mt-4 max-w-xs space-y-2"><Label className="text-xs text-slate-300">سعر الصرف (دينار لكل دولار)</Label><Input type="number" min="1" step="1" value={String(settings.usd_exchange_rate ?? 1500)} onChange={(e) => update('usd_exchange_rate', Number(e.target.value) || 1500)} className={inputClass} /></div>}</div></div></div>
      {message && <p className="rounded-xl bg-emerald-500/10 p-3 text-sm text-emerald-200">{message}</p>}<Button onClick={handleSave} disabled={saving} className="w-full bg-emerald-600 font-bold hover:bg-emerald-500 sm:w-auto"><Save className="ml-2 h-4 w-4" />{saving ? 'جاري الحفظ...' : 'حفظ بيانات المشروع'}</Button>
    </CardContent></Card>
  </div>;
}
