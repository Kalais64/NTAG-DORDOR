-- PLATFORM-001 · RLS + FORCE, policy, GRANT untuk schema platform/iam/device. Dijalankan sebagai `migrator`
-- (pemilik, tanpa superuser / CREATE ROLE). Diuji oleh test/rls-catalog.int.test.ts (AC1).
-- Konteks tenant: withTenant() → set_config('app.tenant_id', <uuid>, true). Tanpa konteks → NULL → 0 baris.
-- nullif(…, ''): setelah transaksi ber-set_config selesai, GUC di sesi pool itu bernilai '' (bukan NULL),
-- dan ''::uuid akan error; dengan nullif hasilnya NULL → 0 baris (AC3).
-- Tidak ada policy TO PUBLIC: role tanpa policy (sys_relay, sys_fn, migrator) tidak melihat baris apa pun.

REVOKE ALL ON SCHEMA platform, iam, device FROM PUBLIC;
GRANT USAGE ON SCHEMA platform, iam, device TO app;
GRANT USAGE ON SCHEMA platform TO sys_relay;

-- ── Allowlist tanpa tenant_id: app hanya SELECT. migrator menulis baris level platform (seed/CLI, E1-seed.md).
ALTER TABLE platform.tenant ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self_read ON platform.tenant FOR SELECT TO app
  USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_platform_write ON platform.tenant TO migrator USING (true) WITH CHECK (true);
GRANT SELECT ON platform.tenant TO app;

ALTER TABLE platform.platform_setting ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_setting_read ON platform.platform_setting FOR SELECT TO app USING (true);
CREATE POLICY platform_setting_platform_write ON platform.platform_setting TO migrator
  USING (true) WITH CHECK (true);
GRANT SELECT ON platform.platform_setting TO app;

-- ── Tabel tenant: satu policy isolasi (USING = WITH CHECK) untuk app.
ALTER TABLE platform.idempotency_record ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.idempotency_record TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.idempotency_record TO app;

-- Append-only bagi app: tanpa UPDATE/DELETE.
ALTER TABLE platform.audit_log ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.audit_log TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON platform.audit_log TO app;

-- Outbox: app menulis event di transaksi bisnis; sys_relay (ADR-001 §7) hanya membaca dan menerbitkan.
ALTER TABLE platform.outbox_event ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.outbox_event TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON platform.outbox_event TO app;
CREATE POLICY relay_read ON platform.outbox_event FOR SELECT TO sys_relay USING (true);
CREATE POLICY relay_publish ON platform.outbox_event FOR UPDATE TO sys_relay
  USING (seq IS NULL)
  WITH CHECK (seq IS NOT NULL AND published_at IS NOT NULL);
GRANT SELECT, UPDATE (seq, published_at) ON platform.outbox_event TO sys_relay;
GRANT USAGE ON SEQUENCE platform.outbox_event_seq TO sys_relay;

-- ── iam
ALTER TABLE iam.outlet ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam.outlet TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON iam.outlet TO app;

ALTER TABLE iam."user" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam."user" TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON iam."user" TO app;

ALTER TABLE iam.role ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam.role TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON iam.role TO app;

ALTER TABLE iam.role_permission ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam.role_permission TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON iam.role_permission TO app;

ALTER TABLE iam.user_outlet_role ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam.user_outlet_role TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON iam.user_outlet_role TO app;

-- ── device
ALTER TABLE device.device ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON device.device TO app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON device.device TO app;
