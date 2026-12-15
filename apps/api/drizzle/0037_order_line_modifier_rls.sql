-- CORE_POS-007 · pos.order_line_modifier: RLS + FORCE, policy tenant (pola 0003/0030). Append-only: `app` SELECT/INSERT
-- saja (tanpa UPDATE/DELETE/TRUNCATE); status ikut `order_line`. Dijalankan sebagai `migrator`.
ALTER TABLE pos.order_line_modifier ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON pos.order_line_modifier TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON pos.order_line_modifier TO app;
