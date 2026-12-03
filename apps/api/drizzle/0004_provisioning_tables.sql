CREATE TYPE "platform"."account_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "platform"."membership_status" AS ENUM('invited', 'active', 'revoked');--> statement-breakpoint
CREATE TYPE "platform"."subscription_status" AS ENUM('trial', 'active', 'past_due', 'cancelled');--> statement-breakpoint
CREATE TABLE "platform"."account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"status" "platform"."account_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_email_uq" UNIQUE("email"),
	CONSTRAINT "account_email_lower_ck" CHECK ("platform"."account"."email" = lower("platform"."account"."email"))
);
--> statement-breakpoint
CREATE TABLE "platform"."user_tenant_membership" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "platform"."membership_status" DEFAULT 'invited' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_tenant_membership_uq" UNIQUE("account_id","tenant_id")
);
--> statement-breakpoint
CREATE TABLE "platform"."subscription" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"status" "platform"."subscription_status" DEFAULT 'trial' NOT NULL,
	"outlet_quota" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_outlet_quota_ck" CHECK ("platform"."subscription"."outlet_quota" >= 1)
);
--> statement-breakpoint
ALTER TABLE "platform"."tenant" DROP CONSTRAINT "tenant_code_uq";--> statement-breakpoint
ALTER TABLE "platform"."user_tenant_membership" ADD CONSTRAINT "user_tenant_membership_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."user_tenant_membership" ADD CONSTRAINT "user_tenant_membership_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "platform"."account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."subscription" ADD CONSTRAINT "subscription_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_current_uq" ON "platform"."subscription" USING btree ("tenant_id") WHERE "platform"."subscription"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "audit_log_action_occurred_idx" ON "platform"."audit_log" USING btree ("action","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_code_ci_uq" ON "platform"."tenant" USING btree (upper("code"));