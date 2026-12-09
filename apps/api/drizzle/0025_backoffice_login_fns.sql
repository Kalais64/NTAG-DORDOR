-- CORE_IAM-005 · login backoffice (ADR-002 Adendum 3 butir 2, 4–9). Dijalankan `migrator`. Fungsi `account_*` dipanggil
-- sebagai SATU statement autocommit di pool `app` TANPA konteks tenant (sebelum withTenant(forLogin)), jadi hitungan
-- gagal, kunci, dan audit sentinel tidak ikut rollback. Hanya `platform/account/` yang memanggil (test sumber).

-- ── iam.auth_session: kolom akun ikut tetap sejak terbit (trigger 0011 + account_id/account_token_version).
CREATE OR REPLACE FUNCTION iam.auth_session_transition_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.user_id, NEW.device_id, NEW.kind, NEW.family_id, NEW.refresh_token_hash,
      NEW.expires_at, NEW.family_expires_at, NEW.created_at, NEW.account_id, NEW.account_token_version)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.user_id, OLD.device_id, OLD.kind, OLD.family_id, OLD.refresh_token_hash,
      OLD.expires_at, OLD.family_expires_at, OLD.created_at, OLD.account_id, OLD.account_token_version) THEN
    RAISE EXCEPTION 'auth_session %: hanya kolom status yang boleh diubah', OLD.id USING ERRCODE = 'check_violation';
  END IF;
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

-- ── Hak sempit sys_fn (app tetap tanpa hak apa pun di account / account_login_grant).
CREATE POLICY account_login_update ON platform.account FOR UPDATE TO sys_fn USING (true) WITH CHECK (true);
GRANT SELECT (password_hash, must_change_password, failed_login_count, login_locked_until, token_version),
      UPDATE (failed_login_count, login_locked_until) ON platform.account TO sys_fn;

ALTER TABLE platform.account_login_grant ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY login_grant_insert ON platform.account_login_grant FOR INSERT TO sys_fn
  WITH CHECK (consumed_at IS NULL);
CREATE POLICY login_grant_read ON platform.account_login_grant FOR SELECT TO sys_fn USING (true);
CREATE POLICY login_grant_consume ON platform.account_login_grant FOR UPDATE TO sys_fn
  USING (consumed_at IS NULL) WITH CHECK (consumed_at IS NOT NULL);
GRANT SELECT (id, kind, account_id, expires_at, consumed_at), INSERT (id, kind, account_id, expires_at),
      UPDATE (consumed_at) ON platform.account_login_grant TO sys_fn;

CREATE POLICY membership_login_read ON platform.user_tenant_membership FOR SELECT TO sys_fn
  USING (status = 'active');
GRANT SELECT (tenant_id, account_id, user_id, status) ON platform.user_tenant_membership TO sys_fn;
GRANT SELECT (name, status) ON platform.tenant TO sys_fn; -- policy tenant_resolve_read (0013) sudah USING (true)

CREATE POLICY login_setting_read ON platform.platform_setting FOR SELECT TO sys_fn
  USING (key IN ('auth.password_max_attempts', 'auth.password_lock_minutes'));
INSERT INTO platform.platform_setting (key, value, updated_by) VALUES
  ('auth.password_max_attempts', '10', 'migration'),
  ('auth.password_lock_minutes', '15', 'migration'),
  ('auth.backoffice_refresh_idle_hours', '168', 'migration'),
  ('auth.backoffice_session_max_hours', '720', 'migration')
  ON CONFLICT (key) DO NOTHING;

-- Audit sentinel UUID nol: daftar action sys_fn diperluas dengan `auth.password_locked` (Adendum 3 butir 2b).
ALTER POLICY sentinel_audit_insert ON platform.audit_log
  WITH CHECK (tenant_id = '00000000-0000-0000-0000-000000000000'
              AND ((action = 'tenant.resolve' AND actor_label = 'platform-cli')
                   OR (action = 'auth.password_locked' AND actor_label IS NULL AND entity_type = 'account')));

