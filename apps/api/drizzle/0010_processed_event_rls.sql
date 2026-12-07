-- PLATFORM-007 · processed_event: penanda handler idempoten, ditulis worker (`app`) di transaksi handler.
-- Tanpa UPDATE/DELETE: baris ditulis sekali; ulangan job = ON CONFLICT DO NOTHING. sys_relay/sys_boss tanpa hak.
ALTER TABLE platform.processed_event ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.processed_event TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
GRANT SELECT, INSERT ON platform.processed_event TO app;
