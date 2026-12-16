CREATE TABLE "pos"."order_line_modifier" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"modifier_option_id" uuid NOT NULL,
	"modifier_group_id" uuid NOT NULL,
	"group_name_snapshot" text NOT NULL,
	"option_name_snapshot" text NOT NULL,
	"price_delta" bigint NOT NULL,
	"qty_per_unit" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_line_modifier_option_uq" UNIQUE("tenant_id","order_line_id","modifier_option_id"),
	CONSTRAINT "order_line_modifier_ck" CHECK ("pos"."order_line_modifier"."price_delta" >= 0 and "pos"."order_line_modifier"."qty_per_unit" between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "pos"."order_line_modifier" ADD CONSTRAINT "order_line_modifier_line_fk" FOREIGN KEY ("tenant_id","outlet_id","order_line_id") REFERENCES "pos"."order_line"("tenant_id","outlet_id","id") ON DELETE no action ON UPDATE no action;