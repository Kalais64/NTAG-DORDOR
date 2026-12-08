CREATE TABLE "platform"."outlet_module" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"module" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlet_module_outlet_module_uq" UNIQUE("tenant_id","outlet_id","module"),
	CONSTRAINT "outlet_module_optional_ck" CHECK ("platform"."outlet_module"."module" ~ '^MOD_[A-Z_]+$')
);
--> statement-breakpoint
ALTER TABLE "platform"."outlet_module" ADD CONSTRAINT "outlet_module_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenant"("id") ON DELETE no action ON UPDATE no action;