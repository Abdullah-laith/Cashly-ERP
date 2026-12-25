// Run against disposable PGlite only. No production credentials or network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { PGlite } = createRequire(new URL('../desktop/package.json', import.meta.url))('@electric-sql/pglite');
const db = new PGlite();
const read = (name) => readFileSync('supabase/migrations/' + name + '.sql', 'utf8');
const id = (i) => '00000000-0000-0000-0000-' + String(i).padStart(12, '0');
const [org, owner, employee, cust, drawer, wh, product, foreign, req] = Array.from({ length: 9 }, (_, i) =>
  id(i + 1),
);
const val = async (sql) => Object.values((await db.query(sql)).rows[0])[0];
const as = (actor) => db.exec("set qa.actor='" + actor + "'");
try {
  await db.exec(`
create role authenticated; create role anon; create schema auth;
create function auth.uid() returns uuid language sql as $$select current_setting('qa.actor')::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
create function public.get_my_org_id() returns uuid language sql as $$select '${org}'::uuid$$;
create function public.is_my_account_active() returns boolean language sql as $$select true$$;
create function public.is_manager_or_above() returns boolean language sql as $$select auth.uid()='${owner}'$$;
create function public.has_staff_permission(text) returns boolean language sql as $$select $1 in ('manage_inventory','pos_sell','apply_discounts') or public.is_manager_or_above()$$;
create table organizations(id uuid,owner_id uuid,currency text);
insert into organizations values('${org}','${owner}');
create table user_profiles(id uuid,organization_id uuid,full_name text);
insert into user_profiles values('${owner}','${org}','owner'),('${employee}','${org}','cashier');
create table customers(id uuid default gen_random_uuid(),organization_id uuid,name text,phone text,address text,customer_type text,user_id uuid,balance numeric,last_invoice_date timestamptz,deleted_at timestamptz);
insert into customers values('${cust}','${org}','test');
create table treasuries(id uuid primary key,organization_id uuid,name text,balance numeric,currency text,user_id uuid);
insert into treasuries values('${drawer}','${org}','A',500,'IQD'),('${foreign}','${foreign}','B',0,'IQD');
create table warehouses(id uuid,organization_id uuid,name text,deleted_at timestamptz,user_id uuid);
insert into warehouses values('${wh}','${org}','main');
create table products(id uuid,organization_id uuid,name text,quantity numeric,sell_price numeric,wholesale_price numeric,deleted_at timestamptz,user_id uuid,cost_price numeric,buy_price numeric);
insert into products values('${product}','${org}','item',10,100,null);
create table product_warehouse_stock(product_id uuid,warehouse_id uuid,organization_id uuid,quantity numeric,user_id uuid);
insert into product_warehouse_stock values('${product}','${wh}','${org}',10);
create table invoices(id uuid default gen_random_uuid(),invoice_number text unique, customer_id uuid, customer_name text, customer_phone text, customer_type text,
 subtotal_amount numeric,discount_amount numeric,discount_mode text,shipping_amount numeric,total_amount numeric,payment_type text,remaining_debt numeric,created_at timestamptz,notes text,warehouse_id uuid,treasury_id uuid,status text,user_id uuid,organization_id uuid,deleted_at timestamptz,payment_method text);
create table invoice_items(invoice_id uuid,product_id uuid,quantity numeric,price numeric,cost_price numeric);
`);
  await db.exec(
    read('20261210_pos_customer_tenancy')
      .split('GRANT EXECUTE')[0]
      .replace('public.create_sale_atomic(', 'public.create_sale_atomic__impl('),
  );
  const guard = read('20261240_security_audit_fixes');
  await db.exec(
    guard.slice(
      guard.indexOf('CREATE OR REPLACE FUNCTION public.create_sale_atomic'),
      guard.indexOf('-- Money guard'),
    ),
  );
  await db.exec(read('20261245_store_controls'));
  await as(owner);
  await db.exec(
    `select set_sale_limit('discount','${employee}',5); select set_sale_limit('credit','${cust}',150)`,
  );
  await assert.rejects(val("update organizations set currency='USD' returning id"), /سقوف/);
  await as(employee);
  await assert.rejects(val(`select set_sale_limit('credit','${cust}',null)`), /صاحب/);
  await assert.rejects(val(`select drawer_handover('${foreign}',0)`), /غير متاح/);
  const shift = await val(`select drawer_handover('${drawer}',200)`);
  await assert.rejects(val(`select drawer_handover('${drawer}',200)`), /مفتوحة/);
  let bill = {
    invoice_number: 'one',
    warehouse_id: wh,
    customer_id: cust,
    customer_name: 'test',
    items: [{ product_id: product, price: 100, quantity: 1 }],
    payment_type: 'cash',
    payment_method: 'cash',
    treasury_id: drawer,
    discount_amount: 5,
    received_amount: 95,
  };
  const post = () => val(`select create_sale_atomic('${JSON.stringify(bill)}')`);
  const request = () => val(`select request_sale_exception('${JSON.stringify(bill)}')`);
  await post();
  await assert.rejects(val(`select drawer_handover('${drawer}',290,'${shift}')`), /فرق/);
  await val(`select drawer_handover('${drawer}',290,'${shift}','short')`);
  assert.equal(Number(await val('select counted-expected from drawer_shifts')), -5);
  await assert.rejects(val(`select drawer_handover('${drawer}',290,'${shift}','again')`), /وردية/);
  bill.invoice_number = 'two';
  bill.items[0].price = 94;
  bill.discount_amount = 0;
  await assert.rejects(post(), /الخصم/);
  await request();
  await request();
  assert.equal(await val('select count(*)::int from sale_exceptions'), 1);
  const decide = (approve) =>
    val(
      `select decide_sale_exception((select id from sale_exceptions where state='pending' limit 1),${approve})`,
    );
  await assert.rejects(decide(true), /صلاحية/);
  await as(owner);
  await decide(true);
  await as(employee);
  bill.items[0].price = 92;
  await assert.rejects(post(), /الخصم/);
  bill.items[0].price = 94;
  await post();
  await assert.rejects(post(), /استُخدمت/);
  bill = {
    ...bill,
    invoice_number: 'three',
    payment_type: 'credit',
    treasury_id: null,
    received_amount: 0,
    remaining_debt: 100,
  };
  bill.items[0].price = 100;
  await assert.rejects(val(`select request_sale_exception('{"payment_type":"credit","customer_name":"QA"}')`),/مسجلاً/);
  await post();
  bill.invoice_number = 'four';
  await assert.rejects(post(), /الدين/);
  await request();
  await as(owner);
  await decide(false);
  await as(employee);
  await assert.rejects(post(), /رُفض/);
  assert.equal(Number(await val('select balance from customers')), 100);
  assert.equal(Number(await val("select balance from treasuries where name='A'")), 689);
  assert.equal(Number(await val('select quantity from products')), 7);
  const count = (before, key) =>
    val(`select record_stock_count('${key}','${wh}','${product}',${before},6,1,'damage')`);
  await assert.rejects(count(10, req), /تغيّر/);
  await count(7, req);
  await count(7, req);
  assert.equal(Number(await val('select quantity from products')), 5);
  assert.equal(Number(await val('select quantity from product_warehouse_stock')), 5);
  assert.equal(Number(await val('select count(*) from stock_counts')), 1);
  await as(owner);
  await val(`select set_sale_limit('credit','${cust}',null)`);
  assert.equal(await val(`select request_sale_exception('{"payment_type":"credit","customer_name":"QA"}')`),null);
  await val(`select set_sale_limit('discount','${employee}',null)`);
  await as(employee);
  bill.invoice_number = 'five';
  await assert.rejects(
    val(`select create_sale_atomic('${JSON.stringify({ ...bill, organization_id: foreign })}')`),
    /صلاحية/,
  );
  await post();
  assert.equal(Number(await val('select balance from customers')), 200);
  await as(owner);
  await val(`select set_sale_limit('credit','${cust}',50)`);
  await as(employee);
  await db.exec('set role authenticated');
  await assert.rejects(val("select sale_before_limits('{}')"), /permission denied/);
  await assert.rejects(val('select start_balance from drawer_shifts'), /permission denied/);
  assert.equal(Number(await val('select count(*) from sale_limits')), 0);
  await db.exec('reset role');
  const alt = id(20);
  await db.exec(`
   create unique index stock_key on product_warehouse_stock(product_id,warehouse_id);
   alter table invoice_items add column id uuid default gen_random_uuid();
   alter table invoices add column return_note text,add column return_reason text,add column stock_restored boolean,add column returned_at timestamptz, add column return_previous_debt numeric;
   create table vouchers(type text,amount numeric,treasury_id uuid,account_id uuid,category text,description text,payment_method text,transaction_date date,user_id uuid,organization_id uuid);
   insert into products values('${alt}','${org}','alt',4,120,null);
   insert into product_warehouse_stock values('${alt}','${wh}','${org}',4);
   create or replace function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('organization_id','${org}')$$;
  `);
  await db.exec(readFileSync('scripts/fixtures/old-return.sql', 'utf8'));
  const partial = read('20261224_purchases_returns_privacy');
  await db.exec(
    partial.slice(
      partial.indexOf('CREATE OR REPLACE FUNCTION public.voucher_cash_sign'),
      partial.indexOf('FOR EACH ROW EXECUTE FUNCTION public.vouchers_apply_treasury();') +
        'FOR EACH ROW EXECUTE FUNCTION public.vouchers_apply_treasury();'.length,
    ),
  );
  await db.exec(
    partial.slice(
      partial.indexOf('ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS refunded_amount'),
      partial.indexOf('GRANT EXECUTE ON FUNCTION public.return_invoice_items_atomic'),
    ),
  );
  await db.exec(read('20261246_pos_exchange'));
  const box = async () => Number(await val("select balance from treasuries where name='A'"));
  const old = await val("select id from invoices where invoice_number='one'");
  const item = await val(`select id from invoice_items where invoice_id='${old}'`);
  const exchange = (op, price = 120, refund = 95) =>
    val(`select exchange_pos_item('${op}','${old}','${item}',1,'${alt}',1,1,95,${price},${refund},true)`);
  await assert.rejects(exchange(id(21)), /صلاحية/);
  await as(owner);
  await assert.rejects(exchange(id(21), 125), /سعر/);
  await assert.rejects(exchange(id(21), 120, 97), /قيمة/);
  assert.equal(await box(), 689);
  assert.equal(Number(await val(`select quantity from products where id='${product}'`)), 4);
  const swapped = await exchange(id(21));
  assert.equal(swapped.difference, 25);
  assert.deepEqual(await exchange(id(21)), swapped);
  await assert.rejects(exchange(id(22)), /تغيّرت/);
  assert.equal(await box(), 714);
  assert.equal(Number(await val(`select quantity from products where id='${product}'`)), 5);
  assert.equal(Number(await val(`select quantity from products where id='${alt}'`)), 3);
  await assert.rejects(db.exec(`update invoices set status='completed' where id='${old}'`), /استبدال/);
  bill = {
    ...bill,
    invoice_number: 'six',
    payment_type: 'cash',
    received_amount: 200,
    treasury_id: drawer,
    remaining_debt: 0,
    items: [{ quantity: 2, product_id: product, price: 100 }],
  };
  const six = (await post()).id;
  const another = await val(`select id from invoice_items where invoice_id='${six}'`);
  const swapPart = (op, n) =>
    val(`select exchange_pos_item('${op}','${six}','${another}',1,'${alt}',${n},2,200,120,100,true)`);
  await assert.rejects(swapPart(id(23), 4), /كمية/);
  assert.equal((await swapPart(id(23), 1)).difference, 20);
  assert.equal(await box(), 934);
  assert.equal(Number(await val(`select total_amount from invoices where id='${six}'`)), 100);
  await assert.rejects(swapPart(id(24), 1), /تغيّرت/);
  assert.equal(Number(await val('select count(*) from pos_exchanges')), 2);
  bill = {
    ...bill,
    invoice_number: 'seven',
    discount_mode: 'percent',
    discount_amount: 20,
    received_amount: 180,
  };
  const seven = (await post()).id;
  const discounted = await val(`select id from invoice_items where invoice_id='${seven}'`);
  assert.equal(
    (
      await val(
        `select exchange_pos_item('${id(25)}','${seven}','${discounted}',1,'${alt}',1,2,180,120,90,true)`,
      )
    ).difference,
    30,
  );
  assert.equal(Number(await val(`select total_amount from invoices where id='${seven}'`)), 90);
  const balance = await box();
  bill = {
    ...bill,
    invoice_number: 'eight',
    payment_method: 'qi_card',
    treasury_id: null,
    discount_mode: 'amount',
    discount_amount: 0,
    received_amount: 200,
  };
  const eight = (await post()).id;
  const card = await val(`select id from invoice_items where invoice_id='${eight}'`);
  assert.equal(
    (await val(`select exchange_pos_item('${id(26)}','${eight}','${card}',2,'${alt}',1,2,200,120,200,true)`))
      .difference,
    -80,
  );
  assert.equal(await box(), balance);
  await as(owner);
  await db.exec(`
   alter table products add column sku text, add column code text, add column unit text,alter column id set default gen_random_uuid();
   create view products_costed as select id,name from products;
   alter table product_warehouse_stock add column avg_cost numeric;
   create table organization_settings(user_id uuid,default_currency text);
   insert into organization_settings values('${owner}','IQD');
   alter table warehouses add column is_default boolean;
   alter table treasuries add column is_default boolean;
  `);
  await db.exec(read('20261129_sync_product_total'));
  await db.exec(read('20261247_store_setup'));
  const setup = (d) => db.query(`select setup_register('${org}','${wh}',$1,'IQD')`, [d]);
  const load = (rows, warehouse = wh) =>
    db.query(`select import_catalog('${org}',$1,$2) as n`, [warehouse, JSON.stringify(rows)]);
  const row = {
    name: 'test',
    sku: '00099',
    cost: 10,
    price: 15,
    qty: 50,
    carton: 24,
    dozen: true,
    expiry: '2027-05-01',
  };
  await as(employee);
  await assert.rejects(load([row]), /المتجر/);
  await assert.rejects(setup(drawer), /المتجر/);
  await as(owner);
  await setup(drawer);
  await assert.rejects(setup(foreign), /الصندوق/);
  assert.equal(await val(`select is_default from treasuries where id='${drawer}'`), true);
  await assert.rejects(load([row], foreign), /المخزن/);
  await assert.rejects(load([row, row]), /مكرر/);
  await assert.rejects(load([row, { ...row, sku: 'bad', qty: -1 }]), /الأسعار/);
  assert.equal((await load([row])).rows[0].n, 1);
  await assert.rejects(load([row]), /مكرر/);
  assert.equal(Number(await val("select quantity from products where sku='00099'")), 50);
  assert.equal(await val('select carton_size from products_costed where dozen_enabled'), 24);
  assert.equal(
    (await load(Array.from({ length: 2000 }, (_, i) => ({ ...row, sku: 'A' + i })))).rows[0].n,
    2000,
  );
  console.log('PASS: 2000 rows, duplicate, rollback, ownership, warehouse, register, packs');
  console.log('PASS: atomic full and partial exchange, rollback, stock, permissions, retry, drawer');
  console.log('PASS: shifts, stock, sale approval, duplicate requests, debt, rollback, grants');
} catch (e) {
  console.error(e.message, e.where, e.position);
  process.exitCode = 1;
} finally {
  await db.close();
}
