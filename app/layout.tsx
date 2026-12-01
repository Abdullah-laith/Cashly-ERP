import type { Metadata } from "next";
import { Cairo } from "next/font/google";
import "./globals.css";
import { ToastProvider } from "@/components/ui/toast-provider";
import ServiceWorkerRegistration from "@/components/pwa/ServiceWorkerRegistration";

const cairo = Cairo({
  subsets: ["arabic"],
  variable: "--font-cairo",
});

export const viewport = { themeColor: "#F97316" };

export const metadata: Metadata = {
  title: "Cashly | نظام المبيعات والمخزون السحابي للمتاجر والمحلات",
  description: "Cashly يساعد التجار وأصحاب المتاجر في العراق على إدارة المبيعات والمخزون والطلبات الراجعة والفواتير من مكان واحد.",
  manifest: "/manifest.json",
  appleWebApp: { capable: true, title: "Cashly ERP", statusBarStyle: "default" },
};

const themeScript = `(() => {
  try {
    const saved = localStorage.getItem('cashly-theme');
    const theme = saved === 'light' || saved === 'dark' ? saved : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme !== 'dark');
  } catch { document.documentElement.classList.add('light'); }
})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} h-full`}>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body className="min-h-full font-sans text-slate-900 antialiased">
        <ToastProvider>
          <ServiceWorkerRegistration />
          {children}
        </ToastProvider>
      </body>
    </html>
  );
}
