-- PLATFORM-012 · Job pemeliharaan pembersihan `iam.auth_session` & `platform.account_login_grant` (F1-PLT-8, ADR-002).
-- Dijalankan `migrator`. Fungsi dipanggil sebagai satu statement autocommit di pool `app` TANPA konteks tenant
-- (menolak bila `app.tenant_id` terisi), hanya dari `platform/jobs/maintenance/` (pagar tenant-context-sources.test.ts).
-- `app` tetap tanpa DELETE pada `iam.auth_session` maupun `platform.account_login_grant`.

-- ── Hak sempit `sys_fn` pada `iam.auth_session`: baca kolom status/waktu (tanpa hash/user/device) untuk memastikan
-- keutuhan family (`HAVING bool_and(mati)`), dan DELETE dibatasi predikat baris mati (30 hari).
GRANT USAGE ON SCHEMA iam TO sys_fn;
GRANT EXECUTE ON FUNCTION iam.auth_session_family_lock(uuid, uuid) TO sys_fn;
CREATE POLICY auth_session_purge_read ON iam.auth_session FOR SELECT TO sys_fn
  USING (true);
CREATE POLICY auth_session_purge_delete ON iam.auth_session FOR DELETE TO sys_fn
  USING (
    family_expires_at < now() - interval '30 days'
    OR (status = 'revoked' AND revoked_at < now() - interval '30 days')
  );
GRANT SELECT (tenant_id, family_id, status, family_expires_at, revoked_at),
      DELETE ON iam.auth_session TO sys_fn;

-- ── Hak sempit `sys_fn` pada `platform.account_login_grant`: DELETE hanya baris kedaluwarsa > 1 hari.
CREATE POLICY login_grant_purge_delete ON platform.account_login_grant FOR DELETE TO sys_fn
  USING (expires_at < now() - interval '1 day');
GRANT DELETE ON platform.account_login_grant TO sys_fn;

-- ── Policy audit `auth_session.purge`: satu baris per tenant yang tersentuh, tanpa UUID nol, outlet kosong.
CREATE POLICY auth_session_purge_audit_insert ON platform.audit_log FOR INSERT TO sys_fn
  WITH CHECK (
    tenant_id <> '00000000-0000-0000-0000-000000000000'::uuid
    AND outlet_id IS NULL
    AND actor_user_id IS NULL
    AND actor_device_id IS NULL
    AND actor_label = 'job:purge-auth'
    AND action = 'auth_session.purge'
    AND entity_type = 'tenant'
    AND entity_id = tenant_id::text
  );

-- ── platform.purge_auth_sessions(p_batch, p_run_id): hapus maksimal `p_batch` family utuh yang semua barisnya mati
-- (family_expires_at < now() - 30 hari ATAU status = revoked dengan revoked_at < now() - 30 hari). Kunci family
-- diambil terurut `family_id` (sama dengan jalur pencabutan banyak family), lalu diverifikasi ulang pada snapshot
-- baru sebelum DELETE + tulis satu baris audit `auth_session.purge` per tenant tersentuh dalam transaksi yang sama.
CREATE FUNCTION platform.purge_auth_sessions(p_batch integer, p_run_id uuid)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_cutoff timestamptz := pg_catalog.now() - interval '30 days';
  v_fam record;
  v_tenants uuid[] := '{}'::uuid[];
  v_families uuid[] := '{}'::uuid[];
  v_audit record;
  v_deleted integer := 0;
