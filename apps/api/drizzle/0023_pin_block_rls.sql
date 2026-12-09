-- CORE_IAM-002 · iam.pin_device_throttle: RLS + FORCE, `app` SELECT/INSERT/UPDATE (tanpa DELETE: jendela direset lewat
-- upsert). Default Katalog setelan ERD §5 (pola 0014; nilai di luar rentang dibaca sebagai default oleh PlatformSettings).
-- Dijalankan sebagai `migrator`.
ALTER TABLE iam.pin_device_throttle ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON iam.pin_device_throttle TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON iam.pin_device_throttle TO app;
--> statement-breakpoint
INSERT INTO platform.platform_setting (key, value, updated_by) VALUES
  ('auth.pin_max_consecutive_failures', '10', 'migration'),
  ('auth.pin_device_max_failures', '20', 'migration')
  ON CONFLICT (key) DO NOTHING;
