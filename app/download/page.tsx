import Link from 'next/link';
import { ArrowRight, Download, MonitorDown } from 'lucide-react';
import { WebShortcutButton } from '@/components/pwa/InstallButton';

export const metadata = { title: 'تحميل كاشلي لنظام ويندوز | Cashly', robots: { index: false } };

const setup = 'https://github.com/Abdullah-laith/Cashly-ERP/releases/download/windows-0.11.1-rc8/Cashly-Setup-0.11.1-RC8.exe';
const sha256 = '8d61355cf25487367e1dfaeda58af0fb3c59e7316f1d90b7390316ce5b4cf907';

export default function DownloadPage() {
  return (
    <main className="landing-page download-page">
      <nav className="landing-nav">
        <div className="landing-container nav-inner">
          <Link href="/dashboard" className="landing-brand"><img src="/brand/cashly-icon.png" width="36" height="36" alt="" />Cashly</Link>
          <Link href="/dashboard" className="button button-quiet"><ArrowRight /> لوحة التحكم</Link>
        </div>
      </nav>
      <section className="download-card glass-card">
        <div className="download-heading">
          <MonitorDown size={32} aria-hidden />
          <span>نسخة تجريبية</span>
        </div>
        <h1>كاشلي لنظام ويندوز</h1>
        <p>استخدم حساب متجرك على الكمبيوتر. إذا انقطع الإنترنت مؤقتاً، تقدر تكمل البيع النقدي وتتزامن الفواتير عند رجوع الاتصال.</p>
        <div className="download-spec" dir="ltr">Windows 10 / 11 · x64 · 0.11.1 RC8 · EXE · 5.3 MB</div>
        <a className="button button-primary full" href={setup}>
          <Download /> تحميل مُثبّت ويندوز
        </a>
        <p className="download-warning">قد يعرض Windows SmartScreen تحذيراً لأن هذه النسخة التجريبية غير موقّعة بشهادة ناشر. إذا ظهر تحذير، يمكنك متابعة العمل من <Link href="/dashboard">المتصفح</Link>.</p>
        <WebShortcutButton />
        <h2>بعد التحميل</h2>
        <ol>
          <li>إذا كانت لديك نسخة سابقة، احفظ عملك وانتظر اكتمال المزامنة ثم أغلقها.</li>
          <li>افتح <bdi>Cashly-Setup-0.11.1-RC8.exe</bdi> واتبع خطوات التثبيت. لا تحتاج إلى فكّ الضغط.</li>
          <li>افتح <bdi>Cashly Store</bdi> وسجّل دخولك بحساب متجرك وأنت متصل بالإنترنت.</li>
        </ol>
        <details>
          <summary>بصمة ملف التحميل SHA-256</summary>
          <code dir="ltr">{sha256}</code>
          <a href={setup + '.sha256'}>تحميل ملف البصمة</a>
        </details>
      </section>
    </main>
  );
}
