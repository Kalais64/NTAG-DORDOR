-- PLATFORM-004 · RLS/policy/GRANT tabel provisioning + fungsi platform.provision_tenant (ADR-002 + Adendum 1).
-- Dijalankan sebagai `migrator`. `sys_fn` (NOLOGIN NOBYPASSRLS) hanya mendapat kolom/aksi yang dipakai fungsinya;
-- policy TO sys_fn memakai konteks transaksi pemanggil (withTenant(forProvisioning()) → app.tenant_id).

-- ── UUIDv7 di SQL (PG16 belum punya uuidv7()): 48 bit milidetik menimpa awal UUIDv4, nibble versi 4 → 7.
CREATE FUNCTION platform.uuid_v7() RETURNS uuid
  LANGUAGE sql VOLATILE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$ SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING
          substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6),
          52, 1), 53, 1), 'hex')::uuid $$;
REVOKE ALL ON FUNCTION platform.uuid_v7() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.uuid_v7() TO sys_fn;

GRANT USAGE ON SCHEMA platform TO sys_fn;
GRANT EXECUTE ON FUNCTION platform.current_tenant_id() TO sys_fn;

-- ── platform.tenant: sys_fn hanya INSERT baris tenant konteks berstatus trial (tanpa SELECT/UPDATE).
CREATE POLICY tenant_provision ON platform.tenant FOR INSERT TO sys_fn
  WITH CHECK (id = platform.current_tenant_id() AND status = 'trial');
GRANT INSERT (id, code, name, status) ON platform.tenant TO sys_fn;

-- ── platform.subscription (tenant): app membaca miliknya; sys_fn menulis langganan trial tenant konteks.
ALTER TABLE platform.subscription ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.subscription TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
GRANT SELECT ON platform.subscription TO app;
CREATE POLICY subscription_provision ON platform.subscription FOR INSERT TO sys_fn
  WITH CHECK (tenant_id = platform.current_tenant_id() AND status = 'trial');
GRANT INSERT (id, tenant_id, status, outlet_quota) ON platform.subscription TO sys_fn;

-- ── platform.account (allowlist, tanpa tenant_id): app tanpa hak apa pun. sys_fn membaca id/email/status
-- (bukan password_hash) untuk memakai ulang akun, dan hanya membuat akun aktif berkata sandi sementara.
ALTER TABLE platform.account ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY account_provision_read ON platform.account FOR SELECT TO sys_fn USING (true);
CREATE POLICY account_provision_insert ON platform.account FOR INSERT TO sys_fn
  WITH CHECK (must_change_password AND status = 'active');
GRANT SELECT (id, email, status),
      INSERT (id, email, password_hash, must_change_password, status) ON platform.account TO sys_fn;

-- ── platform.user_tenant_membership (tenant)
ALTER TABLE platform.user_tenant_membership ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.user_tenant_membership TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
GRANT SELECT ON platform.user_tenant_membership TO app;
CREATE POLICY membership_provision ON platform.user_tenant_membership FOR INSERT TO sys_fn
  WITH CHECK (tenant_id = platform.current_tenant_id() AND status = 'active');
GRANT INSERT (id, tenant_id, account_id, user_id, status) ON platform.user_tenant_membership TO sys_fn;

-- ── platform.audit_log: rate-limit membaca hanya baris action miliknya, kolom action/occurred_at saja.
CREATE POLICY provision_audit_read ON platform.audit_log FOR SELECT TO sys_fn
  USING (action = 'tenant.provision');
CREATE POLICY provision_audit_insert ON platform.audit_log FOR INSERT TO sys_fn
  WITH CHECK (tenant_id = platform.current_tenant_id() AND action = 'tenant.provision'
              AND actor_label = 'platform-cli');
GRANT SELECT (action, occurred_at),
      INSERT (id, tenant_id, actor_label, action, result, entity_type, entity_id, after, reason)
  ON platform.audit_log TO sys_fn;

-- ── platform.platform_setting: sys_fn hanya kunci provisioning.*; default ERD §5 (5/jam, rentang 1–50).
CREATE POLICY provisioning_setting_read ON platform.platform_setting FOR SELECT TO sys_fn
  USING (key LIKE 'provisioning.%');
GRANT SELECT (key, value) ON platform.platform_setting TO sys_fn;
INSERT INTO platform.platform_setting (key, value, updated_by)
  VALUES ('provisioning.max_per_hour', '5', 'migration')
  ON CONFLICT (key) DO NOTHING;

