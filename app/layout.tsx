import type { Metadata } from "next";
import { IBM_Plex_Sans_Arabic } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { ToastProvider } from "@/components/ui/toast-provider";
import ServiceWorkerRegistration from "@/components/pwa/ServiceWorkerRegistration";

const ibmPlexSansArabic = IBM_Plex_Sans_Arabic({
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-sans-arabic",
});

export const viewport = { themeColor: "#0F1013" };

export const metadata: Metadata = {
  title: "Cashly | نظام المبيعات والمخزون السحابي للمتاجر والمحلات",
  description: "Cashly يساعد التجار وأصحاب المتاجر في العراق على إدارة المبيعات والمخزون والطلبات الراجعة والفواتير من مكان واحد.",
  manifest: "/manifest.json",
  appleWebApp: { capable: true, title: "Cashly ERP", statusBarStyle: "default" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={`${ibmPlexSansArabic.variable} h-full dark`}>
      <head><meta name="color-scheme" content="dark" /></head>
      <body className="min-h-full bg-[#09090B] font-sans text-slate-100 antialiased">
        {/* The browser fires beforeinstallprompt once, often before React mounts; keep it for the topbar install button. */}
        <Script id="pwa-install-capture" strategy="beforeInteractive">{"window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__pwaInstall=e;window.dispatchEvent(new Event('pwa-installable'))});window.addEventListener('appinstalled',function(){window.__pwaInstall=null;window.dispatchEvent(new Event('pwa-installable'))});"}</Script>
        <ToastProvider>
          <ServiceWorkerRegistration />
          {children}
        </ToastProvider>
      </body>
    </html>
  );
}
