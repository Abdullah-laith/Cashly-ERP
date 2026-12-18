import Link from 'next/link';
import { ArrowRight, Download, MonitorDown } from 'lucide-react';

export const metadata = { title: 'تحميل كاشلي لنظام ويندوز | Cashly' };

const release = 'https://github.com/Abdullah-laith/Cashly-ERP/releases/download/windows-0.11.1-rc7';
const archive = 'Cashly-Windows-x64-RC7.zip';
const sha256 = '8815f1b6f80d052bcad52ec9a72384daf6be21f43e4d4d25131834807a25a2ba';

export default function DownloadPage() {
  return (
    <main className="landing-page download-page">
      <nav className="landing-nav">
        <div className="landing-container nav-inner">
          <Link href="/" className="landing-brand"><img src="/brand/cashly-icon.png" width="36" height="36" alt="" />Cashly</Link>
          <Link href="/" className="button button-quiet"><ArrowRight /> الرئيسية</Link>
        </div>
      </nav>
      <section className="download-card glass-card">
        <div className="download-heading">
          <MonitorDown size={32} aria-hidden />
          <span>نسخة تجريبية محمولة</span>
        </div>
        <h1>كاشلي لنظام ويندوز</h1>
        <p>استخدم حساب متجرك على الكمبيوتر. إذا انقطع الإنترنت مؤقتاً، تقدر تكمل البيع النقدي وتتزامن الفواتير عند رجوع الاتصال.</p>
        <div className="download-spec" dir="ltr">Windows 10 / 11 · x64 · 0.11.1 RC7 · ZIP · 7.4 MB</div>
        <a className="button button-primary full" href={release + '/' + archive}>
          <Download /> تحميل تطبيق ويندوز
        </a>
        <p className="download-warning">هذه النسخة غير موقّعة بشهادة ناشر ويندوز، وقد يظهر تحذير أمان. يمكنك دائماً <Link href="/login">استخدام المتصفح</Link>.</p>
        <h2>بعد التحميل</h2>
        <ol>
          <li>فكّ ضغط الملف واحتفظ بالملفّين معاً في مجلد واحد.</li>
          <li>افتح <bdi>Cashly-Store-RC7.exe</bdi> على جهاز فيه <a href="https://developer.microsoft.com/microsoft-edge/webview2/">Microsoft Edge WebView2</a>.</li>
          <li>اتصل بالإنترنت وسجّل دخولك بحساب كاشلي. إذا كنت مستخدماً جديداً، <Link href="/signup">أنشئ حسابك أولاً</Link>.</li>
        </ol>
        <details>
          <summary>بصمة ملف التحميل SHA-256</summary>
          <code dir="ltr">{sha256}</code>
          <a href={release + '/' + archive + '.sha256'}>تحميل ملف البصمة</a>
        </details>
      </section>
    </main>
  );
}
