'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft, BarChart3, Boxes, Check, ChevronDown, ChevronUp, CircleDollarSign,
  FileDown, MonitorDown, Menu, MessageCircle, Package, Receipt, RotateCcw,
  ShieldCheck, Smartphone, Truck, Users, WalletCards, X,
} from 'lucide-react';
import { Icon3D } from '@/components/ui/Icon3D';
import { InstagramIcon } from '@/components/ui/InstagramIcon';
import { getWhatsAppUrl, INSTAGRAM_URL } from '@/lib/support';
import { soundEngine } from '@/lib/sound-engine';
import { supabase } from '@/lib/supabase';

const numberFormat = new Intl.NumberFormat('en-US');

type PreviewMode = 'pos' | 'inventory' | 'returns';

const features = [
  { icon: Receipt, tone: 'orange' as const, title: 'نقطة بيع سريعة مع واتساب و PDF', text: 'أصدر فاتورة خلال ثوانٍ، طبّق الخصم بالمبلغ أو النسبة، واطبعها بشعار متجرك وأرسلها مباشرة إلى واتساب.' },
  { icon: Boxes, tone: 'blue' as const, title: 'مخازن متعددة وتحويل بضغطة', text: 'أضف فروعك ومخازنك، حوّل البضاعة بينها بسهولة، وامنع البيع بالسالب تلقائياً قبل أن يتحول إلى خسارة.' },
  { icon: RotateCcw, tone: 'rose' as const, title: 'طلبات راجعة بدون فوضى', text: 'سجّل سبب عدم الاستلام، أعد الكميات للمخزن تلقائياً، واستبعد المرتجع من أرباحك بدقة.' },
  { icon: BarChart3, tone: 'emerald' as const, title: 'تقارير لحظية تفهمها بسرعة', text: 'تابع مبيعات اليوم والأمس والشهر أو أي فترة تختارها، ثم صدّر التقرير إلى Excel أو PDF فوراً.' },
  { icon: ShieldCheck, tone: 'violet' as const, title: 'صلاحيات كاشير وسجل حركات', text: 'امنح موظفيك حسابات بيع آمنة من دون كشف الأرباح والتكلفة، وتابع كل حركة بالوقت والتاريخ.' },
  { icon: Users, tone: 'amber' as const, title: 'عملاء وموردون وديون منظمة', text: 'فرّق بين زبون الأونلاين وزائر المحل وتابع المشتريات والمستحقات الآجلة بعيداً عن الدفاتر.' },
];

const trustItems = [
  [CircleDollarSign, 'orange', 'دعم كامل للدينار العراقي'],
  [Smartphone, 'blue', 'يعمل على الموبايل واللابتوب'],
  [FileDown, 'emerald', 'فواتير PDF بشعارك وختمك'],
  [ShieldCheck, 'violet', 'حماية فورية لبياناتك'],
] as const;

const steps = [
  [1, WalletCards, 'أنشئ حسابك', 'ارفع شعار متجرك واختر إعداداتك الأساسية.'],
  [2, Package, 'أضف منتجاتك ومخازنك', 'أدخل الأصناف والكميات، أو ابدأ بمخزن واحد.'],
  [3, Truck, 'ابدأ البيع فوراً', 'أصدر الفواتير وتابع كل حركة من لوحة واحدة.'],
] as const;

