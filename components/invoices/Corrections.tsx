"use client";
import HelpTip from '@/components/HelpTip';
import { useEffect, useState, useRef } from "react";
import { useOrganization } from "@/components/organization-provider";
import { invoiceAccess } from "@/lib/staff-access";
import { supabase } from "@/lib/supabase";

type Item = {
  product_id: string;
  label: string;
  quantity: number;
  price: number;
};
type Snapshot = {
  number: string;
  name: string;
  phone: string;
  total: number;
  items: Item[];
};
type Request = {
  id: string;
  original: Snapshot;
  proposed: Snapshot;
  reason: string;
  state: string;
  requested_by: string;
  requested_name?: string;
};
const action =
  "rounded-lg bg-orange-600 px-4 py-2 font-bold text-white disabled:opacity-50";
const field =
  "mt-1 block w-full rounded-lg border border-white/20 bg-black/30 p-2";
const message = (e: { code?: string; message: string }) =>
  e.code === "P0001"
    ? e.message
    : "تعذّر تأكيد العملية. تحقق من الاتصال وحدّث السجل قبل إعادة المحاولة.";
export function CorrectionDialog({
  invoice,
  direct,
  close,
  saved,
}: {
  invoice: { id: string };
  direct: boolean;
  close: () => void;
  saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [before, setBefore] = useState<Snapshot>();
  const [notice, say] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    void supabase
      .rpc("invoice_correction_source", { p_id: invoice.id })
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data?.items?.length)
          say("تعذّر فتح الفاتورة للتصحيح. تحقق من الاتصال والصلاحيات.");
        else setBefore(data);
      });
    return () => {
      active = false;
    };
  }, [invoice.id]);
  return (
    <dialog
      dir="rtl"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="m-auto max-h-[90vh] w-[min(94vw,520px)] overflow-auto rounded-2xl border border-white/20 bg-zinc-900 p-6 text-white backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold">
          {direct ? "تعديل فاتورتي" : "طلب تصحيح"} {before?.number}
        </h2>
        <button disabled={busy} onClick={close}>
          إغلاق
        </button>
      </div>
      {notice && (
        <p role="status" className="my-3 text-orange-200">
          {notice}
        </p>
      )}
      {!before && !notice && <p>جاري تحميل الفاتورة…</p>}
      {before && !done && (
        <form
          className="mt-4 space-y-3 text-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !navigator.onLine) {
              say("التصحيح يحتاج اتصالاً بالمتجر");
              return;
            }
            const fields = new FormData(e.currentTarget);
            const reason = String(fields.get("reason")).trim();
            if (!reason) {
              say("اكتب سبب التصحيح");
              return;
            }
            const proposed = {
              name: fields.get("name"),
              phone: fields.get("phone"),
              items: before.items.map((x, i) => ({
                ...x,
                quantity: Number(fields.get("qty" + i)),
              })),
            };
            setBusy(true);
            try {
              const { data, error } = await supabase.rpc(
                "process_invoice_correction",
                {
                  p_invoice: invoice.id,
                  p_original: before,
                  p_proposed: proposed,
                  p_reason: reason,
                },
              );
              if (error || !["pending", "direct"].includes(data)) {
                say(message(error || { message: "" }));
                return;
              }
              say(
                data === "pending"
                  ? "أُرسل الطلب للمدير. الفاتورة لم تتغير بعد."
                  : "تم تعديل الفاتورة",
              );
              setDone(true);
              window.dispatchEvent(new Event("invoice-correction-saved"));
              saved();
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="block">
            اسم الزبون
            <input
              className={field}
              name="name"
              defaultValue={before.name || ""}
              maxLength={120}
            />
          </label>
          <label className="block">
            الهاتف
            <input
              className={field}
              name="phone"
              defaultValue={before.phone || ""}
              maxLength={32}
            />
          </label>
          <p>
            تغيير الكمية متاح للبيع الكاش بدون خصم أو توصيل. سعر القطعة ثابت.
          </p>
          {before.items.map((x, i) => (
            <label
              key={x.product_id}
              className="flex items-center justify-between gap-3"
            >
              {x.label} · {Number(x.price).toLocaleString("en-US")} ×{" "}
              {x.quantity}
              <input
                required
                aria-label={"كمية " + x.label}
                type="number"
                className="w-24 rounded-lg bg-black/40 p-2"
                step="0.001"
                min="0.001"
                max="1000000"
                name={"qty" + i}
                defaultValue={x.quantity}
              />
            </label>
          ))}
          <label className="block">
            سبب التصحيح
            <textarea
              className={field}
              name="reason"
              maxLength={300}
              required
            />
          </label>
          <button className={action} disabled={busy}>
            {busy
              ? "جاري التحقق…"
              : direct
                ? "حفظ التعديل الآن"
                : "إرسال للمدير"}
          </button>
        </form>
      )}
    </dialog>
  );
}
export function ReviewQueue({ saved }: { saved: () => void }) {
  const { profile, user, organizationId, isOwner } = useOrganization();
  const uid = user?.id;
  const { review, request } = invoiceAccess(profile, uid);
  const enabled = !!organizationId && (review || request);
  const [items, set] = useState<Request[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [version, refresh] = useState(0);
  const hasItems = items.length > 0;
  useEffect(() => {
    if (!enabled) return;
    const reload = () => refresh((v) => v + 1);
    const update = (event: Event) => {
      const count = (event as CustomEvent).detail.invoices;
      if (count || (count === 0 && hasItems)) reload();
    };
    window.addEventListener("invoice-correction-saved", reload);
    if (review) window.addEventListener("cashly-review-counts", update);
    const check = () => { if (!document.hidden && navigator.onLine) reload(); };
    const timer = review ? undefined : window.setInterval(check, 60000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("invoice-correction-saved", reload);
      window.removeEventListener("cashly-review-counts", update);
    };
  }, [enabled, review, hasItems]);
  const [busy, lock] = useState(false);
  const [note, say] = useState("");
  useEffect(() => {
    if (!enabled || !uid) return;
    let active = true;
    let q = supabase
      .from("invoice_corrections")
      .select("id,original,proposed,reason,state,requested_by,requested_name", review ? { count: "exact" } : {})
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .limit(30);
    q = review ? q.eq("state", "pending") : q.eq("requested_by", uid);
    void q.then(({ data, error, count }) => {
      if (active) {
        if (!error) set(data || []);
        setTotal(error ? null : count ?? data?.length ?? 0);
        say(previous => error ? "تعذّر تحميل طلبات التصحيح" : previous === "تعذّر تحميل طلبات التصحيح" ? "" : previous);
      }
    });
    return () => {
      active = false;
    };
  }, [version, organizationId, uid, enabled, review]);
  if (!enabled) return null;
  if (!hasItems) return note ? <p role="status">{note}</p> : null;
  async function decide(id: string, accept: boolean) {
    if (busy) return;
    lock(true);
    try {
      const { error, data } = await supabase.rpc("process_invoice_correction", {
        p_invoice: null,
        p_original: null,
        p_proposed: null,
        p_reason: null,
        p_request: id,
        p_accept: accept,
      });
      if (error || !["approved", "rejected"].includes(data)) {
        say(message(error || { message: "" }));
        return;
      }
      say(accept ? "تم اعتماد التصحيح" : "تم رفض الطلب");
      window.dispatchEvent(new Event("invoice-correction-saved"));
      saved();
    } finally {
      lock(false);
    }
  }
  return (
    <section id="invoice-reviews" tabIndex={-1} className="scroll-mt-24 mb-4 rounded-xl border border-white/10 bg-zinc-900 p-3 text-sm">
      <div className="flex items-center justify-between">
        <b>{isOwner ? "طلبات تعديل الفواتير" : "طلبات التصحيح"} · {total ?? "…"}</b>
        <HelpTip title="تعديل الفواتير">قارن بيانات الفاتورة الأصلية بالتعديل المطلوب وراجع السبب. عند الموافقة يُطبّق التعديل، وعند الرفض تبقى الفاتورة كما هي.</HelpTip>
      </div>
      {note && <p role="status">{note}</p>}
      {total != null && total > items.length && <p>تظهر أحدث {items.length} طلبات</p>}
      {items.map(
        ({
          id,
          original: a,
          proposed: b,
          reason,
          state,
          requested_by,
          requested_name,
        }) => (
          <details className="mt-2 border-t border-white/10 py-2" key={id}>
            <summary className="cursor-pointer">
              {requested_name && requested_name + " · "}
              {a.number} ·{" "}
              {state === "pending"
                ? "بانتظار المدير"
                : state === "approved"
                  ? "مقبول"
                  : state === "direct"
                    ? "تعديل مباشر"
                    : "مرفوض"}{" "}
              · {reason}
            </summary>
            <p>
              الزبون من {a.name || "—"} إلى {b.name || "—"} · الهاتف من{" "}
              {a.phone || "—"} إلى {b.phone || "—"}
            </p>
            {a.items.map((x) => (
              <p key={x.product_id}>
                {x.label} · من {x.quantity} إلى{" "}
                {b.items.find((y) => y.product_id === x.product_id)?.quantity}
              </p>
            ))}
            <p>
              المجموع من {a.total} إلى {b.total}
            </p>
            {review && requested_by !== user?.id && state === "pending" && (
              <div className="mt-2 flex gap-4">
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => decide(id, true)}
                >
                  اعتماد وتعديل الفاتورة
                </button>
                <button disabled={busy} onClick={() => decide(id, false)}>
                  رفض الطلب
                </button>
              </div>
            )}
          </details>
        ),
      )}
    </section>
  );
}
