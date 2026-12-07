-- PLATFORM-005 · RLS + FORCE, policy, GRANT iam.auth_session (pola 0001_rls_grants.sql) + default setelan sesi POS.
-- Dijalankan sebagai `migrator`. Diuji oleh test/rls-catalog, grants, auth-refresh (*.int.test.ts).
-- app: SELECT/INSERT/UPDATE tanpa DELETE. Trigger menjaga (ERD §3): hanya kolom status yang boleh berubah (token,
-- pemilik, perangkat, family, kedaluwarsa tetap sejak terbit) dan transisi active → rotated → revoked, active → revoked.

ALTER TABLE iam.auth_session ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam.auth_session TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON iam.auth_session TO app;

CREATE FUNCTION iam.auth_session_transition_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.user_id, NEW.device_id, NEW.kind, NEW.family_id, NEW.refresh_token_hash,
      NEW.expires_at, NEW.family_expires_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.user_id, OLD.device_id, OLD.kind, OLD.family_id, OLD.refresh_token_hash,
      OLD.expires_at, OLD.family_expires_at, OLD.created_at) THEN
    RAISE EXCEPTION 'auth_session %: hanya kolom status yang boleh diubah', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'revoked'
     AND (NEW.status <> 'revoked' OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'auth_session % sudah revoked', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'rotated' AND NEW.status = 'active' THEN
    RAISE EXCEPTION 'auth_session % tidak bisa kembali active', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.grace_used AND NOT NEW.grace_used THEN
    RAISE EXCEPTION 'auth_session % grace_used tidak bisa direset', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.rotated_at IS NOT NULL AND NEW.rotated_at IS DISTINCT FROM OLD.rotated_at THEN
    RAISE EXCEPTION 'auth_session % rotated_at tidak bisa diubah', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION iam.auth_session_transition_guard() FROM PUBLIC;
CREATE TRIGGER auth_session_transition_guard BEFORE UPDATE ON iam.auth_session
  FOR EACH ROW EXECUTE FUNCTION iam.auth_session_transition_guard();

-- Default Katalog setelan ERD §5 (nilai di luar rentang dibaca sebagai default oleh PlatformSettings).
INSERT INTO platform.platform_setting (key, value, updated_by) VALUES
  ('auth.pos_refresh_idle_hours', '4', 'migration'),
  ('auth.pos_session_max_hours', '16', 'migration'),
  ('auth.refresh_reuse_grace_seconds', '30', 'migration')
  ON CONFLICT (key) DO NOTHING;
