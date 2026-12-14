-- CORE_IAM-006 · QA-I006-02 (putusan supervisor): mode wajib memverifikasi `currentPassword` terhadap `password_hash`
-- tersimpan (argon2id atas NFC di API, sama dengan login), jadi `same_as_current` berbasis data server dan sandi sementara
-- tidak bisa dipertahankan lewat `currentPassword` palsu. Dijalankan `migrator`; dipanggil hanya dari `platform/account/`.

-- ── account_forced_password_hash(ticketJti, accountId, tokenVersion): hash HANYA atas grant tiket ganti sandi yang belum
-- dikonsumsi & belum kedaluwarsa milik akun itu, akun `active` + `must_change_password` + `token_version` sama. Hanya
-- membaca: hitungan gagal/kunci TIDAK bertambah (bukti = tiket; salah → API menghanguskan tiket tanpa pengganti, 401).
CREATE FUNCTION platform.account_forced_password_hash(p_jti uuid, p_account uuid, p_token_version integer)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_hash text;
BEGIN
  IF platform.current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'account_forced_password_hash: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  SELECT a.password_hash INTO v_hash
    FROM platform.account_login_grant g JOIN platform.account a ON a.id = g.account_id
   WHERE g.id = p_jti AND g.kind = 'ticket' AND g.account_id = p_account AND g.consumed_at IS NULL
     AND g.expires_at > now() AND a.status = 'active' AND a.must_change_password
     AND a.token_version = p_token_version;
  IF v_hash IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  RETURN jsonb_build_object('ok', true, 'passwordHash', v_hash);
END
$fn$;

-- Urutan wajib (Adendum 1 §3): REVOKE PUBLIC → EXECUTE app → CREATE sementara → alih pemilik.
REVOKE ALL ON FUNCTION platform.account_forced_password_hash(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.account_forced_password_hash(uuid, uuid, integer) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.account_forced_password_hash(uuid, uuid, integer) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
