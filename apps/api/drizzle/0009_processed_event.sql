CREATE TYPE "platform"."processed_event_outcome" AS ENUM('done', 'skipped_module_inactive');--> statement-breakpoint
CREATE TABLE "platform"."processed_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"handler" text NOT NULL,
	"outcome" "platform"."processed_event_outcome" DEFAULT 'done' NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_event_event_handler_uq" UNIQUE("event_id","handler")
);
--> statement-breakpoint
ALTER TABLE "platform"."processed_event" ADD CONSTRAINT "processed_event_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenant"("id") ON DELETE no action ON UPDATE no action;