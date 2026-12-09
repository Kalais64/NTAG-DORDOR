CREATE TYPE "platform"."account_login_grant_kind" AS ENUM('challenge', 'ticket');--> statement-breakpoint
CREATE TABLE "platform"."account_login_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "platform"."account_login_grant_kind" NOT NULL,
	"account_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform"."account" ADD COLUMN "failed_login_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform"."account" ADD COLUMN "login_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform"."account" ADD COLUMN "token_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform"."account" ADD COLUMN "password_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "iam"."auth_session" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "iam"."auth_session" ADD COLUMN "account_token_version" integer;--> statement-breakpoint
ALTER TABLE "platform"."account_login_grant" ADD CONSTRAINT "account_login_grant_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "platform"."account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_login_grant_account_idx" ON "platform"."account_login_grant" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "account_login_grant_expires_idx" ON "platform"."account_login_grant" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "platform"."account" ADD CONSTRAINT "account_failed_login_count_ck" CHECK ("platform"."account"."failed_login_count" >= 0);--> statement-breakpoint
ALTER TABLE "platform"."account" ADD CONSTRAINT "account_token_version_ck" CHECK ("platform"."account"."token_version" >= 1);--> statement-breakpoint
ALTER TABLE "iam"."auth_session" ADD CONSTRAINT "auth_session_kind_account_ck" CHECK (case "iam"."auth_session"."kind" when 'backoffice' then "iam"."auth_session"."device_id" is null and "iam"."auth_session"."account_id" is not null and "iam"."auth_session"."account_token_version" is not null
        else "iam"."auth_session"."account_id" is null and "iam"."auth_session"."account_token_version" is null end);