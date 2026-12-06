-- Cashly: editing a product's cost by hand now sets the per-warehouse average cost too.
-- Before: avg_cost only moved with purchases, so a manual cost fix never reached stock already on the shelf
-- (and the inventory pages, which read avg_cost, kept showing the old cost).
-- Purchases also update products.cost_price (weighted average) but change products.quantity in the same statement,
-- so those updates are skipped here and keep their own per-warehouse average.
-- shortcut: the purchase/manual split relies on quantity changing only in purchases; if another flow edits cost and quantity together, move to a session flag.
CREATE OR REPLACE FUNCTION public.products_sync_avg_cost()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.product_warehouse_stock SET avg_cost = NEW.cost_price WHERE product_id = NEW.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.products_sync_avg_cost() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS products_sync_avg_cost ON public.products;
CREATE TRIGGER products_sync_avg_cost AFTER UPDATE OF cost_price ON public.products FOR EACH ROW
  WHEN (NEW.cost_price IS NOT NULL AND NEW.cost_price IS DISTINCT FROM OLD.cost_price AND NEW.quantity IS NOT DISTINCT FROM OLD.quantity)
  EXECUTE FUNCTION public.products_sync_avg_cost();
