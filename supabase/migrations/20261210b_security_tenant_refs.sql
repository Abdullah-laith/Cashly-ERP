-- Security fixes (cross-tenant): every referenced row must belong to the same store as the row
-- pointing at it. Runs for direct PostgREST writes and inside SECURITY DEFINER RPCs alike.

-- Unused by the app and its body deletes by id only (no tenant check).
DROP FUNCTION IF EXISTS public.delete_invoice_with_items(uuid);
DROP FUNCTION IF EXISTS public.delete_invoice_with_items__impl(uuid);

-- TG_ARGV: pairs of (column, referenced table).
CREATE OR REPLACE FUNCTION public.enforce_tenant_refs()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  row_json jsonb := to_jsonb(NEW);
  ref_id text;
  ok boolean;
  i int := 0;
BEGIN
  WHILE i < TG_NARGS LOOP
    ref_id := row_json ->> TG_ARGV[i];
    IF ref_id IS NOT NULL AND (TG_OP = 'INSERT' OR ref_id IS DISTINCT FROM to_jsonb(OLD) ->> TG_ARGV[i]
        OR NEW.organization_id IS DISTINCT FROM OLD.organization_id) THEN
      EXECUTE format('SELECT public.cashly_tenant_match(r.organization_id, r.user_id, $1, $2) FROM public.%I r WHERE r.id = $3::uuid', TG_ARGV[i + 1])
        INTO ok USING NEW.organization_id, NEW.user_id, ref_id;
      IF ok IS NOT TRUE THEN
        RAISE EXCEPTION 'cross-tenant reference rejected: %.%', TG_TABLE_NAME, TG_ARGV[i] USING ERRCODE = '42501';
      END IF;
    END IF;
    i := i + 2;
  END LOOP;
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.enforce_tenant_refs() FROM PUBLIC, anon, authenticated;

-- "zz_" so it fires after set_row_tenant (triggers run in name order) and sees the final tenant.
CREATE TRIGGER zz_tenant_refs BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_refs('customer_id','customers','warehouse_id','warehouses','treasury_id','treasuries');
CREATE TRIGGER zz_tenant_refs BEFORE INSERT OR UPDATE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_refs('invoice_id','invoices','product_id','products');
CREATE TRIGGER zz_tenant_refs BEFORE INSERT OR UPDATE ON public.product_warehouse_stock
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_refs('product_id','products','warehouse_id','warehouses');
CREATE TRIGGER zz_tenant_refs BEFORE INSERT OR UPDATE ON public.purchases
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_refs('product_id','products','supplier_id','suppliers','treasury_id','treasuries','warehouse_id','warehouses');
CREATE TRIGGER zz_tenant_refs BEFORE INSERT OR UPDATE ON public.vouchers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_refs('treasury_id','treasuries');
CREATE TRIGGER zz_tenant_refs BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_refs('supplier_id','suppliers');

-- stock_default_avg_cost read cost from any tenant's product before the check; bind it too.
CREATE OR REPLACE FUNCTION public.stock_default_avg_cost()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF COALESCE(NEW.avg_cost, 0) = 0 THEN
    SELECT COALESCE(x.cost_price, x.buy_price, 0) INTO NEW.avg_cost FROM public.products x
    WHERE x.id = NEW.product_id
      AND public.cashly_tenant_match(x.organization_id, x.user_id, COALESCE(NEW.organization_id, public.get_my_org_id()), COALESCE(NEW.user_id, auth.uid()));
  END IF;
  RETURN NEW;
END $function$;
