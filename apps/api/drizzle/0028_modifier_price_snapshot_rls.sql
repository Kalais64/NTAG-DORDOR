-- CORE_CATALOG-003 · RLS + FORCE, policy, GRANT untuk tabel modifier & price_snapshot (pola 0003). Dijalankan sebagai `migrator`.
-- Modifier tidak pernah dihapus (BR-02-5): `app` SELECT/INSERT/UPDATE tanpa DELETE. price_snapshot append-only
-- (ERD §3, ADR-003 #2/#6): `app` SELECT/INSERT saja. Tanpa hak untuk sys_relay/sys_fn/sys_boss.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'catalog.modifier_group', 'catalog.modifier_option', 'catalog.product_modifier_group', 'catalog.price_snapshot'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s TO app'
                   ' USING (tenant_id = platform.current_tenant_id())'
                   ' WITH CHECK (tenant_id = platform.current_tenant_id())', t);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON catalog.modifier_group, catalog.modifier_option, catalog.product_modifier_group TO app;
--> statement-breakpoint
GRANT SELECT, INSERT ON catalog.price_snapshot TO app;
