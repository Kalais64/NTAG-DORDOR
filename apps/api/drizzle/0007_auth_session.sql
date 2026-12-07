CREATE TYPE "iam"."auth_session_kind" AS ENUM('backoffice', 'pos_pin');--> statement-breakpoint
CREATE TYPE "iam"."auth_session_status" AS ENUM('active', 'rotated', 'revoked');--> statement-breakpoint
CREATE TABLE "iam"."auth_session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"kind" "iam"."auth_session_kind" NOT NULL,
	"family_id" uuid NOT NULL,
	"refresh_token_hash" text NOT NULL,
	"status" "iam"."auth_session_status" DEFAULT 'active' NOT NULL,
	"grace_used" boolean DEFAULT false NOT NULL,
	"rotated_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"family_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_session_refresh_token_hash_uq" UNIQUE("refresh_token_hash"),
	CONSTRAINT "auth_session_hash_ck" CHECK ("iam"."auth_session"."refresh_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "auth_session_pos_device_ck" CHECK ("iam"."auth_session"."kind" <> 'pos_pin' or "iam"."auth_session"."device_id" is not null),
	CONSTRAINT "auth_session_rotated_ck" CHECK (("iam"."auth_session"."status" <> 'rotated' or "iam"."auth_session"."rotated_at" is not null) and (not "iam"."auth_session"."grace_used" or "iam"."auth_session"."rotated_at" is not null)),
	CONSTRAINT "auth_session_revoked_ck" CHECK ("iam"."auth_session"."status" <> 'revoked' or "iam"."auth_session"."revoked_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "iam"."auth_session" ADD CONSTRAINT "auth_session_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "iam"."user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_session_family_idx" ON "iam"."auth_session" USING btree ("tenant_id","family_id");--> statement-breakpoint
CREATE INDEX "auth_session_user_idx" ON "iam"."auth_session" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "auth_session_device_idx" ON "iam"."auth_session" USING btree ("tenant_id","device_id");