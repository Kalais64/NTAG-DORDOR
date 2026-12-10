-- CORE_POS-005 · pos.tax_settings_history: RLS + FORCE, policy tenant (pola 0003). Append-only: `app` SELECT/INSERT
-- saja (tanpa UPDATE/DELETE/TRUNCATE), ditulis di transaksi PUT setelan pajak. Dijalankan sebagai `migrator`.
ALTER TABLE pos.tax_settings_history ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON pos.tax_settings_history TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON pos.tax_settings_history TO app;
