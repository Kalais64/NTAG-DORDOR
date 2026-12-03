CREATE SCHEMA "catalog";
--> statement-breakpoint
CREATE SCHEMA "pos";
--> statement-breakpoint
CREATE SCHEMA "shift";
--> statement-breakpoint
CREATE TYPE "catalog"."item_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "pos"."cash_rounding_mode" AS ENUM('none', 'down');--> statement-breakpoint
CREATE TYPE "pos"."fulfillment_status" AS ENUM('pending', 'ready', 'served');--> statement-breakpoint
CREATE TYPE "pos"."order_channel" AS ENUM('pos', 'table', 'qr', 'aggregator');--> statement-breakpoint
CREATE TYPE "pos"."order_flag" AS ENUM('price_mismatch', 'shift_closed', 'shift_overlap', 'device_revoked', 'receipt_no_conflict', 'late_sync');--> statement-breakpoint
CREATE TYPE "pos"."order_line_status" AS ENUM('active', 'voided');--> statement-breakpoint
CREATE TYPE "pos"."order_status" AS ENUM('pending_acceptance', 'open', 'paid', 'rejected', 'voided');--> statement-breakpoint
CREATE TYPE "pos"."payment_method_kind" AS ENUM('cash', 'qris_static', 'edc', 'qris_dynamic', 'aggregator', 'transfer');--> statement-breakpoint
CREATE TYPE "pos"."payment_provider" AS ENUM('manual', 'midtrans');--> statement-breakpoint
CREATE TYPE "pos"."payment_status" AS ENUM('pending', 'succeeded', 'failed', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "pos"."refund_status" AS ENUM('none', 'partial', 'full');--> statement-breakpoint
CREATE TYPE "pos"."sc_base" AS ENUM('after_discount', 'before_discount');--> statement-breakpoint
CREATE TYPE "pos"."service_type" AS ENUM('dine_in', 'take_away', 'delivery');--> statement-breakpoint
CREATE TYPE "shift"."business_day_status" AS ENUM('open', 'close_pending', 'closed');--> statement-breakpoint
CREATE TYPE "shift"."shift_flag" AS ENUM('shift_overlap');--> statement-breakpoint
CREATE TYPE "shift"."shift_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TABLE "catalog"."catalog_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_version_outlet_uq" UNIQUE("tenant_id","outlet_id"),
	CONSTRAINT "catalog_version_ck" CHECK ("catalog"."catalog_version"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "catalog"."category" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "catalog"."item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_tenant_id_uq" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "catalog"."product" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"taxable" boolean DEFAULT true NOT NULL,
	"requires_preparation" boolean DEFAULT true NOT NULL,
	"status" "catalog"."item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_tenant_id_uq" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "catalog"."variant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"base_price" bigint NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" "catalog"."item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variant_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "variant_tenant_sku_uq" UNIQUE("tenant_id","sku"),
	CONSTRAINT "variant_sku_ck" CHECK (char_length("catalog"."variant"."sku") between 1 and 40),
	CONSTRAINT "variant_base_price_ck" CHECK ("catalog"."variant"."base_price" between 0 and 999999999999)
);
--> statement-breakpoint
CREATE TABLE "pos"."order" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"receipt_no" text NOT NULL,
	"device_id" uuid,
	"cashier_user_id" uuid,
	"channel" "pos"."order_channel" DEFAULT 'pos' NOT NULL,
	"service_type" "pos"."service_type" NOT NULL,
	"status" "pos"."order_status" NOT NULL,
	"fulfillment_status" "pos"."fulfillment_status" DEFAULT 'pending' NOT NULL,
	"business_date" date NOT NULL,
	"table_session_id" uuid,
	"customer_id" uuid,
	"label" text,
	"price_includes_tax" boolean NOT NULL,
	"tax_bp" integer NOT NULL,
	"sc_bp" integer NOT NULL,
	"sc_base" "pos"."sc_base" NOT NULL,
	"tax_on_service_charge" boolean NOT NULL,
	"cash_rounding_mode" "pos"."cash_rounding_mode" NOT NULL,
	"cash_rounding_unit" integer NOT NULL,
	"tax_settings_version" integer NOT NULL,
	"gross_total" bigint DEFAULT 0 NOT NULL,
	"discount_total" bigint DEFAULT 0 NOT NULL,
	"net_total" bigint DEFAULT 0 NOT NULL,
	"taxable_net_total" bigint DEFAULT 0 NOT NULL,
	"service_charge" bigint DEFAULT 0 NOT NULL,
	"tax_total" bigint DEFAULT 0 NOT NULL,
	"rounding_total" bigint DEFAULT 0 NOT NULL,
	"grand_total" bigint DEFAULT 0 NOT NULL,
	"paid_total" bigint DEFAULT 0 NOT NULL,
	"refund_status" "pos"."refund_status" DEFAULT 'none' NOT NULL,
	"flags" "pos"."order_flag"[] DEFAULT '{}' NOT NULL,
	"created_offline" boolean DEFAULT false NOT NULL,
	"client_created_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_outlet_id_uq" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "order_receipt_no_uq" UNIQUE("tenant_id","outlet_id","receipt_no"),
	CONSTRAINT "order_tax_ck" CHECK ("pos"."order"."tax_bp" between 0 and 1000 and "pos"."order"."sc_bp" between 0 and 10000 and "pos"."order"."cash_rounding_unit" in (100, 500, 1000)),
	CONSTRAINT "order_pos_actor_ck" CHECK ("pos"."order"."channel" <> 'pos' or ("pos"."order"."device_id" is not null and "pos"."order"."cashier_user_id" is not null)),
	CONSTRAINT "order_money_ck" CHECK (least("pos"."order"."gross_total", "pos"."order"."discount_total", "pos"."order"."net_total", "pos"."order"."taxable_net_total", "pos"."order"."service_charge",
                "pos"."order"."tax_total", "pos"."order"."grand_total", "pos"."order"."paid_total") >= 0 and "pos"."order"."rounding_total" <= 0)
);
--> statement-breakpoint
CREATE TABLE "pos"."order_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name_snapshot" text NOT NULL,
	"variant_name_snapshot" text NOT NULL,
	"unit_price" bigint NOT NULL,
	"modifiers_total" bigint DEFAULT 0 NOT NULL,
	"qty" numeric(14, 4) NOT NULL,
	"taxable" boolean NOT NULL,
	"gross_amount" bigint NOT NULL,
	"discount_amount" bigint DEFAULT 0 NOT NULL,
	"net_amount" bigint NOT NULL,
	"status" "pos"."order_line_status" DEFAULT 'active' NOT NULL,
	"void_reason" text,
	"voided_by" uuid,
	"submitted_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"served_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_line_no_uq" UNIQUE("tenant_id","order_id","line_no"),
	CONSTRAINT "order_line_qty_ck" CHECK ("pos"."order_line"."qty" > 0),
	CONSTRAINT "order_line_money_ck" CHECK (least("pos"."order_line"."unit_price", "pos"."order_line"."modifiers_total", "pos"."order_line"."gross_amount", "pos"."order_line"."discount_amount", "pos"."order_line"."net_amount") >= 0)
);
--> statement-breakpoint
CREATE TABLE "pos"."outlet_payment_method" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"kind" "pos"."payment_method_kind" NOT NULL,
	"label" text NOT NULL,
	"provider" "pos"."payment_provider" DEFAULT 'manual' NOT NULL,
	"credential_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"requires_reference" boolean DEFAULT true NOT NULL,
	"qris_expiry_minutes" integer DEFAULT 15 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlet_payment_method_outlet_id_uq" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "outlet_payment_method_qris_ck" CHECK ("pos"."outlet_payment_method"."qris_expiry_minutes" between 15 and 60)
);
--> statement-breakpoint
CREATE TABLE "pos"."outlet_tax_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"price_includes_tax" boolean DEFAULT false NOT NULL,
	"tax_bp" integer DEFAULT 1000 NOT NULL,
	"sc_bp" integer DEFAULT 0 NOT NULL,
	"sc_base" "pos"."sc_base" DEFAULT 'after_discount' NOT NULL,
	"tax_on_service_charge" boolean DEFAULT true NOT NULL,
	"cash_rounding_mode" "pos"."cash_rounding_mode" DEFAULT 'none' NOT NULL,
	"cash_rounding_unit" integer DEFAULT 100 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlet_tax_settings_outlet_uq" UNIQUE("tenant_id","outlet_id"),
	CONSTRAINT "outlet_tax_settings_tax_ck" CHECK ("pos"."outlet_tax_settings"."tax_bp" between 0 and 1000 and "pos"."outlet_tax_settings"."sc_bp" between 0 and 10000 and "pos"."outlet_tax_settings"."cash_rounding_unit" in (100, 500, 1000)),
	CONSTRAINT "outlet_tax_settings_version_ck" CHECK ("pos"."outlet_tax_settings"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "pos"."payment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"shift_id" uuid,
	"payment_method_id" uuid NOT NULL,
	"kind" "pos"."payment_method_kind" NOT NULL,
	"amount" bigint NOT NULL,
	"tendered" bigint,
	"change_amount" bigint DEFAULT 0 NOT NULL,
	"status" "pos"."payment_status" DEFAULT 'pending' NOT NULL,
	"reference" text,
	"received_by" uuid,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_money_ck" CHECK ("pos"."payment"."amount" > 0 and "pos"."payment"."change_amount" >= 0 and coalesce("pos"."payment"."tendered", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "shift"."business_day" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" "shift"."business_day_status" DEFAULT 'open' NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_day_outlet_id_uq" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "business_day_outlet_date_uq" UNIQUE("tenant_id","outlet_id","business_date")
);
--> statement-breakpoint
CREATE TABLE "shift"."outlet_shift_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"default_opening_float" bigint DEFAULT 0 NOT NULL,
	"cash_variance_tolerance" bigint DEFAULT 10000 NOT NULL,
	"cash_out_approval_limit" bigint DEFAULT 100000 NOT NULL,
	"blind_close" boolean DEFAULT true NOT NULL,
	"day_auto_close_delay_minutes" integer DEFAULT 60 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlet_shift_settings_outlet_uq" UNIQUE("tenant_id","outlet_id"),
	CONSTRAINT "outlet_shift_settings_ck" CHECK (least("shift"."outlet_shift_settings"."default_opening_float", "shift"."outlet_shift_settings"."cash_variance_tolerance", "shift"."outlet_shift_settings"."cash_out_approval_limit") >= 0
          and "shift"."outlet_shift_settings"."day_auto_close_delay_minutes" between 0 and 360)
);
--> statement-breakpoint
CREATE TABLE "shift"."shift" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"business_day_id" uuid NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"opening_float" bigint NOT NULL,
	"opened_offline" boolean DEFAULT false NOT NULL,
	"flags" "shift"."shift_flag"[] DEFAULT '{}' NOT NULL,
	"status" "shift"."shift_status" DEFAULT 'open' NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"counted_cash" bigint,
	"counted_denominations" jsonb,
	"expected_cash" bigint,
	"variance" bigint,
	"variance_reason" text,
	"variance_approved_by" uuid,
	"force_closed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_money_ck" CHECK ("shift"."shift"."opening_float" >= 0 and coalesce("shift"."shift"."counted_cash", 0) >= 0 and coalesce("shift"."shift"."expected_cash", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "catalog"."product" ADD CONSTRAINT "product_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "catalog"."category"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."variant" ADD CONSTRAINT "variant_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "catalog"."product"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos"."order_line" ADD CONSTRAINT "order_line_order_fk" FOREIGN KEY ("tenant_id","outlet_id","order_id") REFERENCES "pos"."order"("tenant_id","outlet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos"."payment" ADD CONSTRAINT "payment_order_fk" FOREIGN KEY ("tenant_id","outlet_id","order_id") REFERENCES "pos"."order"("tenant_id","outlet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos"."payment" ADD CONSTRAINT "payment_method_fk" FOREIGN KEY ("tenant_id","outlet_id","payment_method_id") REFERENCES "pos"."outlet_payment_method"("tenant_id","outlet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift"."shift" ADD CONSTRAINT "shift_business_day_fk" FOREIGN KEY ("tenant_id","outlet_id","business_day_id") REFERENCES "shift"."business_day"("tenant_id","outlet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_outlet_business_date_idx" ON "pos"."order" USING btree ("tenant_id","outlet_id","business_date");--> statement-breakpoint
CREATE INDEX "outlet_payment_method_outlet_idx" ON "pos"."outlet_payment_method" USING btree ("tenant_id","outlet_id");--> statement-breakpoint
CREATE INDEX "payment_order_idx" ON "pos"."payment" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "payment_shift_idx" ON "pos"."payment" USING btree ("tenant_id","shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shift_one_open_per_device_uq" ON "shift"."shift" USING btree ("tenant_id","device_id") WHERE "shift"."shift"."status" = 'open' and not ('shift_overlap' = any("shift"."shift"."flags"));