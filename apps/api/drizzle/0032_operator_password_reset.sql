-- CORE_IAM-008 · reset kata sandi oleh operator (CLI `account:reset-password --tenant-code`, ADR-002 Adendum 2–3).
-- Dijalankan `migrator`. Dipanggil di dalam `withTenant(forOperator)` sesudah kunci `platform-cli` + kunci family backoffice
-- tenant, hanya dari `platform/provisioning/` (test sumber). Hak kolom yang dipakai sudah ada (0005, 0025, 0031).

-- ── Audit `account.password_reset`: hanya tenant konteks, berlabel CLI. Baca untuk rate-limit: tenant konteks saja,
-- penolakan RATE_LIMITED tidak terlihat (tidak ikut dihitung, agar penolakan tidak memperpanjang blokir).
CREATE POLICY reset_audit_insert ON platform.audit_log FOR INSERT TO sys_fn
  WITH CHECK (tenant_id = platform.current_tenant_id() AND action = 'account.password_reset'
              AND actor_label = 'platform-cli' AND entity_type = 'account');
CREATE POLICY reset_audit_read ON platform.audit_log FOR SELECT TO sys_fn
  USING (tenant_id = platform.current_tenant_id() AND action = 'account.password_reset'
         AND (after ->> 'rejectCode') IS DISTINCT FROM 'RATE_LIMITED');

-- ── Setelan `cli.password_reset_max_per_hour` (ERD Katalog setelan: default 10, rentang 1–50; di luar → default).
CREATE POLICY reset_setting_read ON platform.platform_setting FOR SELECT TO sys_fn
  USING (key = 'cli.password_reset_max_per_hour');
INSERT INTO platform.platform_setting (key, value, updated_by) VALUES ('cli.password_reset_max_per_hour', '10', 'migration')
  ON CONFLICT (key) DO NOTHING;

-- ── account_reset_password(email, newHash, note, multiTenantAck). Pola ADR-002: kunci per action (per tenant) →
-- rate-limit → validasi → tulis; penolakan lewat nilai kembali + audit `rejected`. Hanya konteks operator (tenant tanpa
-- user; konteks token selalu membawa `app.user_id`). Akun harus keanggotaan aktif tenant konteks; keanggotaan aktif di
-- tenant lain (tidak `closed`) butuh ack. Sukses: sandi sementara wajib diganti, `token_version`+1, kunci login dibuka,
-- semua grant (challenge/tiket) yang belum terpakai dikonsumsi. Sandi/hash tidak pernah masuk audit.
CREATE FUNCTION platform.account_reset_password(p_email text, p_new_hash text, p_note text, p_multi_tenant_ack boolean)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_tenant uuid := platform.current_tenant_id();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_note text := btrim(coalesce(p_note, ''));
  v_reject text;
  v_account uuid;
  v_user uuid;
  v_others integer := 0;
  v_ver integer;
BEGIN
  IF v_tenant IS NULL OR coalesce(current_setting('app.user_id', true), '') <> '' THEN
    RAISE EXCEPTION 'account_reset_password: hanya konteks operator tenant' USING ERRCODE = '42501';
  END IF;
  IF p_new_hash IS NULL OR left(p_new_hash, 10) <> '$argon2id$' THEN
    RAISE EXCEPTION 'account_reset_password: hash harus argon2id' USING ERRCODE = '22023';
  END IF;
  IF length(v_note) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'account_reset_password: note 1-200 karakter' USING ERRCODE = '22023';
  END IF;
  -- (a) Kunci per action per tenant: reset paralel di tenant yang sama menghitung batas secara berurutan.
  PERFORM pg_advisory_xact_lock(hashtextextended('account.password_reset:' || v_tenant::text, 0));

  <<checks>>
  BEGIN
    -- (b) Rate-limit per tenant konteks (policy reset_audit_read: tenant ini, tanpa penolakan RATE_LIMITED).
    IF (SELECT count(*) FROM platform.audit_log a
         WHERE a.action = 'account.password_reset' AND a.occurred_at > now() - interval '1 hour')
       >= platform.account_login_setting_('cli.password_reset_max_per_hour', 10, 1, 50) THEN
      v_reject := 'RATE_LIMITED'; EXIT checks;
    END IF;
    -- (c) Hanya akun aktif dengan keanggotaan aktif di tenant konteks; selain itu tidak ditemukan.
    SELECT a.id, m.user_id INTO v_account, v_user
      FROM platform.account a
      JOIN platform.user_tenant_membership m
        ON m.account_id = a.id AND m.tenant_id = v_tenant AND m.status = 'active'
     WHERE a.email = v_email AND length(v_email) <= 254 AND a.status = 'active';
    IF v_account IS NULL THEN v_reject := 'NOT_FOUND'; EXIT checks; END IF;
    SELECT count(*) INTO v_others
      FROM platform.user_tenant_membership m JOIN platform.tenant t ON t.id = m.tenant_id
     WHERE m.account_id = v_account AND m.status = 'active' AND m.tenant_id <> v_tenant AND t.status <> 'closed';
    IF v_others > 0 AND NOT coalesce(p_multi_tenant_ack, false) THEN
      v_reject := 'MULTI_TENANT_ACCOUNT'; EXIT checks;
    END IF;
    -- (d) Tulis.
    UPDATE platform.account
       SET password_hash = p_new_hash, must_change_password = true, token_version = token_version + 1,
           failed_login_count = 0, login_locked_until = NULL, password_changed_at = now()
     WHERE id = v_account AND status = 'active'
    RETURNING token_version INTO v_ver;
    IF v_ver IS NULL THEN v_reject := 'NOT_FOUND'; EXIT checks; END IF;
    UPDATE platform.account_login_grant SET consumed_at = now()
     WHERE account_id = v_account AND consumed_at IS NULL;
  END checks;

  -- NOT_FOUND/RATE_LIMITED: entity UUID nol (akun di tenant lain tidak dibocorkan ke audit tenant ini).
  INSERT INTO platform.audit_log
    (id, tenant_id, actor_label, action, result, entity_type, entity_id, after, reason)
  VALUES (
    platform.uuid_v7(), v_tenant, 'platform-cli', 'account.password_reset',
    (CASE WHEN v_reject IS NULL THEN 'ok' ELSE 'rejected' END)::platform.audit_result, 'account',
    coalesce(CASE WHEN v_reject IS DISTINCT FROM 'NOT_FOUND' THEN v_account END,
             '00000000-0000-0000-0000-000000000000')::text,
    jsonb_strip_nulls(jsonb_build_object(
      'rejectCode', v_reject, 'userId', CASE WHEN v_reject IS NULL THEN v_user END, 'tokenVersion', v_ver,
      'multiTenant', CASE WHEN v_reject IS NULL THEN v_others > 0 END,
      'otherTenantCount', CASE WHEN v_others > 0 THEN v_others END)),
    v_note);

  IF v_reject IS NOT NULL THEN
    RETURN jsonb_strip_nulls(jsonb_build_object('ok', false, 'code', v_reject,
      'otherTenantCount', CASE WHEN v_reject = 'MULTI_TENANT_ACCOUNT' THEN v_others END));
  END IF;
  RETURN jsonb_build_object('ok', true, 'accountId', v_account, 'userId', v_user, 'tokenVersion', v_ver,
    'multiTenant', v_others > 0);
END
$fn$;

-- Urutan wajib (Adendum 1 §3): REVOKE PUBLIC → EXECUTE app → CREATE sementara → alih pemilik.
REVOKE ALL ON FUNCTION platform.account_reset_password(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.account_reset_password(text, text, text, boolean) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.account_reset_password(text, text, text, boolean) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
