-- CORE_IAM-002 · `role.defaults_version` diganti buku iam.role_default_grant (isi awal di 0018).
ALTER TABLE "iam"."role" DROP COLUMN "defaults_version";