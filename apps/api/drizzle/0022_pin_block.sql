CREATE TABLE "iam"."pin_device_throttle" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"blocked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pin_device_throttle_device_uq" UNIQUE("tenant_id","device_id"),
	CONSTRAINT "pin_device_throttle_count_ck" CHECK ("iam"."pin_device_throttle"."failed_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "iam"."user" ADD COLUMN "pin_consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "iam"."user" ADD COLUMN "pin_blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "iam"."pin_device_throttle" ADD CONSTRAINT "pin_device_throttle_outlet_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "iam"."outlet"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam"."user" ADD CONSTRAINT "user_pin_failures_ck" CHECK ("iam"."user"."pin_failed_count" >= 0 and "iam"."user"."pin_consecutive_failures" >= 0);