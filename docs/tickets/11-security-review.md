# 11 — مراجعة الأمان وسلامة البناء

**تعتمد على:** 01–10

## نقاط معروفة من الفحص
- كل جداول `public` مفعّل عليها RLS.
- `customers` و`products` لهما سياسات `*_org_*` للعمليات الأربع.
- الـ Views الثلاث `security_invoker=true` و`security_barrier=true`.
- `products_sku_key` فريد عبر المتاجر (يُصلح في 08). كان يسمح باستنتاج وجود باركود لدى متجر آخر.
- `components/sidebar.tsx` و`components/Sidebar.tsx` متطابقان بالاسم ما عدا حالة الحرف.

## المطلوب
1. عبر Supabase MCP:
   - `get_advisors` (security + performance).
   - مراجعة سياسات كل جدول جديد أو معدّل في 04 و06 و07 و08.
   - التأكد أن الدوال الجديدة `SECURITY INVOKER` أو تتحقق من `organization_id` صراحة، مع `search_path` ثابت.
2. الكاشير:
   - لا يقرأ `cost_price` و`buy_price` عبر `products_costed` أو `invoice_items_costed`. يُتحقق من سلوك `product_cost_price()` لدور الكاشير.
   - لا يستطيع تنفيذ `merge_customers`.
3. فحص `app/api/staff/*` و`app/api/admin/*`: التحقق من الهوية والدور، وعدم كشف `service_role`.
4. تشغيل `npx tsc --noEmit` و`npm run lint` و`npm run build` بلا أخطاء.
5. `node scripts/rbac-e2e.mjs` إن كان يعمل على حساب الاختبار.

## معايير القبول
- تقرير قصير: ما فُحص، ما وُجد، ما أُصلح، وما يحتاج قراراً.
- البناء ينجح.
