'use client';

import Link from 'next/link';
import { AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function DashboardError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div dir="rtl" className="grid min-h-[70vh] place-items-center bg-[#0B1120] p-6 text-center">
      <div className="max-w-md rounded-3xl border border-orange-500/40 bg-[#111C2E] p-8 shadow-xl">
        <AlertTriangle className="mx-auto h-14 w-14 text-orange-500" />
        <h1 className="mt-5 text-2xl font-bold text-slate-100">حدث خطأ غير متوقع</h1>
        <p className="mt-3 text-sm leading-7 text-slate-400">تعذر تحميل هذه الشاشة حالياً. حاول مرة أخرى أو عد إلى لوحة التحكم.</p>
        <div className="mt-6 flex justify-center gap-3">
          <Button onClick={retry} className="bg-orange-500/150 text-white hover:bg-orange-600"><RefreshCw className="ml-2 h-4 w-4" /> إعادة المحاولة</Button>
          <Link href="/dashboard" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-[#263752] bg-[#111C2E] px-2.5 text-sm font-semibold text-slate-100 transition hover:bg-[#18263D]"><ArrowRight className="ml-2 h-4 w-4" /> العودة للوحة التحكم</Link>
        </div>
      </div>
    </div>
  );
}