-- ── Pembantu internal (bukan SECURITY DEFINER, tanpa EXECUTE untuk app): keanggotaan aktif pada tenant tidak `closed`.
CREATE FUNCTION platform.account_memberships_(p_account uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, platform
  AS $$ SELECT coalesce(jsonb_agg(jsonb_build_object('tenantId', m.tenant_id, 'userId', m.user_id,
                                   'tenantName', t.name, 'tenantStatus', t.status) ORDER BY t.name, m.tenant_id), '[]')
          FROM platform.user_tenant_membership m JOIN platform.tenant t ON t.id = m.tenant_id
         WHERE m.account_id = p_account AND m.status = 'active' AND t.status <> 'closed' $$;

-- Kunci akun bila hitungan mencapai batas; audit hanya oleh UPDATE yang benar-benar mengisi kunci (paralel = sekali).
CREATE FUNCTION platform.account_login_lock_(p_account uuid, p_max integer, p_minutes integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, platform
AS $fn$
DECLARE v_until timestamptz;
BEGIN
  UPDATE platform.account SET failed_login_count = 0, login_locked_until = now() + make_interval(mins => p_minutes)
   WHERE id = p_account AND failed_login_count >= p_max AND (login_locked_until IS NULL OR login_locked_until <= now())
  RETURNING login_locked_until INTO v_until;
  IF v_until IS NULL THEN RETURN false; END IF;
  INSERT INTO platform.audit_log (id, tenant_id, action, result, entity_type, entity_id, after)
  VALUES (platform.uuid_v7(), '00000000-0000-0000-0000-000000000000', 'auth.password_locked', 'ok', 'account',
          p_account::text, jsonb_build_object('lockedUntil', v_until, 'maxAttempts', p_max));
  RETURN true;
END
$fn$;

-- Setelan login (Katalog ERD §5); nilai bukan angka / di luar rentang → default.
CREATE FUNCTION platform.account_login_setting_(p_key text, p_default integer, p_min integer, p_max integer)
  RETURNS integer LANGUAGE sql STABLE SET search_path = pg_catalog, platform
  AS $$ SELECT coalesce((SELECT CASE WHEN jsonb_typeof(s.value) = 'number' AND (s.value #>> '{}')::numeric
                                          BETWEEN p_min AND p_max THEN (s.value #>> '{}')::numeric::integer END
                           FROM platform.platform_setting s WHERE s.key = p_key), p_default) $$;

-- ── account_login_lookup(email): hash + challenge 60 dtk HANYA untuk akun active tidak terkunci; hitungan dinaikkan
-- sebelum hash keluar (pesimis). `reason` hanya untuk log aplikasi (respons API selalu seragam, butir 8).
CREATE FUNCTION platform.account_login_lookup(p_email text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_max integer := platform.account_login_setting_('auth.password_max_attempts', 10, 5, 100);
  v_min integer := platform.account_login_setting_('auth.password_lock_minutes', 15, 5, 1440);
  v_id uuid;
  v_status platform.account_status;
  v_hash text;
  v_challenge uuid := gen_random_uuid();
BEGIN
  IF platform.current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'account_login_lookup: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  SELECT a.id, a.status INTO v_id, v_status FROM platform.account a
   WHERE a.email = v_email AND length(v_email) <= 254;
  IF v_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'unknown'); END IF;
  IF v_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'reason', 'disabled'); END IF;

  UPDATE platform.account SET failed_login_count = failed_login_count + 1
   WHERE id = v_id AND status = 'active' AND (login_locked_until IS NULL OR login_locked_until <= now())
  RETURNING password_hash INTO v_hash;
  -- Terkunci, atau hitungan melewati batas tanpa `record` (crash/paralel) → kunci sekarang, tanpa hash.
  IF v_hash IS NULL OR platform.account_login_lock_(v_id, v_max + 1, v_min) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'locked');
  END IF;
  INSERT INTO platform.account_login_grant (id, kind, account_id, expires_at)
    VALUES (v_challenge, 'challenge', v_id, now() + interval '60 seconds');
  RETURN jsonb_build_object('ok', true, 'challengeId', v_challenge, 'passwordHash', v_hash);
END
$fn$;

-- ── account_login_record(challenge, success): akun dari challenge yang dikonsumsi atomik, bukan dari argumen.
CREATE FUNCTION platform.account_login_record(p_challenge uuid, p_success boolean) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_max integer := platform.account_login_setting_('auth.password_max_attempts', 10, 5, 100);
  v_min integer := platform.account_login_setting_('auth.password_lock_minutes', 15, 5, 1440);
  v_acc_id uuid;
  v_must boolean;
  v_ver integer;
  v_members jsonb;
  v_ticket uuid;
BEGIN
  IF platform.current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'account_login_record: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  UPDATE platform.account_login_grant SET consumed_at = now()
   WHERE id = p_challenge AND kind = 'challenge' AND consumed_at IS NULL AND expires_at > now()
  RETURNING account_id INTO v_acc_id;
  IF v_acc_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_challenge'); END IF;

  IF NOT coalesce(p_success, false) THEN
    PERFORM platform.account_login_lock_(v_acc_id, v_max, v_min);
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_password');
  END IF;
  -- Dikunci/dinonaktifkan di antara lookup dan record → bukan sukses.
  UPDATE platform.account SET failed_login_count = 0
   WHERE id = v_acc_id AND status = 'active' AND (login_locked_until IS NULL OR login_locked_until <= now())
  RETURNING must_change_password, token_version INTO v_must, v_ver;
  IF v_ver IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'locked'); END IF;

  v_members := platform.account_memberships_(v_acc_id);
  IF v_must OR jsonb_array_length(v_members) > 1 THEN
    v_ticket := gen_random_uuid();
    INSERT INTO platform.account_login_grant (id, kind, account_id, expires_at)
      VALUES (v_ticket, 'ticket', v_acc_id, now() + interval '5 minutes');
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('ok', true, 'accountId', v_acc_id,
    'mustChangePassword', v_must, 'tokenVersion', v_ver,
    'memberships', v_members, 'ticketJti', v_ticket));
