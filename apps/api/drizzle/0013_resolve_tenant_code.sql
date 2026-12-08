-- CORE_IAM-004 · resolver kode tenant untuk CLI operator (ADR-002 Adendum 2) + hak sempit sys_fn. Dijalankan `migrator`.
-- Dipanggil sebagai SATU statement autocommit di pool `app` TANPA konteks tenant (sebelum withTenant(forOperator)),
-- jadi audit `tenant.resolve` dan hitungan rate-limit tetap tersimpan walau transaksi bisnis sesudahnya rollback.

-- ── platform.tenant: sys_fn membaca id/code saja (cari kode → id).
CREATE POLICY tenant_resolve_read ON platform.tenant FOR SELECT TO sys_fn USING (true);
GRANT SELECT (id, code) ON platform.tenant TO sys_fn;

-- ── platform.audit_log: rate-limit membaca baris action ini saja (GRANT kolom action/occurred_at dari 0005); tulis
-- hanya `tenant.resolve` berlabel CLI untuk tenant yang ada. Kode tidak ditemukan / rate-limit → tenant_id UUID nol,
-- lewat policy sentinel terpisah (ADR-002 Adendum 3 draf, A.2: baris UUID nol hanya ditulis sys_fn, `action IN (…)`
-- diperluas story berikutnya). `app` tidak bisa: policy-nya tenant_id = konteks, dan konteks UUID nol ditolak.
CREATE POLICY resolve_audit_read ON platform.audit_log FOR SELECT TO sys_fn
  USING (action = 'tenant.resolve');
CREATE POLICY resolve_audit_insert ON platform.audit_log FOR INSERT TO sys_fn
  WITH CHECK (action = 'tenant.resolve' AND actor_label = 'platform-cli'
              AND EXISTS (SELECT 1 FROM platform.tenant t WHERE t.id = tenant_id));
CREATE POLICY sentinel_audit_insert ON platform.audit_log FOR INSERT TO sys_fn
  WITH CHECK (tenant_id = '00000000-0000-0000-0000-000000000000'
              AND action IN ('tenant.resolve') AND actor_label = 'platform-cli');

-- ── Sentinel UUID nol (review supervisor atas Adendum 3 A.2):
-- (1) GUC app.tenant_id = UUID nol (dibandingkan sebagai uuid, jadi ejaan apa pun: berstrip, tanpa strip, kurung
--     kurawal, huruf besar) diperlakukan sebagai "tanpa konteks" → semua policy `app` (tenant_id =
--     current_tenant_id()) memberi 0 baris dan menolak INSERT baris UUID nol. Tetap SQL STABLE tanpa SET/SECURITY
--     DEFINER agar bisa di-inline; GRANT tetap (CREATE OR REPLACE mempertahankan ACL).
CREATE OR REPLACE FUNCTION platform.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(nullif(pg_catalog.current_setting('app.tenant_id', true), '')::uuid,
                      '00000000-0000-0000-0000-000000000000'::uuid) $$;
-- (2) Operator membaca audit sentinel lewat shell server (`migrator`, NOBYPASSRLS + FORCE): hanya baris UUID nol.
CREATE POLICY audit_sentinel_operator_read ON platform.audit_log FOR SELECT TO migrator
  USING (tenant_id = '00000000-0000-0000-0000-000000000000');

-- ── platform.platform_setting: kunci batas resolve per jam; default ERD §5 (60/jam, rentang 10–600).
CREATE POLICY resolve_setting_read ON platform.platform_setting FOR SELECT TO sys_fn
  USING (key = 'cli.resolve_max_per_hour');
INSERT INTO platform.platform_setting (key, value, updated_by)
  VALUES ('cli.resolve_max_per_hour', '60', 'migration')
  ON CONFLICT (key) DO NOTHING;

-- ── Fungsi. Penolakan lewat nilai kembali + audit `rejected` (Adendum 1 §1); keluaran hanya id.
CREATE FUNCTION platform.resolve_tenant_code(p_code text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, platform
AS $fn$
DECLARE
  v_nil constant uuid := '00000000-0000-0000-0000-000000000000';
  v_limit integer;
  v_recent integer;
  v_reject text;
  v_tenant uuid;
BEGIN
  -- (a) Pernyataan pertama: kunci tetap action `tenant.resolve`; sesi paralel antre sebelum menghitung.
  PERFORM pg_catalog.pg_advisory_xact_lock(4004002);
  -- Di dalam withTenant = salah pakai: audit akan ikut rollback bersama transaksi bisnis.
  IF platform.current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'resolve_tenant_code: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;

  <<checks>>
  BEGIN
    -- (b) Rate-limit global (anti-enumerasi), menghitung juga penolakan. Nilai bukan angka → default.
    SELECT least(greatest(coalesce((SELECT CASE WHEN pg_catalog.jsonb_typeof(s.value) = 'number'
                                                THEN (s.value #>> '{}')::numeric::integer END
                                      FROM platform.platform_setting s
                                     WHERE s.key = 'cli.resolve_max_per_hour'), 60), 10), 600)
      INTO v_limit;
    SELECT count(*) INTO v_recent FROM platform.audit_log a
     WHERE a.action = 'tenant.resolve' AND a.occurred_at > now() - interval '1 hour';
    IF v_recent >= v_limit THEN v_reject := 'RATE_LIMITED'; EXIT checks; END IF;

    -- (c) Kode kanonik (TENANT_CODE_PATTERN kontrak); bentuk lain = tidak ditemukan.
    IF p_code IS NOT NULL AND p_code ~ '^[A-Z0-9]{2,12}$' THEN
      SELECT t.id INTO v_tenant FROM platform.tenant t WHERE t.code = p_code;
    END IF;
    IF v_tenant IS NULL THEN v_reject := 'NOT_FOUND'; END IF;
  END checks;

  INSERT INTO platform.audit_log
    (id, tenant_id, actor_label, action, result, entity_type, entity_id, after)
  VALUES (
    platform.uuid_v7(), coalesce(v_tenant, v_nil), 'platform-cli', 'tenant.resolve',
    (CASE WHEN v_reject IS NULL THEN 'ok' ELSE 'rejected' END)::platform.audit_result,
    'tenant', coalesce(v_tenant, v_nil)::text,
    jsonb_strip_nulls(jsonb_build_object('code', left(p_code, 40), 'rejectCode', v_reject)));

  IF v_reject IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_reject);
  END IF;
  RETURN jsonb_build_object('ok', true, 'tenantId', v_tenant);
END
$fn$;

-- Urutan wajib (Adendum 1 §3): EXECUTE → CREATE sementara → alih pemilik → cabut CREATE.
REVOKE ALL ON FUNCTION platform.resolve_tenant_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.resolve_tenant_code(text) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.resolve_tenant_code(text) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
