-- CORE_POS-004 · `pos.outlet_payment_method.code`: kunci seed idempoten per outlet (ERD §4), unik (tenant, outlet, code).
-- Backfill baris lama: `code` = `kind`; >1 baris ber-`kind` sama di satu outlet → baris kedua dst. `<kind>_2`, `_3` …
-- (urut created_at, id). Dijalankan `migrator` (NOBYPASSRLS + FORCE) dalam satu transaksi migrasi; policy
-- `*_backfill_0021` sementara dan dihapus sebelum NOT NULL/unik/CHECK dipasang (pola 0018).
ALTER TABLE "pos"."outlet_payment_method" ADD COLUMN "code" text;
--> statement-breakpoint
CREATE POLICY payment_method_backfill_0021 ON pos.outlet_payment_method FOR ALL TO migrator
  USING (true) WITH CHECK (true);
--> statement-breakpoint
UPDATE pos.outlet_payment_method m
   SET code = CASE WHEN r.n = 1 THEN m.kind::text ELSE m.kind::text || '_' || r.n END
  FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id, outlet_id, kind ORDER BY created_at, id) AS n
          FROM pos.outlet_payment_method) r
 WHERE r.id = m.id;
--> statement-breakpoint
DROP POLICY payment_method_backfill_0021 ON pos.outlet_payment_method;
--> statement-breakpoint
ALTER TABLE "pos"."outlet_payment_method" ALTER COLUMN "code" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos"."outlet_payment_method" ADD CONSTRAINT "outlet_payment_method_code_uq" UNIQUE("tenant_id","outlet_id","code");
--> statement-breakpoint
ALTER TABLE "pos"."outlet_payment_method" ADD CONSTRAINT "outlet_payment_method_code_ck" CHECK ("pos"."outlet_payment_method"."code" ~ '^[a-z0-9_]{2,30}$');
