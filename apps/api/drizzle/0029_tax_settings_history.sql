CREATE TABLE "pos"."tax_settings_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"settings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_settings_history_version_uq" UNIQUE("tenant_id","outlet_id","version"),
	CONSTRAINT "tax_settings_history_version_ck" CHECK ("pos"."tax_settings_history"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "pos"."tax_settings_history" ADD CONSTRAINT "tax_settings_history_settings_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "pos"."outlet_tax_settings"("tenant_id","outlet_id") ON DELETE no action ON UPDATE no action;