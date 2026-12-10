ALTER TABLE "iam"."outlet" ADD COLUMN "day_cutoff_next" time;--> statement-breakpoint
ALTER TABLE "iam"."outlet" ADD COLUMN "day_cutoff_next_from" date;--> statement-breakpoint
ALTER TABLE "iam"."outlet" ADD CONSTRAINT "outlet_day_cutoff_next_ck" CHECK (("iam"."outlet"."day_cutoff_next" is null) = ("iam"."outlet"."day_cutoff_next_from" is null)
          and ("iam"."outlet"."day_cutoff_next" is null or "iam"."outlet"."day_cutoff_next" between '00:00' and '12:00'));