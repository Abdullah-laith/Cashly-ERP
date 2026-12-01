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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} h-full dark`}>
      <head><meta name="color-scheme" content="dark" /></head>
      <body className="min-h-full bg-[#0B1120] font-sans text-slate-100 antialiased">
        <ToastProvider>
          <ServiceWorkerRegistration />
          {children}
        </ToastProvider>
      </body>
    </html>
  );
}