BEGIN
  IF pg_catalog.nullif(pg_catalog.current_setting('app.tenant_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'purge_auth_sessions: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  IF p_batch IS NULL OR p_batch < 1 THEN
    RAISE EXCEPTION 'purge_auth_sessions: p_batch harus >= 1' USING ERRCODE = '22023';
  END IF;
  IF p_run_id IS NULL THEN
    RAISE EXCEPTION 'purge_auth_sessions: p_run_id wajib diisi' USING ERRCODE = '22023';
  END IF;

  FOR v_fam IN
    SELECT s.tenant_id, s.family_id
      FROM iam.auth_session s
     GROUP BY s.tenant_id, s.family_id
    HAVING pg_catalog.bool_and(
             s.family_expires_at < v_cutoff
             OR (s.status = 'revoked'::iam.auth_session_status AND s.revoked_at < v_cutoff)
           )
     ORDER BY s.family_id, s.tenant_id
     LIMIT p_batch
  LOOP
    PERFORM iam.auth_session_family_lock(v_fam.tenant_id, v_fam.family_id);
    v_tenants := pg_catalog.array_append(v_tenants, v_fam.tenant_id);
    v_families := pg_catalog.array_append(v_families, v_fam.family_id);
  END LOOP;

  IF pg_catalog.coalesce(pg_catalog.array_length(v_families, 1), 0) = 0 THEN
    RETURN 0;
  END IF;

  FOR v_audit IN
    WITH locked_families AS (
      SELECT t.tenant_id, t.family_id
        FROM pg_catalog.unnest(v_tenants, v_families) AS t(tenant_id, family_id)
    ),
    verified_families AS (
      SELECT lf.tenant_id, lf.family_id
        FROM locked_families lf
        JOIN iam.auth_session s
          ON s.tenant_id = lf.tenant_id AND s.family_id = lf.family_id
       GROUP BY lf.tenant_id, lf.family_id
      HAVING pg_catalog.bool_and(
               s.family_expires_at < v_cutoff
               OR (s.status = 'revoked'::iam.auth_session_status AND s.revoked_at < v_cutoff)
             )
    ),
    deleted_rows AS (
      DELETE FROM iam.auth_session s
       USING verified_families vf
       WHERE s.tenant_id = vf.tenant_id
         AND s.family_id = vf.family_id
      RETURNING s.tenant_id
    )
    SELECT tenant_id, pg_catalog.count(*)::integer AS deleted
      FROM deleted_rows
     GROUP BY tenant_id
     ORDER BY tenant_id
  LOOP
    INSERT INTO platform.audit_log (
      id, tenant_id, actor_label, action, result, entity_type, entity_id, after
    ) VALUES (
      platform.uuid_v7(),
      v_audit.tenant_id,
      'job:purge-auth',
      'auth_session.purge',
      'ok'::platform.audit_result,
      'tenant',
      v_audit.tenant_id::text,
      pg_catalog.jsonb_build_object('deleted', v_audit.deleted, 'run_id', p_run_id)
    );
    v_deleted := v_deleted + v_audit.deleted;
  END LOOP;

  RETURN v_deleted;
END
$fn$;

-- ── platform.purge_login_grants(p_batch): hapus maksimal `p_batch` baris `platform.account_login_grant` yang
-- kedaluwarsa > 1 hari (terkonsumsi maupun belum). Tanpa audit (grant tanpa tenant, umur <= 5 menit; Adendum 3 B5d).
CREATE FUNCTION platform.purge_login_grants(p_batch integer)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_deleted integer := 0;
BEGIN
  IF pg_catalog.nullif(pg_catalog.current_setting('app.tenant_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'purge_login_grants: harus di luar konteks tenant' USING ERRCODE = '42501';
  END IF;
  IF p_batch IS NULL OR p_batch < 1 THEN
    RAISE EXCEPTION 'purge_login_grants: p_batch harus >= 1' USING ERRCODE = '22023';
  END IF;

  WITH doomed AS (
    SELECT g.id
      FROM platform.account_login_grant g
     WHERE g.expires_at < pg_catalog.now() - interval '1 day'
     ORDER BY g.expires_at, g.id
     LIMIT p_batch
  )
  DELETE FROM platform.account_login_grant g
   USING doomed d
   WHERE g.id = d.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END
$fn$;

-- Urutan wajib (Adendum 1 §3): REVOKE PUBLIC → EXECUTE app → CREATE sementara → alih pemilik.
REVOKE ALL ON FUNCTION platform.purge_auth_sessions(integer, uuid),
  platform.purge_login_grants(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.purge_auth_sessions(integer, uuid),
  platform.purge_login_grants(integer) TO app;
GRANT CREATE ON SCHEMA platform TO sys_fn;
ALTER FUNCTION platform.purge_auth_sessions(integer, uuid) OWNER TO sys_fn;
ALTER FUNCTION platform.purge_login_grants(integer) OWNER TO sys_fn;
REVOKE CREATE ON SCHEMA platform FROM sys_fn;
