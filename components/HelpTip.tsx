'use client';

import { CircleHelp, X } from 'lucide-react';
import { useId, useRef } from 'react';

export default function HelpTip({ title, children }: { title: string; children: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  return <>
    <button type="button" aria-label={'شرح ' + title} aria-haspopup="dialog"
      className="mx-1 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full align-middle text-slate-400 hover:bg-orange-500/10 hover:text-orange-300 focus-visible:outline-orange-400 print:hidden"
      onClick={() => dialog.current?.showModal()}>
      <CircleHelp size={17} aria-hidden />
    </button>
    <dialog ref={dialog} aria-labelledby={label} dir="rtl"
      className="fixed inset-0 m-auto w-[min(24rem,90vw)] rounded-2xl border border-white/15 bg-[#18181b] p-5 text-right text-sm font-normal text-slate-100 shadow-xl backdrop:bg-black/60"
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <span className="mb-3 flex items-center justify-between gap-2">
        <strong id={label} className="text-base text-orange-300">{title}</strong>
        <button type="button" className="rounded-lg p-2 hover:bg-white/10" aria-label="إغلاق الشرح" onClick={() => dialog.current?.close()}><X size={18}/></button>
      </span>
      <span className="block text-sm leading-7 text-slate-200">{children}</span>
    </dialog>
  </>;
}
