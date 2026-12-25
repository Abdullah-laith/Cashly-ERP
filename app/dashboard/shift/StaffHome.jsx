"use client";
import {DrawerShifts,SaleRequests} from "@/components/StoreControls";
import React, { useState, useEffect } from "react";
import {
  ReceiptText,
  Wallet,
  Package,
  Users,
  ChartNoAxesCombined,
  ArrowUpLeft,
  Search,
  Plus,
  ClipboardPenLine,
  ArrowLeft,
  ScanBarcode,
  Boxes,
  BookOpen,
  Clock3,
  CheckCircle2,
} from "lucide-react";
import { useOrganization } from "@/components/organization-provider";
import { supabase } from "@/lib/supabase";
import { ROLE_LABELS, canAccessRoute } from "@/lib/staff-access";
import { paymentMethodLabel } from "@/lib/payment-methods";
import Link from "next/link";
import {
  CorrectionDialog,
  ReviewQueue,
} from "@/components/invoices/Corrections";
import "./shift.css";

async function load(kind, id, org, uid, profits) {
  const query = (table, fields) =>
    supabase.from(table).select(fields).eq("organization_id", org);
  const read = async (q) => {
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  };
  const result = {
    products: [],
    customers: [],
    vouchers: [],
    invoices: [],
    warehouses: [],
  };
  if (kind === "stock") {
    const [products, warehouses] = await Promise.all([
      read(
        query(
          id === "inventory" ? "products_costed" : "products",
          "id,name,sku,quantity,min_stock" +
            (id === "inventory" ? ",cost_price" : ""),
        )
          .is("deleted_at", null)
          .order("quantity")
          .limit(100),
      ),
      read(query("warehouses", "id")),
    ]);
    return {
      ...result,
      warehouses,
      products: products.map((p) => ({
        ...p,
        quantity: Number(p.quantity || 0),
        min_quantity: Number(p.min_stock || 0),
        category: p.quantity <= p.min_stock ? "مخزون منخفض" : "متوفر",
      })),
    };
  }
  if (kind === "clients")
    return {
      ...result,
      customers: await read(
        query("customers", "id,name,phone,address,governorate,created_at")
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(50),
      ),
    };
  if (kind === "cash")
    return {
      ...result,
      vouchers: await read(
        query("vouchers", "id,description,type,amount,created_at")
          .in("type", ["receipt", "expense"])
          .order("created_at", { ascending: false })
          .limit(50),
      ),
    };
  let invoices = query(
    "invoices",
    "id,user_id,invoice_number,customer_name,customer_id,total_amount,shipping_amount,payment_method,created_at,status,payment_type,invoice_items(quantity,products(name))",
  )
    .is("deleted_at", null)
    .neq("status", "returned");
  if (kind === "pos") invoices = invoices.eq("user_id", uid);
  const bills = await read(
    invoices.order("created_at", { ascending: false }).limit(36),
  );
  const lines =
    profits && bills.length
      ? await read(
          supabase
            .from("invoice_items_costed")
            .select("quantity,cost_price")
            .in(
              "invoice_id",
              bills.map((x) => x.id),
            ),
        )
      : [];
  return {
    ...result,
    invoices: bills,
    gross:
      profits && lines.every((x) => x.cost_price != null)
        ? // Same rule as the reports: the posted total already has the discount, delivery is not goods.
          lines.reduce(
            (acc, x) => acc - Number(x.cost_price) * Number(x.quantity),
            bills.reduce(
              (acc, x) =>
                acc + Math.max(0, x.total_amount - (x.shipping_amount || 0)),
              0,
            ),
          )
        : null,
  };
}
export default function StaffHome() {
  const { profile, organizationId, user, role, can, isOwner, organization } =
    useOrganization();
  const [version, reload] = useState(0);
  const [state, set] = useState(null);
  const kind =
    role === "accountant" && can("view_sales")
      ? "books"
      : (isOwner || role === "manager") && can("view_sales")
        ? "business"
        : can("pos_sell") && can("view_sales")
          ? "pos"
          : can("manage_inventory")
            ? "stock"
            : can("manage_finance")
              ? "cash"
              : can("manage_customers")
                ? "clients"
                : can("view_sales")
                  ? "books"
                  : "other";
  const id = isOwner
    ? "owner"
    : kind === "stock" && can("view_cost_prices")
      ? "inventory"
      : can("manage_returns")
        ? "extended"
        : role === "inventory"
          ? "stock"
          : role;
  const profits =
    kind === "books" &&
    can("view_dashboard_profits") &&
    can("view_cost_prices");
  const uid = user?.id;
  const key = JSON.stringify([
    organizationId,
    user?.id,
    profile?.permissions,
    kind,
    id,
  ]);
  useEffect(() => {
    if (!organizationId || !uid || kind === "other") return;
    let active = true;
    load(kind, id, organizationId, uid, profits)
      .then((data) => {
        if (active) set({ key, data });
      })
      .catch(() => {
        if (active) set({ key, error: true });
      });
    return () => {
      active = false;
    };
  }, [key, organizationId, uid, version, kind, id, profits]);
  const refresh = () => reload((v) => v + 1);
  useEffect(() => {
    const onChange = () => reload((v) => v + 1);
    window.addEventListener("online", onChange);
    window.addEventListener("cashly-data-changed", onChange);
    return () => {
      window.removeEventListener("online", onChange);
      window.removeEventListener("cashly-data-changed", onChange);
    };
  }, []);
  if (kind === "other")
    return (
      <div className="shift">
        <h1>مساحة العمل</h1>
        {can("pos_sell") && <DrawerShifts />}
        {[
          ["pos_sell", "invoicing", "فاتورة جديدة"],
          ["manage_purchases", "purchases", "المشتريات"],
          ["view_reports", "reports", "التقارير"],
          ["manage_users", "users", "الموظفون"],
          ["view_audit_logs", "audit-log", "سجل الحركات"],
          ["manage_settings", "settings", "الإعدادات"],
          ["delete_records", "trash", "المحذوفات"],
        ]
          .filter(([k]) => can(k))
          .map(([, path, label]) => (
            <Link key={path} href={"/dashboard/" + path} className="shortcut">
              {label}
              <ArrowUpLeft />
            </Link>
          ))}
        <Link className="shortcut" href="/dashboard/account">
          حسابي
        </Link>
      </div>
    );
  if (state?.key !== key) return <p className="p-6">جاري تحميل مساحة العمل…</p>;
  if (state.error)
    return (
      <button className="m-6" onClick={refresh}>
        تعذر تحميل البيانات، إعادة المحاولة
      </button>
    );
  return (
    <Workspace
      key={key}
      {...{
        kind,
        id,
        profile,
        role,
        can,
        refresh,
        data: state.data,
        currency: organization.default_currency,
      }}
    />
  );
}
function Workspace({ kind, id, profile, role, can, refresh, data, currency }) {
  const money = (n) =>
    Number(n || 0).toLocaleString("en-US") +
    " " +
    (currency === "IQD" || !currency ? "د.ع" : currency);
  const sum = (a, key) => a.reduce((s, x) => s + Number(x[key] || 0), 0);
  const date = (x) =>
    new Date(x).toLocaleDateString("ar-IQ-u-nu-latn", {
      day: "numeric",
      month: "long",
      timeZone: "Asia/Baghdad",
    });
  const time = (x) =>
    new Date(x).toLocaleTimeString("ar-IQ-u-nu-latn", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Baghdad",
    });
  const { products, customers, vouchers, invoices } = data;
  const mine = invoices;
  const bills = invoices;
  const total = sum(bills, "total_amount");
  const sold = bills.flatMap((x) => x.invoice_items || []);
  const stock = [...products].sort((a, b) => a.quantity - b.quantity);
  const receipt = sum(
    vouchers.filter((x) => x.type === "receipt"),
    "amount",
  );
  const paid = sum(
    vouchers.filter((x) => x.type === "expense"),
    "amount",
  );
  const unique = (rows, key) =>
    new Set(rows.map((x) => x[key]).filter(Boolean)).size;
  const salesStats = [
    ["إجمالي البيع", money(total), Wallet],
    ["الفواتير", bills.length, ReceiptText],
    ["القطع المباعة", sum(sold, "quantity"), Package],
    ["العملاء", unique(bills, "customer_id"), Users],
  ];
  const options = {
    pos: [
      "نقطة البيع",
      "فاتورة جديدة",
      "invoicing",
      ScanBarcode,
      "فواتيري الأخيرة",
      "sales",
      "توزيع المدفوعات",
      salesStats,
    ],
    books: [
      "المراجعة المالية",
      can("view_reports") ? "التقارير المالية" : "سجل المبيعات",
      can("view_reports") ? "reports" : "sales",
      ChartNoAxesCombined,
      "آخر الفواتير",
      "sales",
      "توزيع المبيعات",
      data.gross != null
        ? [
            ...salesStats.slice(0, 3),
            ["مجمل الربح", money(data.gross), ChartNoAxesCombined],
          ]
        : salesStats,
    ],
    business: [
      "إدارة المتجر",
      id === "owner"
        ? "إدارة الفريق"
        : can("pos_sell")
          ? "فاتورة جديدة"
          : "سجل المبيعات",
      id === "owner" ? "users" : can("pos_sell") ? "invoicing" : "sales",
      id === "owner" ? Users : Plus,
      "آخر المبيعات",
      "sales",
      "الأكثر مبيعاً بالقطعة",
      salesStats,
    ],
    stock: [
      "متابعة المخزون",
      "إدارة المخزون",
      "inventory",
      Boxes,
      "الأقل توفراً",
      "inventory",
      "حالة المخزون بالقطعة",
      [
        ["الأصناف", stock.length, Boxes],
        ["القطع المتوفرة", sum(stock, "quantity"), Package],
        [
          "تحتاج تزويد",
          stock.filter((p) => p.quantity <= p.min_quantity).length,
          Clock3,
        ],
        ["المخازن", data.warehouses.length, BookOpen],
      ],
    ],
    cash: [
      "حركة الصندوق",
      ...(can("view_sales") && can("manage_customers")
        ? ["تحصيل دفعة", "debts"]
        : ["سند قبض", "accounts?action=new-receipt"]),
      Plus,
      "آخر السندات",
      "accounts",
      "حسب نوع السند",
      [
        ["المقبوضات", money(receipt), Wallet],
        ["المدفوعات", money(paid), ReceiptText],
        ["صافي السندات", money(receipt - paid), ChartNoAxesCombined],
        ["السندات", vouchers.length, BookOpen],
      ],
    ],
    clients: [
      "خدمة العملاء",
      "دليل العملاء",
      "customers",
      Users,
      "جهات الاتصال",
      "customers",
      "العملاء حسب المدينة",
      [
        ["العملاء", customers.length, Users],
        ["المدن", unique(customers, "governorate"), BookOpen],
        [
          "لديهم رقم هاتف",
          customers.filter((c) => c.phone).length,
          CheckCircle2,
        ],
      ],
    ],
  };
  const [title, cta, route, SymbolIcon, list, all, split, stats] =
    options[kind];
  const [head, rows] =
    kind === "stock"
      ? [
          [
            "المنتج",
            id === "inventory" ? "تكلفة القطعة" : "الرمز",
            "المتوفر",
            "الحالة",
          ],
          stock.map((p) => [
            p.name,
            id === "inventory" ? money(p.cost_price) : p.sku,
            p.quantity + " قطعة",
            p.quantity <= p.min_quantity ? "منخفض" : "متوفر",
          ]),
        ]
      : kind === "clients"
        ? [
            ["الاسم", "الهاتف", "المدينة", "تاريخ الإضافة"],
            customers.map((c) => [
              c.name,
              c.phone,
              c.governorate || "غير محدد",
              date(c.created_at),
            ]),
          ]
        : kind === "cash"
          ? [
              ["السند", "البيان", "النوع", "المبلغ"],
              vouchers.map((v) => [
                v.voucher_number || String(v.id).slice(0, 8),
                v.description,
                v.type === "receipt" ? "قبض" : "صرف",
                money(Number(v.amount)),
              ]),
            ]
          : [
              ["الفاتورة", "العميل", "الدفع", "المبلغ"],
              bills.map((x) => [
                x.invoice_number,
                x.customer_name,
                paymentMethodLabel(x.payment_method),
                money(x.total_amount),
              ]),
            ];
  const counts = new Map();
  function add(k, n) {
    n = Number(n);
    counts.set(k, (counts.get(k) || 0) + n);
  }
  if (kind === "stock") stock.forEach((p) => add(p.category, p.quantity));
  else if (kind === "clients")
    customers.forEach((c) => add(c.governorate || "غير محدد", 1));
  else if (kind === "business")
    sold.forEach((x) => add(x.products?.name || "صنف", Number(x.quantity)));
  else if (kind === "cash")
    vouchers.forEach((v) =>
      add(v.type === "receipt" ? "قبض" : "صرف", v.amount),
    );
  else
    bills.forEach((x) =>
      add(paymentMethodLabel(x.payment_method), x.total_amount),
    );
  const groups = [...counts].sort((a, b) => b[1] - a[1]);
  const href = (s) => "/dashboard/" + s;
  const shortcuts = [
    ...(id === "extended" ? [["returns", "المرتجعات", ArrowLeft]] : []),
    ["sales", "سجل المبيعات", ReceiptText],
    ["customers", "العملاء", Users],
    ["accounts", "حركة الصندوق", Wallet],
    ["closing", "إغلاق الصندوق", Clock3],
    ["purchases", "المشتريات", Boxes],
    ["inventory", "المخزون", Package],
    ["reports", "التقارير", ChartNoAxesCombined],
    ...(id === "extended" ? [] : [["returns", "المرتجعات", ArrowLeft]]),
    ["finance/expenses", "المصاريف", BookOpen],
  ]
    .filter(
      ([path]) =>
        path !== route && canAccessRoute(profile, "/dashboard/" + path),
    )
    .slice(0, 3);
  const palette = ["#ff9149", "#59cfb1", "#89aaf7", "#cf9bea", "#edca77"];
  const [search, setSearch] = useState("");
  const [chosen, choose] = useState(null);
  const direct = can("edit_own_invoices") && !can("request_invoice_edit");
  const fixing = kind === "pos" && (direct || can("request_invoice_edit"));
  const found = rows.filter((r) =>
    r.join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <section className="shift" dir="rtl">
      <header>
        <div>
          <small>
            {ROLE_LABELS[role] || "موظف"}　 /　 {profile.full_name}　 ·　{" "}
            {date(Date.now())}
          </small>
          <h1>{title}</h1>
          <small>
            {kind === "stock"
              ? "أقل 100 صنف توفراً"
              : kind === "clients"
                ? "آخر 50 عميلاً"
                : kind === "cash"
                  ? "آخر 50 سنداً"
                  : "آخر 36 فاتورة غير مرتجعة"}{" "}
            ·{" "}
            <button style={{ display: "inline-flex" }} onClick={refresh}>
              تحديث
            </button>
          </small>
        </div>
        <Link className="go" href={href(route)}>
          <SymbolIcon size={20} />
          {cta}
          <ArrowUpLeft size={17} />
        </Link>
      </header>
      <div className="metrics">
        {stats.map(([label, value, Icon], i) => (
          <div key={label} style={{ "--tint": palette[i] }}>
            <span>
              <Icon size={20} />
              {label}
            </span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {can("pos_sell") && <DrawerShifts />}
      <SaleRequests />
      <ReviewQueue saved={refresh} />
      <div className="shift-columns">
        <article>
          <header>
            <h2>{list}</h2>
            <label>
              <Search size={16} />
              <input
                aria-label="بحث في السجل"
                placeholder="بحث سريع"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </header>
          <div className="shift-scroll">
            <table>
              <thead>
                <tr>
                  {head.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                  {fixing && <th>التصحيح</th>}
                </tr>
              </thead>
              <tbody>
                {found.slice(0, 7).map((r) => (
                  <tr key={rows.indexOf(r)}>
                    {r.map((v, i) => (
                      <td
                        key={i}
                        className={v === "منخفض" || v === "صرف" ? "low" : ""}
                      >
                        {v}
                        {i === 0 && kind === "pos" && (
                          <small>
                            {time(mine[rows.indexOf(r)].created_at)}
                          </small>
                        )}
                      </td>
                    ))}
                    {fixing && (
                      <td>
                        <button
                          onClick={() => {
                            choose(mine[rows.indexOf(r)]);
                          }}
                        >
                          <ClipboardPenLine size={15} />
                          {direct ? "تصحيح" : "طلب تصحيح"}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!found.length && (
            <p>{search ? "لا توجد نتيجة مطابقة" : "لا توجد سجلات بعد"}</p>
          )}
          <Link className="more" href={href(all)}>
            عرض السجل الكامل <ArrowLeft size={16} />
          </Link>
        </article>
        <div>
          <article>
            <h2>{split}</h2>
            <div className="bands">
              {groups.map(([k, n], i) => (
                <i key={k} style={{ flex: n, background: palette[i % 5] }} />
              ))}
            </div>
            {groups.slice(0, 5).map(([k, n], i) => (
              <div className="legend" key={k}>
                <i style={{ background: palette[i] }} />
                {k}
                <b>{["pos", "books", "cash"].includes(kind) ? money(n) : n}</b>
              </div>
            ))}
          </article>
          {!!shortcuts.length && (
            <article>
              <h2>وصول سريع</h2>
              {shortcuts.map(([path, label, Icon]) => (
                <Link className="shortcut" key={path} href={href(path)}>
                  <Icon size={17} />
                  {label}
                  <ArrowUpLeft size={15} />
                </Link>
              ))}
            </article>
          )}
        </div>
      </div>
      {chosen && (
        <CorrectionDialog
          invoice={chosen}
          direct={direct}
          close={() => choose(null)}
          saved={refresh}
        />
      )}
    </section>
  );
}
