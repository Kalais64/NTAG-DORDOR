CREATE SCHEMA "platform";
--> statement-breakpoint
CREATE SCHEMA "device";
--> statement-breakpoint
CREATE SCHEMA "iam";
--> statement-breakpoint
CREATE TYPE "platform"."audit_result" AS ENUM('ok', 'rejected');--> statement-breakpoint
CREATE TYPE "platform"."idempotency_status" AS ENUM('in_progress', 'completed');--> statement-breakpoint
CREATE TYPE "platform"."tenant_status" AS ENUM('trial', 'active', 'suspended', 'closed');--> statement-breakpoint
CREATE TYPE "device"."device_kind" AS ENUM('pos', 'kds', 'print_station');--> statement-breakpoint
CREATE TYPE "device"."device_platform" AS ENUM('android', 'ipad');--> statement-breakpoint
CREATE TYPE "device"."device_status" AS ENUM('pending', 'active', 'revoked');--> statement-breakpoint
CREATE TYPE "iam"."outlet_status" AS ENUM('setup', 'active', 'temporarily_closed', 'closed');--> statement-breakpoint
CREATE TYPE "iam"."outlet_timezone" AS ENUM('Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura');--> statement-breakpoint
CREATE TYPE "iam"."user_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE SEQUENCE "platform"."outbox_event_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "platform"."audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid,
	"actor_user_id" uuid,
	"actor_device_id" uuid,
	"actor_label" text,
	"action" text NOT NULL,
	"result" "platform"."audit_result" DEFAULT 'ok' NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"approved_by" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."outbox_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"seq" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_event_seq_uq" UNIQUE("seq")
);
--> statement-breakpoint
CREATE TABLE "platform"."idempotency_record" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key" uuid NOT NULL,
	"scope" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" "platform"."idempotency_status" DEFAULT 'in_progress' NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_record_tenant_key_uq" UNIQUE("tenant_id","key")
);
--> statement-breakpoint
CREATE TABLE "platform"."platform_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."tenant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" "platform"."tenant_status" DEFAULT 'trial' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_code_uq" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "device"."device" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"code" text NOT NULL,
	"kind" "device"."device_kind" NOT NULL,
	"platform" "device"."device_platform" NOT NULL,
	"status" "device"."device_status" DEFAULT 'pending' NOT NULL,
	"paired_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"token_version" integer DEFAULT 1 NOT NULL,
	"last_receipt_seq" integer DEFAULT 0 NOT NULL,
	"pending_offline_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_outlet_code_uq" UNIQUE("tenant_id","outlet_id","code")
);
--> statement-breakpoint
CREATE TABLE "iam"."outlet" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"timezone" "iam"."outlet_timezone" DEFAULT 'Asia/Jakarta' NOT NULL,
	"day_cutoff" time DEFAULT '04:00' NOT NULL,
	"npwpd" text,
	"receipt_header" text DEFAULT '' NOT NULL,
	"receipt_footer" text DEFAULT '' NOT NULL,
	"status" "iam"."outlet_status" DEFAULT 'setup' NOT NULL,
	"first_pos_paired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlet_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "outlet_tenant_code_uq" UNIQUE("tenant_id","code"),
	CONSTRAINT "outlet_code_ck" CHECK ("iam"."outlet"."code" ~ '^[A-Z]{2,6}$'),
	CONSTRAINT "outlet_day_cutoff_ck" CHECK ("iam"."outlet"."day_cutoff" between '00:00' and '12:00')
);
--> statement-breakpoint
CREATE TABLE "iam"."role" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"manual_discount_limit_bp" integer DEFAULT 0 NOT NULL,
	"defaults_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "role_tenant_code_uq" UNIQUE("tenant_id","code"),
	CONSTRAINT "role_discount_bp_ck" CHECK ("iam"."role"."manual_discount_limit_bp" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "iam"."role_permission" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permission_uq" UNIQUE("tenant_id","role_id","permission")
);
--> statement-breakpoint
CREATE TABLE "iam"."user" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid,
	"display_name" text NOT NULL,
	"pin_hash" text,
	"pin_failed_count" integer DEFAULT 0 NOT NULL,
	"pin_locked_until" timestamp with time zone,
	"status" "iam"."user_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_tenant_id_uq" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "iam"."user_outlet_role" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"outlet_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_outlet_role_uq" UNIQUE NULLS NOT DISTINCT("tenant_id","user_id","outlet_id")
);
--> statement-breakpoint
ALTER TABLE "platform"."outbox_event" ADD CONSTRAINT "outbox_event_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."idempotency_record" ADD CONSTRAINT "idempotency_record_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam"."role_permission" ADD CONSTRAINT "role_permission_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "iam"."role"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam"."user_outlet_role" ADD CONSTRAINT "user_outlet_role_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "iam"."user"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam"."user_outlet_role" ADD CONSTRAINT "user_outlet_role_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "iam"."role"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam"."user_outlet_role" ADD CONSTRAINT "user_outlet_role_outlet_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "iam"."outlet"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_tenant_occurred_idx" ON "platform"."audit_log" USING btree ("tenant_id","occurred_at");--> statement-breakpoint
CREATE INDEX "outbox_event_pending_idx" ON "platform"."outbox_event" USING btree ("occurred_at") WHERE "platform"."outbox_event"."seq" is null;--> statement-breakpoint
CREATE INDEX "outbox_event_stream_idx" ON "platform"."outbox_event" USING btree ("tenant_id","outlet_id","seq");--> statement-breakpoint
CREATE INDEX "device_outlet_idx" ON "device"."device" USING btree ("outlet_id");