const faqs = [
  ['هل يعمل Cashly على الموبايل والآيفون؟', 'نعم. Cashly يعمل من المتصفح على الموبايل والآيفون واللابتوب، وتبقى بياناتك متزامنة في كل أجهزتك.'],
  ['هل أحتاج طابعة خاصة لطباعة PDF؟', 'لا. يمكنك حفظ الفاتورة PDF أو إرسالها إلى واتساب، وعند الحاجة تطبعها على أي طابعة A4 متوفرة لديك.'],
  ['هل بياناتي وأرباحي محمية من الكاشير؟', 'نعم. الصلاحيات تفصل بين البيع والتقارير والأرباح والتكلفة، وسجل الحركات يوضح من فعل كل شيء ومتى.'],
  ['ماذا يحدث بعد انتهاء الأيام السبعة المجانية؟', 'تجربتك تستمر كاملة لمدة 7 أيام. بعدها تختار الباقة الاحترافية للاستمرار، وتبقى بياناتك محفوظة وآمنة.'],
  ['هل يدعم متاجر الأونلاين والمحلات معاً؟', 'نعم. صنّف العملاء حسب القناة، وأدر مبيعات المحل وطلبات الأونلاين والمخزون من لوحة واحدة.'],
];

function tap() { soundEngine.playTap(); }
function toggle() { soundEngine.playToggle(); }

function DashboardPreview({ mode }: { mode: PreviewMode }) {
  const content = {
    pos: { title: 'نقطة البيع', number: '1,284,500', label: 'مبيعات اليوم', accent: 'orange', rows: [['فاتورة #1048', '275,000 د.ع'], ['فاتورة #1047', '98,500 د.ع'], ['فاتورة #1046', '420,000 د.ع']] },
    inventory: { title: 'المخازن', number: '2,486', label: 'قطعة متوفرة', accent: 'blue', rows: [['مخزن الكرادة', '1,240 قطعة'], ['مخزن المنصور', '886 قطعة'], ['قيد التحويل', '360 قطعة']] },
    returns: { title: 'الطلبات الراجعة', number: '12', label: 'هذا الشهر', accent: 'rose', rows: [['طلب #7204', 'لم يُستلم'], ['طلب #7198', 'عنوان غير واضح'], ['طلب #7182', 'استبدال مقاس']] },
  }[mode];

  return (
    <div className="cashly-preview-shell">
      <div className="preview-window">
        <div className="preview-window-bar"><span /><span /><span /><b>cashlyiq.com</b></div>
        <div className="preview-inner" dir="rtl">
          <div className="preview-mini-nav"><div className="preview-mini-brand"><span>ك</span><strong>Cashly</strong></div><div className="preview-mini-links"><i /><i /><i /><i /></div></div>
          <div className="preview-heading"><div><small>نظرة سريعة</small><h3>{content.title}</h3></div><span className={`preview-live ${content.accent}`}><span /> مباشر</span></div>
          <div className="preview-metrics"><div className={`preview-metric ${content.accent}`}><small>{content.label}</small><strong>{content.number}</strong><em>د.ع</em><div className="preview-spark"><span /><span /><span /><span /><span /><span /></div></div><div className="preview-metric"><small>عدد الفواتير</small><strong>48</strong><em>فاتورة</em><div className="preview-bars"><span /><span /><span /><span /><span /></div></div></div>
          <div className="preview-chart"><div className="preview-chart-head"><small>حركة اليوم</small><b>+18.4%</b></div><svg viewBox="0 0 400 100" role="img" aria-label="مخطط المبيعات"><path d="M0 82 C35 74, 43 78, 74 55 S120 65, 150 45 S192 58, 220 29 S278 51, 305 24 S350 38, 400 8" fill="none" stroke="#f97316" strokeWidth="4" strokeLinecap="round" /><path d="M0 82 C35 74, 43 78, 74 55 S120 65, 150 45 S192 58, 220 29 S278 51, 305 24 S350 38, 400 8 V100 H0Z" fill="url(#previewFill)" opacity=".14" /><defs><linearGradient id="previewFill" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#f97316" /><stop offset="1" stopColor="#fff" /></linearGradient></defs></svg></div>
          <div className="preview-activity"><small>آخر النشاطات</small>{content.rows.map(([label, amount]) => <div key={label}><span className={`activity-dot ${content.accent}`} /><b>{label}</b><em>{amount}</em></div>)}</div>
        </div>
      </div>
      <div className="float-note note-one"><span className="note-check"><Check /></span><div><b>تم إصدار الفاتورة</b><small>وإرسالها واتساب ✓</small></div></div>
      <div className="float-note note-two"><span className="note-icon"><Package /></span><div><b>مخزن الكرادة</b><small>تم تحديث الجرد تلقائياً</small></div></div>
    </div>
  );
}

