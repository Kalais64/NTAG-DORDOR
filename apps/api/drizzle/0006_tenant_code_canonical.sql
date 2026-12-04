-- PLATFORM-004 (integrasi E1): kode tenant kanonik huruf besar = TENANT_CODE_PATTERN kontrak. Baris lama (dev) dinormalkan
-- dulu; tabrakan tidak mungkin karena indeks lama sudah unik atas upper(code).
UPDATE "platform"."tenant" SET "code" = upper("code") WHERE "code" <> upper("code");--> statement-breakpoint
DROP INDEX "platform"."tenant_code_ci_uq";--> statement-breakpoint
ALTER TABLE "platform"."tenant" ADD CONSTRAINT "tenant_code_uq" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "platform"."tenant" ADD CONSTRAINT "tenant_code_ck" CHECK ("platform"."tenant"."code" ~ '^[A-Z0-9]{2,12}$');