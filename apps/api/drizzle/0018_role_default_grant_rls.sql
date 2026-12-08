-- CORE_IAM-002 · iam.role_default_grant: RLS + FORCE, GRANT append-only (app SELECT/INSERT), lalu isi awal buku dari
-- izin bawaan lama yang sudah pernah diterapkan (`sinceVersion` 1 ≤ `role.defaults_version`), termasuk yang sudah
-- dicabut operator, agar sync baru tidak mengembalikannya. Dijalankan `migrator` (NOBYPASSRLS + FORCE) dalam satu
-- transaksi migrasi; policy `*_backfill_0018` sementara dan dihapus di akhir file (kolom dihapus di 0019).
ALTER TABLE iam.role_default_grant ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON iam.role_default_grant TO app
  USING (tenant_id = platform.current_tenant_id())
  WITH CHECK (tenant_id = platform.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON iam.role_default_grant TO app;
--> statement-breakpoint
CREATE POLICY role_backfill_0018 ON iam.role FOR SELECT TO migrator USING (true);
--> statement-breakpoint
CREATE POLICY grant_backfill_0018 ON iam.role_default_grant FOR INSERT TO migrator WITH CHECK (true);
--> statement-breakpoint
-- Matriks E1 lama (default-roles.ts sebelum CORE_IAM-002, semua sinceVersion 1).
INSERT INTO iam.role_default_grant (id, tenant_id, role_id, permission)
SELECT platform.uuid_v7(), r.tenant_id, r.id, d.permission
  FROM iam.role r
  JOIN (VALUES ('owner', 'shift.open'), ('owner', 'pos.order.create'), ('owner', 'pos.payment.cash'),
               ('manager', 'shift.open'), ('manager', 'pos.order.create'), ('manager', 'pos.payment.cash'),
               ('kasir', 'shift.open'), ('kasir', 'pos.order.create'), ('kasir', 'pos.payment.cash'),
               ('pelayan', 'pos.order.create')) AS d(role_code, permission)
    ON d.role_code = r.code
 WHERE r.is_system AND r.defaults_version >= 1
ON CONFLICT DO NOTHING;
--> statement-breakpoint
DROP POLICY role_backfill_0018 ON iam.role;
--> statement-breakpoint
DROP POLICY grant_backfill_0018 ON iam.role_default_grant;