END
$fn$;

-- ── account_ticket_redeem(jti, aid, tokenVersion, next): tiket sekali pakai; `nextJti` mewarisi expires_at tiket asal.
CREATE FUNCTION platform.account_ticket_redeem(p_jti uuid, p_account uuid, p_token_version integer, p_next boolean)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_expires timestamptz;
  v_email text;
  v_next uuid;
BEGIN
  IF platform.current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'account_ticket_redeem: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  UPDATE platform.account_login_grant SET consumed_at = now()
   WHERE id = p_jti AND kind = 'ticket' AND account_id = p_account AND consumed_at IS NULL AND expires_at > now()
  RETURNING expires_at INTO v_expires;
  IF v_expires IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  SELECT a.email INTO v_email FROM platform.account a
   WHERE a.id = p_account AND a.status = 'active' AND a.token_version = p_token_version;
  IF v_email IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  IF coalesce(p_next, false) THEN
    v_next := gen_random_uuid();
    INSERT INTO platform.account_login_grant (id, kind, account_id, expires_at)
      VALUES (v_next, 'ticket', p_account, v_expires);
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('ok', true, 'accountId', p_account, 'tokenVersion', p_token_version,
    'email', v_email, 'memberships', platform.account_memberships_(p_account), 'nextJti', v_next));
END
$fn$;

-- ── account_auth_state(accountId): untuk `aid` dari token backoffice terverifikasi (refresh, ganti sandi sukarela).
CREATE FUNCTION platform.account_auth_state(p_account uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE v_out jsonb;
BEGIN
  IF platform.current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'account_auth_state: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('ok', true, 'status', a.status, 'tokenVersion', a.token_version, 'email', a.email)
    INTO v_out FROM platform.account a WHERE a.id = p_account;
  RETURN coalesce(v_out, jsonb_build_object('ok', false));
END
$fn$;

-- Urutan wajib (Adendum 1 §3): REVOKE PUBLIC → EXECUTE app (hanya fungsi publik) → CREATE sementara → alih pemilik.
REVOKE ALL ON FUNCTION platform.account_memberships_(uuid), platform.account_login_lock_(uuid, integer, integer),
  platform.account_login_setting_(text, integer, integer, integer), platform.account_login_lookup(text),
  platform.account_login_record(uuid, boolean), platform.account_ticket_redeem(uuid, uuid, integer, boolean),
  platform.account_auth_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.account_login_lookup(text), platform.account_login_record(uuid, boolean),
  platform.account_ticket_redeem(uuid, uuid, integer, boolean), platform.account_auth_state(uuid) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.account_memberships_(uuid) OWNER TO sys_fn;
ALTER FUNCTION platform.account_login_lock_(uuid, integer, integer) OWNER TO sys_fn;
ALTER FUNCTION platform.account_login_setting_(text, integer, integer, integer) OWNER TO sys_fn;
ALTER FUNCTION platform.account_login_lookup(text) OWNER TO sys_fn;
ALTER FUNCTION platform.account_login_record(uuid, boolean) OWNER TO sys_fn;
ALTER FUNCTION platform.account_ticket_redeem(uuid, uuid, integer, boolean) OWNER TO sys_fn;
ALTER FUNCTION platform.account_auth_state(uuid) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
