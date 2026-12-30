'use client';
import HelpTip from '@/components/HelpTip';

import { Setup } from '@/components/OwnerTools';
import { friendlyError } from '@/lib/friendly-error';
import { imageExtension } from '@/lib/logo-file';
import { ChangeEvent, useEffect, useState } from 'react';
import { Building2, Coins, Image as ImageIcon, Save, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { saveOrganizationSettings } from '@/lib/organization-settings';
import { useOrganization, OrganizationSettings } from '@/components/organization-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CURRENCIES, currencySymbol, strongWeak, suggestedRate, unitsPer } from '@/lib/currency';
import { logAuditEvent } from '@/lib/audit';
import { businessProfile, changedFeatures, storeFeatures } from '@/lib/business-profiles';
import { BusinessTypePicker, FeatureSwitches } from '@/components/BusinessType';

const channels = [{ value: 'online', label: 'متجر إلكتروني' }, { value: 'physical', label: 'محل / معرض فعلي' }, { value: 'both', label: 'الاثنين معاً' }];
const inputClass = 'bg-[#141417] border-white/[0.07] text-slate-100';

export default function SettingsPage() {
  const { organization, organizationId, loading: organizationLoading, refreshOrganization, isOwner } = useOrganization();
  const [settings, setSettings] = useState<OrganizationSettings>(organization);
  const [logo, setLogo] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessageText] = useState(''); const [saved, setSaved] = useState(false);
  const setMessage = (text: string, done = false) => { setMessageText(text); setSaved(done); };
  const [convertTo, setConvertTo] = useState('');
  const [convertRate, setConvertRate] = useState('');
  const [converting, setConverting] = useState(false);
  useEffect(() => setSettings(organization), [organization]);
  const base = organization.default_currency || 'IQD';
  const second = String(settings.secondary_currency || '');
  const features = storeFeatures(settings);
  // A new type starts from its own defaults; an online page also sells online unless told otherwise.
  const pickType = (category: string) => setSettings(current => ({ ...current, business_category: category, features: {}, ...([category, current.business_category].includes('متجر أونلاين') ? { sales_channel: businessProfile(category).channel } : {}) }));
  const pairLabel = (a: string, b: string) => { const [strong, weak] = strongWeak(a, b); return `1 ${currencySymbol(strong)} = كم ${currencySymbol(weak)}؟`; };
  const pickConvert = (code: string) => { setConvertTo(code); setConvertRate(code ? String(code === organization.secondary_currency && organization.exchange_rate ? organization.exchange_rate : suggestedRate(base, code)) : ''); };

  const handleConvert = async () => {
    const rate = Number(convertRate);
    if (!convertTo || !(rate > 0)) { setMessage('اختر العملة واكتب سعر صرف صحيح'); return; }
    const name = CURRENCIES.find(item => item.code === convertTo)?.name || convertTo;
    if (!window.confirm(`سيتم تحويل كل مبالغ المتجر (الأسعار، التكاليف، الصندوق، الديون، الفواتير السابقة) من ${currencySymbol(base)} إلى ${name} بسعر ${convertRate}.\nقد تتقرب بعض المبالغ الصغيرة. هل تريد المتابعة؟`)) return;
    setConverting(true); setMessage('');
    const { error } = await supabase.rpc('convert_store_currency', { p_currency: convertTo, p_factor: unitsPer(convertTo, base, rate), p_rate: rate });
    if (error) setMessage(`تعذر تحويل العملة: ${friendlyError(error)}`);
    else { void logAuditEvent({ action: 'convert_currency', entityType: 'organization', details: { from: base, to: convertTo, rate } }); setMessage(`تم تحويل المتجر إلى ${name}`, true); setConvertTo(''); await refreshOrganization(); }
    setConverting(false);
  };

  const update = (field: keyof OrganizationSettings, value: string | boolean | number) => setSettings((current) => ({ ...current, [field]: value }));
  const handleLogo = (event: ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; if (!file) return; if (!imageExtension(file) || file.size > 5 * 1024 * 1024) { setMessage('اختر صورة PNG أو JPG أو WebP بحجم لا يتجاوز 5 ميغابايت'); return; } setLogo(file); setPreview(URL.createObjectURL(file)); setMessage(''); };

  const handleSave = async () => {
    setSaving(true); setMessage('');
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setMessage('انتهت جلسة الدخول'); setSaving(false); return; }
    let logoUrl = settings.logo_url;
    if (logo) {
      const path = `${user.id}/logo-${Date.now()}.${imageExtension(logo)}`;
      const upload = await supabase.storage.from('company-logos').upload(path, logo, { upsert: true, contentType: logo.type });
      if (upload.error) { setMessage(`تعذر رفع الشعار: ${friendlyError(upload.error)}`); setSaving(false); return; }
      logoUrl = supabase.storage.from('company-logos').getPublicUrl(path).data.publicUrl;
    }
    // Always the store owner's row: a manager's own copy would never reach the other devices.
    const ownerId = String(organization.owner_id || organization.user_id || user.id);
    const text = (value: unknown) => String(value ?? '').trim();
    const payload = { user_id: ownerId, business_name: text(settings.business_name), org_name: text(settings.business_name), logo_url: logoUrl, sales_channel: settings.sales_channel, business_category: settings.business_category, features: changedFeatures(settings.business_category, features), business_phone: text(settings.business_phone), business_address: text(settings.business_address), address: text(settings.business_address), secondary_currency: second && second !== base ? second : null, exchange_rate: second && Number(settings.exchange_rate) > 0 ? Number(settings.exchange_rate) : null, sells_by_weight: !!settings.sells_by_weight, scale_value: settings.scale_value === 'price' ? 'price' : 'weight' };
    if (payload.secondary_currency && !payload.exchange_rate) { setMessage('اكتب سعر صرف العملة الثانية'); setSaving(false); return; }
    const { error, ...result } = await saveOrganizationSettings(ownerId, payload);
    if (error || !('data' in result && result.data)) setMessage(`تعذر حفظ الإعدادات: ${friendlyError(error, 'ليس لديك صلاحية تعديل إعدادات المتجر')}`); else { setMessage('تم حفظ بيانات المشروع بنجاح', true); setLogo(null); await refreshOrganization(); }
    setSaving(false);
  };

  if (organizationLoading) return <div className="p-8 text-slate-100">جاري تحميل بيانات المشروع...</div>;
  return <div className="mx-auto max-w-4xl space-y-8 p-4 md:p-8" dir="rtl">
    <div className="border-b border-white/[0.07] pb-6"><h1 className="text-2xl font-bold text-slate-100">إعدادات المشروع</h1><p className="mt-1 text-sm text-slate-400">حدّث هوية مشروعك وبياناتها التي تظهر في النظام والفواتير.</p></div>
    {isOwner && organizationId && <div className="rounded-xl border border-white/10 bg-[#141417] p-4">
      <div className="mb-2 flex items-center font-bold">إعدادات البيع<HelpTip title="إعدادات البيع">اختر المخزن الذي تُخصم منه البضاعة والصندوق الذي يستلم النقد للفواتير الجديدة. إذا كان للجهاز أو الوردية صندوق محدد، تُستخدم إعداداته أولاً.</HelpTip></div>
      <Setup key={organizationId+organization.default_currency} store={organizationId} base={organization.default_currency || 'IQD'} />
    </div>}
    <Card className="rounded-xl border border-white/[0.07] bg-[#141417] text-slate-100 shadow-md"><CardHeader className="border-b border-white/[0.07]"><CardTitle className="flex items-center gap-2 text-slate-100"><Building2 className="h-5 w-5 text-emerald-400" /> معلومات المشروع</CardTitle></CardHeader><CardContent className="space-y-6 p-6">
      <div className="grid gap-6 md:grid-cols-[180px_1fr]"><div><Label className="mb-2 block text-slate-400">شعار المشروع</Label><label className="flex h-40 cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-slate-600 bg-[#141417] p-3 text-center"><input type="file" accept="image/png,image/jpeg,image/webp" aria-label="شعار المشروع" onChange={handleLogo} className="sr-only" />{preview || settings.logo_url ? <img src={preview || settings.logo_url} alt="شعار المشروع" className="h-24 w-24 rounded-xl object-cover" /> : <ImageIcon className="h-10 w-10 text-emerald-400" />}<span className="mt-2 flex items-center gap-1 text-xs text-slate-400"><Upload className="h-3 w-3" /> تغيير الشعار</span></label></div><div className="grid gap-5 sm:grid-cols-2"><div className="space-y-2 sm:col-span-2"><Label className="text-slate-400">اسم المشروع / البراند</Label><Input aria-label="اسم المشروع / البراند" value={settings.business_name} onChange={(e) => update('business_name', e.target.value)} className={inputClass} /></div><div className="space-y-2"><Label className="text-slate-400">نوع البيع</Label><select aria-label="نوع البيع" value={settings.sales_channel} onChange={(e) => update('sales_channel', e.target.value)} className={`${inputClass} w-full rounded-md px-3 py-2`}>{channels.map((channel) => <option key={channel.value} value={channel.value}>{channel.label}</option>)}</select></div></div></div>
      <div className="grid gap-5 sm:grid-cols-2"><div className="space-y-2"><Label className="text-slate-400">هاتف المشروع</Label><Input aria-label="هاتف المشروع" value={settings.business_phone} onChange={(e) => update('business_phone', e.target.value)} className={inputClass} /></div><div className="space-y-2"><Label className="text-slate-400">العملة الأساسية للنظام</Label><div className={`${inputClass} rounded-md border px-3 py-2`}>{CURRENCIES.find(item => item.code === base)?.name || base} ({currencySymbol(base)})</div></div><div className="space-y-2 sm:col-span-2"><Label className="text-slate-400">عنوان المشروع</Label><Input aria-label="عنوان المشروع" value={settings.business_address} onChange={(e) => update('business_address', e.target.value)} className={inputClass} /></div></div>
      <div className="rounded-2xl border border-white/[0.07] bg-[#18181B] p-5"><Label className="text-sm font-bold text-slate-100">العملة الثانية للبيع</Label><p className="mt-1 text-xs text-slate-400">تظهر بنقطة البيع: الكاشير يختارها ويستلم المبلغ بيها، والنظام يحوّله تلقائياً للعملة الأساسية بالصندوق والفاتورة.</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><select aria-label="العملة الثانية" value={second} onChange={(e) => { const code = e.target.value; setSettings(current => ({ ...current, secondary_currency: code, exchange_rate: code ? (code === organization.secondary_currency ? organization.exchange_rate : suggestedRate(base, code)) : null })); }} className={`${inputClass} w-full rounded-md px-3 py-2`}><option value="">بدون عملة ثانية</option>{CURRENCIES.filter(item => item.code !== base).map(item => <option key={item.code} value={item.code}>{item.name} {item.symbol}</option>)}</select>{second && <div className="space-y-1"><Label className="text-xs text-slate-300">سعر الصرف: {pairLabel(base, second)}</Label><Input type="number" min="0" step="any" aria-label="سعر الصرف" value={String(settings.exchange_rate ?? '')} onChange={(e) => update('exchange_rate', Number(e.target.value))} className={inputClass} /></div>}</div></div>
      <div className="space-y-4 rounded-2xl border border-white/[0.07] bg-[#141417] p-5"><div><h3 className="text-sm font-bold text-slate-100">نوع الشغل</h3><p className="mt-1 text-xs leading-5 text-slate-400">يغيّر شكل نقطة البيع والقوائم والكلمات حسب شغلك. بياناتك ومبيعاتك ما تتأثر.</p></div><BusinessTypePicker value={settings.business_category} onChange={pickType} /><div className="border-t border-white/[0.07] pt-4"><FeatureSwitches value={features} onChange={(next) => setSettings((current) => ({ ...current, features: next }))} /></div></div>
      <div className="rounded-2xl border border-white/[0.07] bg-[#18181B] p-5"><label className="flex cursor-pointer items-start justify-between gap-4"><span><span className="text-sm font-bold text-slate-100">البيع بالوزن</span><span className="mt-1 block text-xs leading-5 text-slate-400">للمحلات اللي تبيع بالكيلو: جبن، فواكه، مكسرات. بعد التفعيل يطلع بصفحة المنتج خيار «يُباع بالوزن»، ونقطة البيع تقبل كيلوات وغرامات وتقرأ ملصق الميزان. إذا تبيع بالقطعة خلّيه مطفي.</span></span><input type="checkbox" role="switch" aria-label="البيع بالوزن" checked={!!settings.sells_by_weight} onChange={(e) => update('sells_by_weight', e.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-[#F97316]" /></label>{!!settings.sells_by_weight && <div className="mt-4 max-w-sm space-y-1"><Label className="text-xs text-slate-300">ملصق الميزان (باركود يبدأ بـ 2) مكتوب بيه</Label><select aria-label="ملصق الميزان" value={settings.scale_value === 'price' ? 'price' : 'weight'} onChange={(e) => update('scale_value', e.target.value)} className={`${inputClass} w-full rounded-md px-3 py-2`}><option value="weight">الوزن بالغرام (الأكثر شيوعاً)</option><option value="price">السعر الإجمالي</option></select><p className="text-xs leading-5 text-slate-400">اكتب رقم الصنف المبرمج بالميزان بحقل الباركود مال المنتج، والنظام يقرأ الوزن من الملصق.</p></div>}</div>
      {message && <p role={saved ? 'status' : 'alert'} className={`rounded-xl p-3 text-sm ${saved ? 'bg-emerald-500/10 text-emerald-200' : 'bg-rose-500/15 text-rose-300'}`}>{message}</p>}<Button onClick={handleSave} disabled={saving} className="w-full bg-emerald-600 font-bold hover:bg-emerald-500 sm:w-auto"><Save className="ml-2 h-4 w-4" />{saving ? 'جاري الحفظ...' : 'حفظ بيانات المشروع'}</Button>
    </CardContent></Card>
    {isOwner && <Card className="rounded-xl border border-white/[0.07] bg-[#141417] text-slate-100 shadow-md"><CardHeader className="border-b border-white/[0.07]"><CardTitle className="flex items-center gap-2 text-slate-100"><Coins className="h-5 w-5 text-[var(--accent)]" /> تحويل العملة الأساسية</CardTitle></CardHeader><CardContent className="space-y-4 p-6">
      <p className="text-sm text-slate-400">يحوّل كل مبالغ المتجر للعملة الجديدة: أسعار المنتجات والتكاليف، رصيد الصندوق، ديون الزبائن والموردين، والفواتير والسندات السابقة. العملة الحالية تصير هي العملة الثانية تلقائياً.</p>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"><div className="space-y-1"><Label className="text-xs text-slate-300">العملة الجديدة</Label><select aria-label="العملة الجديدة" value={convertTo} onChange={(e) => pickConvert(e.target.value)} className={`${inputClass} w-full rounded-md px-3 py-2`}><option value="">اختر العملة</option>{CURRENCIES.filter(item => item.code !== base).map(item => <option key={item.code} value={item.code}>{item.name} {item.symbol}</option>)}</select></div>{convertTo && <div className="space-y-1"><Label className="text-xs text-slate-300">سعر الصرف: {pairLabel(base, convertTo)}</Label><Input type="number" min="0" step="any" aria-label="سعر التحويل" value={convertRate} onChange={(e) => setConvertRate(e.target.value)} className={inputClass} /></div>}<Button onClick={handleConvert} disabled={!convertTo || converting} className="bg-[var(--accent)] font-bold text-white hover:opacity-90">{converting ? 'جاري التحويل...' : 'تحويل المتجر'}</Button></div>
    </CardContent></Card>}
  </div>;
}
