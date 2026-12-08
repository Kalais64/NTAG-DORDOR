-- PLATFORM-009 · RLS + FORCE, policy, GRANT platform.outlet_module (pola 0001_rls_grants.sql). Dijalankan sebagai `migrator`.
-- app: SELECT/INSERT/UPDATE tanpa DELETE (riwayat aktivasi di audit_log; penulis hanya PLATFORM-010).
-- Diuji oleh test/rls-catalog, grants, tenant-isolation, module-guard (*.int.test.ts).
ALTER TABLE platform.outlet_module ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.outlet_module TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON platform.outlet_module TO app;
