import Link from 'next/link';
import { ArrowRight, FileQuestion } from 'lucide-react';

export default function NotFound() {
  return (
    <main dir="rtl" className="grid min-h-screen place-items-center bg-[#0B1120] p-6 text-center">
      <div className="max-w-md rounded-3xl border border-orange-500/40 bg-[#111C2E] p-8 shadow-xl">
        <FileQuestion className="mx-auto h-14 w-14 text-orange-500" />
        <h1 className="mt-5 text-3xl font-bold text-slate-100">الصفحة غير موجودة</h1>
        <p className="mt-3 text-sm text-slate-400">الرابط الذي فتحته غير متاح أو تم نقله.</p>
        <Link href="/dashboard" className="mt-6 inline-flex h-8 items-center justify-center gap-1.5 rounded-xl bg-orange-500/150 px-3 text-sm font-semibold text-white transition hover:bg-orange-600"><ArrowRight className="ml-2 h-4 w-4" /> العودة للوحة التحكم</Link>
      </div>
    </main>
  );
}
