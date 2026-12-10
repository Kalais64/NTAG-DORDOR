CREATE TABLE "catalog"."modifier_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"min_select" integer DEFAULT 0 NOT NULL,
	"max_select" integer DEFAULT 1 NOT NULL,
	"max_qty_per_option" integer DEFAULT 1 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "catalog"."item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modifier_group_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "modifier_group_tenant_code_uq" UNIQUE("tenant_id","code"),
	CONSTRAINT "modifier_group_code_ck" CHECK (char_length("catalog"."modifier_group"."code") between 1 and 40),
	CONSTRAINT "modifier_group_name_ck" CHECK (char_length("catalog"."modifier_group"."name") between 1 and 80),
	CONSTRAINT "modifier_group_select_ck" CHECK ("catalog"."modifier_group"."min_select" >= 0 and "catalog"."modifier_group"."max_select" >= 1 and "catalog"."modifier_group"."min_select" <= "catalog"."modifier_group"."max_select"),
	CONSTRAINT "modifier_group_max_qty_ck" CHECK ("catalog"."modifier_group"."max_qty_per_option" between 1 and 10 and "catalog"."modifier_group"."max_qty_per_option" <= "catalog"."modifier_group"."max_select")
);
--> statement-breakpoint
CREATE TABLE "catalog"."modifier_option" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"price_delta" bigint DEFAULT 0 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "catalog"."item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modifier_option_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "modifier_option_group_code_uq" UNIQUE("tenant_id","group_id","code"),
	CONSTRAINT "modifier_option_code_ck" CHECK (char_length("catalog"."modifier_option"."code") between 1 and 40),
	CONSTRAINT "modifier_option_name_ck" CHECK (char_length("catalog"."modifier_option"."name") between 1 and 80),
	CONSTRAINT "modifier_option_price_delta_ck" CHECK ("catalog"."modifier_option"."price_delta" between 0 and 999999999999),
	CONSTRAINT "modifier_option_archived_default_ck" CHECK (not ("catalog"."modifier_option"."status" = 'archived' and "catalog"."modifier_option"."is_default"))
);
--> statement-breakpoint
CREATE TABLE "catalog"."price_snapshot" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"catalog_version" integer NOT NULL,
	"prices" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_snapshot_version_uq" UNIQUE("tenant_id","outlet_id","catalog_version"),
	CONSTRAINT "price_snapshot_version_ck" CHECK ("catalog"."price_snapshot"."catalog_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "catalog"."product_modifier_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "catalog"."item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_modifier_group_uq" UNIQUE("tenant_id","product_id","group_id")
);
--> statement-breakpoint
ALTER TABLE "catalog"."modifier_option" ADD CONSTRAINT "modifier_option_group_fk" FOREIGN KEY ("tenant_id","group_id") REFERENCES "catalog"."modifier_group"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."product_modifier_group" ADD CONSTRAINT "product_modifier_group_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "catalog"."product"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."product_modifier_group" ADD CONSTRAINT "product_modifier_group_group_fk" FOREIGN KEY ("tenant_id","group_id") REFERENCES "catalog"."modifier_group"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_modifier_group_group_idx" ON "catalog"."product_modifier_group" USING btree ("tenant_id","group_id");