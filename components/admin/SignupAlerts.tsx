'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, MailWarning } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatBaghdadDateTime } from '@/lib/date-format';

type Status = { ready: boolean; waiting: number; last_sent: string | null; error: string | null };
const VAULT = 'https://supabase.com/dashboard/project/omokzggvglgiszaqbxnt/integrations/vault/secrets';

/** Whether the owner really gets an email for every new store, and one button to prove it. */
export function SignupAlerts() {
  const [status, setStatus] = useState<Status | null>(null);
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState('');
  const alive = useRef(true);
  const read = useCallback(async (test = false) => {
    const { data, error } = await supabase.rpc('signup_alert_status', { p_test: test });
    if (error) throw error;
    if (alive.current) setStatus(data as Status);
    return data as Status;
  }, []);
  useEffect(() => { alive.current = true; void read().catch(() => undefined); return () => { alive.current = false; }; }, [read]);
  const test = async () => {
    setTesting(true); setNote('');
    const started = Date.now();
    try {
      let now = await read(true);
      for (let i = 0; i < 6 && now.ready && now.waiting > 0 && !now.error; i++) {
        await new Promise(done => setTimeout(done, 2500));
        now = await read();
      }
      if (!alive.current) return;
      setNote(now.error ? `ما انرسلت: ${now.error === '401' || now.error === '403' ? 'المفتاح غير صحيح' : now.error}`
        : now.last_sent && Date.parse(now.last_sent) > started - 60000 ? 'انرسلت. إذا ما تشوفها، افتح مجلد Spam واضغط «ليس بريداً مزعجاً».'
          : 'بعدها تنتظر الإرسال، راجعها بعد دقيقة.');
    } catch { if (alive.current) setNote('تعذر الاتصال، حاول مرة ثانية'); } finally { if (alive.current) setTesting(false); }
  };
  if (!status) return null;
  return <section aria-label="إشعارات الحسابات الجديدة" className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${status.ready ? 'border-white/[0.07] bg-[#141417] text-slate-300' : 'border-amber-500/40 bg-amber-500/15 text-amber-300'}`}>
    <div className="flex min-w-0 items-start gap-3">{status.ready ? <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" /> : <MailWarning className="mt-0.5 h-5 w-5 shrink-0" />}
      <div className="min-w-0"><p className="font-bold">{status.ready ? 'كل حساب جديد يوصلك على Gmail' : 'إشعارات Gmail ناقصها المفتاح'}</p>
        <p className="mt-0.5 text-xs leading-5 opacity-90">{status.ready
          ? <>{status.last_sent ? <>آخر إشعار: {formatBaghdadDateTime(status.last_sent).date}</> : 'بعد ما انرسل ولا إشعار'}{status.waiting > 0 && ` · ${status.waiting} ينتظر الإرسال`}</>
          : <>أضف مفتاح Resend باسم <bdi dir="ltr" className="font-mono">resend_api_key</bdi> في <a href={VAULT} target="_blank" rel="noreferrer" className="font-bold underline">خزنة Supabase</a>، وتشتغل وحدها.</>}</p>
        {note && <p role="status" className="mt-1 text-xs font-semibold">{note}</p>}</div></div>
    {status.ready && <button type="button" onClick={() => void test()} disabled={testing} className="rounded-xl border border-white/[0.07] bg-[#18181B] px-4 py-2 font-bold text-slate-200 disabled:opacity-50">{testing ? 'جاري الإرسال...' : 'أرسل تجربة'}</button>}
  </section>;
}
