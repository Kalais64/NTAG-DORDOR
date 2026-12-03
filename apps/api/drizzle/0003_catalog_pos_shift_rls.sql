-- PLATFORM-002 · RLS + FORCE, policy, GRANT untuk schema catalog/pos/shift (pola 0001_rls_grants.sql).
-- Dijalankan sebagai `migrator`. Diuji oleh test/rls-catalog, tenant-isolation, grants, schema-types (*.int.test.ts).
-- Semua tabel ber-tenant_id: satu policy `tenant_isolation` TO app memakai platform.current_tenant_id() (USING = WITH CHECK).
-- Tanpa policy/GRANT untuk sys_relay dan sys_fn. Tanpa DELETE untuk app di mana pun (ERD §1: order*, payment, shift,
-- business_day tidak pernah dihapus, koreksi lewat status; katalog diarsipkan; setelan satu per outlet).

REVOKE ALL ON SCHEMA catalog, pos, shift FROM PUBLIC;
GRANT USAGE ON SCHEMA catalog, pos, shift TO app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'catalog.category', 'catalog.product', 'catalog.variant', 'catalog.catalog_version',
    'pos.outlet_tax_settings', 'pos.outlet_payment_method', 'pos."order"', 'pos.order_line', 'pos.payment',
    'shift.outlet_shift_settings', 'shift.business_day', 'shift.shift'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s TO app'
                   ' USING (tenant_id = platform.current_tenant_id())'
                   ' WITH CHECK (tenant_id = platform.current_tenant_id())', t);
  END LOOP;
END $$;

-- ── catalog (tenant; catalog_version level outlet, dibuat lazy oleh core-catalog)
GRANT SELECT, INSERT, UPDATE ON catalog.category, catalog.product, catalog.variant, catalog.catalog_version TO app;

-- ── pos: setelan outlet
GRANT SELECT, INSERT, UPDATE ON pos.outlet_tax_settings, pos.outlet_payment_method TO app;
-- ── pos: transaksi (tanpa DELETE)
GRANT SELECT, INSERT, UPDATE ON pos."order", pos.order_line, pos.payment TO app;

-- ── shift: setelan + hari usaha + shift (tanpa DELETE)
GRANT SELECT, INSERT, UPDATE ON shift.outlet_shift_settings, shift.business_day, shift.shift TO app;