export default function HomePage() {
  const [user, setUser] = useState<{ id: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('pos');
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  useEffect(() => { supabase.auth.getUser().then(({ data }) => setUser(data.user ? { id: data.user.id } : null)); }, []);
  const previewTabs = useMemo(() => ([['pos', 'نقطة البيع'], ['inventory', 'المخازن'], ['returns', 'الطلبات الراجعة']] as const), []);

  return (
    <main className="landing-page" dir="rtl">
      <nav className="landing-nav" aria-label="التنقل الرئيسي" onKeyDown={e => {
        if (e.key === 'Escape' && menuOpen) {
          setMenuOpen(false);
          e.currentTarget.querySelector<HTMLButtonElement>('.mobile-menu')?.focus();
        }
      }}>
        <div className="landing-container nav-inner">
          <Link href="/" className="landing-brand" onClick={tap}><img src="/brand/cashly-icon.png" alt="" className="h-9 w-9" /><span>Cashly</span><small>كاشلي</small></Link>
          <div id="site-links" className={`landing-nav-links ${menuOpen ? 'is-open' : ''}`}>
            <a href="#features" onClick={() => setMenuOpen(false)}>المميزات</a>
            <a href="#how-it-works" onClick={() => setMenuOpen(false)}>كيف يعمل</a>
            <a href="#faq" onClick={() => setMenuOpen(false)}>الأسئلة الشائعة</a>
            <Link href="/download" onClick={tap}>تحميل ويندوز</Link>
            {!user && <Link className="menu-signup" href="/signup" onClick={tap}>إنشاء حساب جديد</Link>}
          </div>
          <div className="landing-nav-actions">
            {user ? (
              <Link href="/dashboard" className="button button-primary" onClick={tap}>لوحة التحكم <ArrowLeft /></Link>
            ) : (
              <>
                <Link href="/login" className="button button-quiet nav-login" onClick={tap}>تسجيل الدخول</Link>
                <Link href="/signup" className="button button-primary nav-signup" onClick={tap}>ابدأ مجاناً</Link>
              </>
            )}
            <button aria-label={menuOpen ? 'إغلاق القائمة' : 'فتح القائمة'} aria-expanded={menuOpen} aria-controls="site-links"
              className="mobile-menu" onClick={() => { toggle(); setMenuOpen(!menuOpen); }}>
              {menuOpen ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </nav>

      <section className="hero-section">
        <div className="landing-container hero-grid">
          <div className="hero-copy">
            <div className="hero-badge"><span /> للمتاجر العراقية <b>•</b> بالدينار العراقي</div>
            <h1>مبيعاتك ومخزونك<mark>في مكان واحد</mark></h1>
            <p>أصدر الفواتير، تابع ديون الزبائن واعرف ربحك اليومي من الموبايل أو الكمبيوتر.</p>
            <div className="hero-actions">
              <Link href={user ? '/dashboard' : '/signup'} className="button button-primary hero-button" onClick={tap}>
                {user ? 'افتح لوحة التحكم' : 'جرّب مجاناً لمدة 7 أيام'} <ArrowLeft />
              </Link>
              <Link href="/download" className="button button-outline" onClick={tap}><MonitorDown /> تحميل تطبيق ويندوز</Link>
            </div>
            {!user && <small className="hero-note"><ShieldCheck /> بدون بطاقة ائتمان</small>}
          </div>
          <div className="hero-visual">
            <DashboardPreview mode={previewMode} />
            <div className="preview-tabs">
              {previewTabs.map(([key, label]) => (
                <button key={key} aria-pressed={previewMode === key} className={previewMode === key ? 'active' : ''}
                  onClick={() => { toggle(); setPreviewMode(key); }}>{label}</button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="trust-strip"><div className="landing-container trust-grid">{trustItems.map(([TrustIcon, tone, text]) => <div className="trust-item" key={text}><Icon3D icon={TrustIcon} tone={tone} size="sm" /><span>{text}</span></div>)}</div></section>

      <section id="features" className="section landing-container"><div className="section-heading"><span className="section-kicker">كل أدواتك في مكان واحد</span><h2>نظام يرتّب يومك، <em>ويحمي ربحك.</em></h2><p>صُمّم Cashly حول التفاصيل التي يعرفها التاجر العراقي: حركة المخزن، سرعة الكاشير، ودقة كل دينار.</p></div><div className="feature-grid">{features.map((feature) => <article className="feature-card card-3d" key={feature.title}><Icon3D icon={feature.icon} tone={feature.tone} size="lg" /><h3>{feature.title}</h3><p>{feature.text}</p><a href="#pricing">اكتشف المزيد <ArrowLeft /></a></article>)}</div></section>

      <section id="how-it-works" className="section steps-section"><div className="landing-container"><div className="section-heading"><span className="section-kicker">تبدأ قبل أن يبرد استكان الشاي</span><h2>ثلاث خطوات وتبدأ البيع</h2><p>لا تحتاج دورة طويلة ولا فريق تقني. جهّز متجرك وابدأ من أول يوم.</p></div><div className="steps-grid">{steps.map(([number, StepIcon, title, text], index) => <div className="step-item" key={number}><div className="step-number"><span>0{number}</span><Icon3D icon={StepIcon} tone={index === 1 ? 'blue' : index === 2 ? 'emerald' : 'orange'} size="lg" /></div><h3>{title}</h3><p>{text}</p></div>)}</div></div></section>


      <section id="faq" className="section faq-section"><div className="landing-container faq-grid"><div className="section-heading faq-heading"><span className="section-kicker">أسئلة قبل البداية</span><h2>كل ما تريد معرفته قبل أول فاتورة.</h2><p>إذا بقي سؤال، فريقنا جاهز يساعدك باللهجة التي تريحك.</p><Link href="/signup" className="text-link" onClick={tap}>ابدأ تجربتك الآن <ArrowLeft /></Link></div><div className="faq-list">{faqs.map(([question, answer], index) => <div className={`faq-item ${openFaq === index ? 'open' : ''}`} key={question}><button onClick={() => { toggle(); setOpenFaq(openFaq === index ? null : index); }}><span>{question}</span>{openFaq === index ? <ChevronUp /> : <ChevronDown />}</button><div className="faq-answer"><p>{answer}</p></div></div>)}</div></div></section>

      <section className="final-cta">
        <div className="landing-container final-cta-inner">
          <div><h2>جاهز تبدأ مع كاشلي؟</h2><p>جرّب إدارة متجرك مجاناً لمدة 7 أيام.</p></div>
          <Link href={user ? '/dashboard' : '/signup'} className="button button-primary" onClick={tap}>
            {user ? 'لوحة التحكم' : 'أنشئ حساب متجرك'} <ArrowLeft />
          </Link>
        </div>
      </section>
      <footer className="landing-footer"><div className="landing-container footer-inner"><Link href="/" className="landing-brand" onClick={tap}><img src="/brand/cashly-icon.png" alt="" className="h-9 w-9" /><span>Cashly</span><small>كاشلي</small></Link><p>© 2026 Cashly. نظامك التجاري، أوضح وأسرع.</p><div><Link href="/login">تسجيل الدخول</Link><Link href="/signup">إنشاء حساب</Link><Link href="/download">تحميل ويندوز</Link><a href={getWhatsAppUrl('مرحباً، أريد الاستفسار عن نظام Cashly.')} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5"><MessageCircle className="h-4 w-4" />واتساب</a><a href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5"><InstagramIcon className="h-4 w-4" />إنستغرام</a></div></div></footer>
    </main>
  );
}
