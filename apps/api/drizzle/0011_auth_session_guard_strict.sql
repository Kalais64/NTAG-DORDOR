-- PLATFORM-005 (temuan minor supervisor atas #27) · trigger iam.auth_session diperketat. Dijalankan `migrator`.
-- Kolom jejak hanya berubah bersama transisi status miliknya (ERD §3):
--   rotated_at  : hanya bersama active → rotated
--   revoked_at  : hanya bersama (active | rotated) → revoked
--   grace_used  : false → true hanya pada baris yang sudah rotated (dan tetap rotated); tidak pernah kembali false
-- Baris baru selalu `active` tanpa jejak (terbit = login/rotasi), sehingga jejak tidak bisa "diisi" lewat INSERT.

CREATE OR REPLACE FUNCTION iam.auth_session_transition_guard() RETURNS trigger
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
  -- Status: active → rotated → revoked, active → revoked (atau tetap).
  IF NOT (NEW.status = OLD.status
          OR (OLD.status = 'active' AND NEW.status IN ('rotated', 'revoked'))
          OR (OLD.status = 'rotated' AND NEW.status = 'revoked')) THEN
    RAISE EXCEPTION 'auth_session %: transisi % → % ditolak', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.rotated_at IS DISTINCT FROM OLD.rotated_at
     AND NOT (OLD.status = 'active' AND NEW.status = 'rotated') THEN
    RAISE EXCEPTION 'auth_session %: rotated_at hanya bersama active → rotated', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
     AND NOT (OLD.status <> 'revoked' AND NEW.status = 'revoked') THEN
    RAISE EXCEPTION 'auth_session %: revoked_at hanya bersama → revoked', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.grace_used AND NOT NEW.grace_used THEN
    RAISE EXCEPTION 'auth_session % grace_used tidak bisa direset', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.grace_used AND NOT OLD.grace_used
     AND NOT (OLD.status = 'rotated' AND NEW.status = 'rotated') THEN
    RAISE EXCEPTION 'auth_session %: grace_used hanya pada baris rotated', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.auth_session_insert_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.status <> 'active' OR NEW.grace_used OR NEW.rotated_at IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'auth_session baru harus active tanpa rotated_at/revoked_at/grace_used'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION iam.auth_session_insert_guard() FROM PUBLIC;
CREATE TRIGGER auth_session_insert_guard BEFORE INSERT ON iam.auth_session
  FOR EACH ROW EXECUTE FUNCTION iam.auth_session_insert_guard();
