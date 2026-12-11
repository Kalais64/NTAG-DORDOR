-- CORE_IAM-006 · ganti kata sandi (ADR-002 Adendum 3 butir 5c, 7 + Amandemen 1). Dijalankan `migrator`. Dipanggil hanya dari
-- `platform/account/` (test sumber). Mode wajib: SATU statement autocommit TANPA konteks tenant (audit UUID nol). Mode sukarela:
-- di dalam transaksi `withTenant` sesi (kunci family → fungsi ini → cabut → sesi baru), audit di tenant sesi, aktor = user sesi.

-- ── Hak sempit sys_fn (app tetap tanpa hak apa pun di account).
GRANT UPDATE (password_hash, must_change_password, token_version, password_changed_at) ON platform.account TO sys_fn;
GRANT INSERT (actor_user_id) ON platform.audit_log TO sys_fn;

ALTER POLICY login_setting_read ON platform.platform_setting
  USING (key IN ('auth.password_max_attempts', 'auth.password_lock_minutes', 'auth.password_min_length'));
INSERT INTO platform.platform_setting (key, value, updated_by) VALUES ('auth.password_min_length', '15', 'migration')
  ON CONFLICT (key) DO NOTHING;

-- Audit `account.password_change`: mode wajib → baris UUID nol (sentinel), mode sukarela → tenant konteks. Selalu tanpa label.
ALTER POLICY sentinel_audit_insert ON platform.audit_log
  WITH CHECK (tenant_id = '00000000-0000-0000-0000-000000000000'
              AND ((action = 'tenant.resolve' AND actor_label = 'platform-cli')
                   OR (action IN ('auth.password_locked', 'account.password_change')
                       AND actor_label IS NULL AND entity_type = 'account')));
CREATE POLICY password_change_audit_insert ON platform.audit_log FOR INSERT TO sys_fn
  WITH CHECK (tenant_id = platform.current_tenant_id() AND action = 'account.password_change'
              AND actor_label IS NULL AND entity_type = 'account');

-- ── account_password_min_length(): setelan `auth.password_min_length` (default 15, rentang 15–64; di luar → default).
CREATE FUNCTION platform.account_password_min_length() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform
  AS $$ SELECT platform.account_login_setting_('auth.password_min_length', 15, 15, 64) $$;

-- ── account_change_password(accountId, expectedTokenVersion, newHash): satu UPDATE atomik bersyarat `token_version`;
-- 0 baris → `STALE` (tiket/sesi usang, akun nonaktif, bukan anggota user sesi, atau mode wajib atas akun tanpa
-- `must_change_password`). Setiap panggilan diaudit (butir 7). Mode wajib (tanpa konteks tenant) hanya berlaku untuk akun
-- yang memang wajib ganti sandi: tanpa syarat ini `app` dapat menimpa sandi akun mana pun cukup dengan (id, token_version).
-- Di konteks tenant: akun harus keanggotaan aktif tenant itu dengan user = `app.user_id` sesi. Tanpa konteks + >1
-- keanggotaan → tiket pilih brand baru (5 mnt), seperti `account_login_record`.
CREATE FUNCTION platform.account_change_password(p_account uuid, p_expected integer, p_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_tenant uuid := platform.current_tenant_id();
  v_user uuid;
  v_ver integer;
  v_members jsonb;
  v_ticket uuid;
BEGIN
  IF p_hash IS NULL OR left(p_hash, 10) <> '$argon2id$' THEN
    RAISE EXCEPTION 'account_change_password: hash harus argon2id' USING ERRCODE = '22023';
  END IF;
  IF v_tenant IS NOT NULL THEN
    SELECT m.user_id INTO v_user FROM platform.user_tenant_membership m
     WHERE m.account_id = p_account AND m.tenant_id = v_tenant AND m.status = 'active'
       AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid;
  END IF;
  IF v_tenant IS NULL OR v_user IS NOT NULL THEN
    UPDATE platform.account
       SET password_hash = p_hash, must_change_password = false, token_version = token_version + 1,
           password_changed_at = now(), failed_login_count = 0
     WHERE id = p_account AND token_version = p_expected AND status = 'active'
       AND (v_tenant IS NOT NULL OR must_change_password)
    RETURNING token_version INTO v_ver;
  END IF;
  INSERT INTO platform.audit_log (id, tenant_id, actor_user_id, action, result, entity_type, entity_id, after)
  VALUES (platform.uuid_v7(), coalesce(v_tenant, '00000000-0000-0000-0000-000000000000'), v_user,
          'account.password_change', (CASE WHEN v_ver IS NULL THEN 'rejected' ELSE 'ok' END)::platform.audit_result,
          'account', p_account::text,
          jsonb_build_object('mode', CASE WHEN v_tenant IS NULL THEN 'forced' ELSE 'voluntary' END,
                             'tokenVersion', coalesce(v_ver, p_expected)));
  IF v_ver IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'STALE'); END IF;

  v_members := platform.account_memberships_(p_account);
  IF v_tenant IS NULL AND jsonb_array_length(v_members) > 1 THEN
    v_ticket := gen_random_uuid();
    INSERT INTO platform.account_login_grant (id, kind, account_id, expires_at)
      VALUES (v_ticket, 'ticket', p_account, now() + interval '5 minutes');
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('ok', true, 'accountId', p_account, 'tokenVersion', v_ver,
    'memberships', v_members, 'ticketJti', v_ticket));
END
$fn$;

-- Urutan wajib (Adendum 1 §3): REVOKE PUBLIC → EXECUTE app → CREATE sementara → alih pemilik.
REVOKE ALL ON FUNCTION platform.account_password_min_length(),
  platform.account_change_password(uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.account_password_min_length(),
  platform.account_change_password(uuid, integer, text) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.account_password_min_length() OWNER TO sys_fn;
ALTER FUNCTION platform.account_change_password(uuid, integer, text) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
