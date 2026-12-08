-- PLATFORM-005 · QA-P005-01: pencabutan family atomik terhadap rotasi yang sedang berjalan. Dijalankan `migrator`.
-- Akar: UPDATE cabut family (READ COMMITTED) memakai snapshot awal statement, jadi token yang di-INSERT rotasi yang
-- commit belakangan tidak ikut dicabut. Perbaikan dua lapis:
--   1. Kunci family = advisory lock transaksi atas (tenant_id, family_id). AuthSessions mengambilnya sebelum membaca
--      ulang token / rotasi / cabut, jadi refresh & logout satu family berjalan berurutan.
--   2. Invarian di DB (berlaku untuk jalur kode apa pun): family yang punya baris `revoked` tidak punya baris hidup.
--      - BEFORE INSERT: ambil kunci family, tolak bila family sudah punya baris revoked (snapshot baru setelah kunci).
--      - AFTER UPDATE (baris → revoked): ambil kunci family, cabut sisa family dengan statement baru (snapshot baru,
--        menunggu INSERT yang sedang berjalan selesai karena INSERT memegang kunci yang sama sampai commit).
-- Kunci tidak tunduk RLS; kunci memuat tenant_id sehingga tabrakan lintas tenant hanya mungkin lewat tabrakan hash
-- 64-bit (dampak: menunggu sebentar, tanpa akses data). Fungsi SECURITY INVOKER: query di trigger tetap kena RLS.

CREATE FUNCTION iam.auth_session_family_lock(p_tenant_id uuid, p_family_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('iam.auth_session.family:' || p_tenant_id::text || ':' || p_family_id::text, 0));
END $$;
REVOKE ALL ON FUNCTION iam.auth_session_family_lock(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.auth_session_family_lock(uuid, uuid) TO app;

CREATE OR REPLACE FUNCTION iam.auth_session_insert_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.status <> 'active' OR NEW.grace_used OR NEW.rotated_at IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'auth_session baru harus active tanpa rotated_at/revoked_at/grace_used'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM iam.auth_session_family_lock(NEW.tenant_id, NEW.family_id);
  IF EXISTS (SELECT 1 FROM iam.auth_session s
              WHERE s.tenant_id = NEW.tenant_id AND s.family_id = NEW.family_id AND s.status = 'revoked') THEN
    RAISE EXCEPTION 'auth_session: family % sudah dicabut', NEW.family_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.auth_session_family_revoke() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM iam.auth_session_family_lock(NEW.tenant_id, NEW.family_id);
  UPDATE iam.auth_session s
     SET status = 'revoked', revoked_at = NEW.revoked_at, updated_at = now()
   WHERE s.tenant_id = NEW.tenant_id AND s.family_id = NEW.family_id AND s.status <> 'revoked';
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION iam.auth_session_family_revoke() FROM PUBLIC;
CREATE TRIGGER auth_session_family_revoke AFTER UPDATE OF status ON iam.auth_session
  FOR EACH ROW WHEN (NEW.status = 'revoked' AND OLD.status <> 'revoked')
  EXECUTE FUNCTION iam.auth_session_family_revoke();