-- ── Fungsi. Penolakan bisnis lewat nilai kembali + audit `rejected` (bukan RAISE, agar audit tersimpan dan
-- terhitung rate-limit). Tulis tanpa SELECT dulu: ON CONFLICT DO NOTHING + ROW_COUNT.
CREATE FUNCTION platform.provision_tenant(
  p_tenant_id uuid, p_code text, p_name text, p_owner_email text,
  p_owner_password_hash text, p_owner_user_id uuid, p_note text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_ctx uuid;
  v_email text := lower(btrim(coalesce(p_owner_email, '')));
  v_limit integer;
  v_recent integer;
  v_reject text;
  v_rows integer;
  v_account uuid;
  v_created boolean := false;
BEGIN
  -- (a) Pernyataan pertama: kunci tetap action `tenant.provision`; sesi paralel antre sebelum menghitung.
  PERFORM pg_catalog.pg_advisory_xact_lock(4004001);
  v_ctx := platform.current_tenant_id();
  IF v_ctx IS NULL THEN
    RAISE EXCEPTION 'provision_tenant: konteks tenant kosong' USING ERRCODE = '42501';
  END IF;

  <<checks>>
  BEGIN
    -- (b) Rate-limit sebelum validasi; menghitung juga penolakan.
    SELECT least(greatest(coalesce((SELECT (s.value #>> '{}')::integer FROM platform.platform_setting s
                                     WHERE s.key = 'provisioning.max_per_hour'), 5), 1), 50)
      INTO v_limit;
    SELECT count(*) INTO v_recent FROM platform.audit_log a
     WHERE a.action = 'tenant.provision' AND a.occurred_at > now() - interval '1 hour';
    IF v_recent >= v_limit THEN v_reject := 'RATE_LIMITED'; EXIT checks; END IF;

    -- (c) Validasi (cermin ProvisionTenantInputSchema di @seduhin/contracts).
    IF p_tenant_id IS DISTINCT FROM v_ctx THEN v_reject := 'TENANT_ID_MISMATCH'; EXIT checks; END IF;
    IF p_code IS NULL OR p_code !~ '^[A-Z0-9]{2,12}$'
       OR length(btrim(coalesce(p_name, ''))) NOT BETWEEN 1 AND 80
       OR length(v_email) > 254
       OR v_email !~ '^([-a-z0-9_''+]+\.)*[-a-z0-9_''+]*[-a-z0-9_+]@([a-z0-9][-a-z0-9]*\.)+[a-z]{2,}$'
       OR p_owner_password_hash IS NULL OR left(p_owner_password_hash, 10) <> '$argon2id$'
       OR p_owner_user_id IS NULL
       OR length(btrim(coalesce(p_note, ''))) NOT BETWEEN 1 AND 200 THEN
      v_reject := 'VALIDATION'; EXIT checks;
    END IF;

    -- (d) Tulis. id atau kode (tanpa beda huruf) sudah ada → 0 baris → TENANT_CONFLICT, tanpa unique_violation.
    INSERT INTO platform.tenant (id, code, name, status)
      VALUES (p_tenant_id, p_code, btrim(p_name), 'trial')
      ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN v_reject := 'TENANT_CONFLICT'; EXIT checks; END IF;

    INSERT INTO platform.subscription (id, tenant_id, status, outlet_quota)
      VALUES (platform.uuid_v7(), p_tenant_id, 'trial', 1);

    v_account := platform.uuid_v7();
    INSERT INTO platform.account (id, email, password_hash, must_change_password, status)
      VALUES (v_account, v_email, p_owner_password_hash, true, 'active')
      ON CONFLICT (email) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_created := v_rows = 1;
    IF NOT v_created THEN -- akun dipakai ulang; kata sandinya tidak disentuh
      SELECT a.id INTO STRICT v_account FROM platform.account a WHERE a.email = v_email;
    END IF;

    INSERT INTO platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
      VALUES (platform.uuid_v7(), p_tenant_id, v_account, p_owner_user_id, 'active');
  END checks;

  INSERT INTO platform.audit_log
    (id, tenant_id, actor_label, action, result, entity_type, entity_id, after, reason)
  VALUES (
    platform.uuid_v7(), v_ctx, 'platform-cli', 'tenant.provision',
    (CASE WHEN v_reject IS NULL THEN 'ok' ELSE 'rejected' END)::platform.audit_result,
    'tenant', v_ctx::text,
    jsonb_strip_nulls(jsonb_build_object(
      'code', left(p_code, 40), 'name', left(p_name, 80), 'rejectCode', v_reject,
      'accountId', CASE WHEN v_reject IS NULL THEN v_account END,
      'accountCreated', CASE WHEN v_reject IS NULL THEN v_created END)),
    left(nullif(btrim(coalesce(p_note, '')), ''), 200));

  IF v_reject IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_reject);
  END IF;
  RETURN jsonb_build_object('ok', true, 'accountId', v_account, 'accountCreated', v_created);
END
$fn$;

-- Urutan wajib (Adendum 1 §3): EXECUTE → CREATE sementara → alih pemilik → cabut CREATE.
REVOKE ALL ON FUNCTION platform.provision_tenant(uuid, text, text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.provision_tenant(uuid, text, text, text, text, uuid, text) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.provision_tenant(uuid, text, text, text, text, uuid, text) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
