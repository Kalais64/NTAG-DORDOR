CREATE TABLE "iam"."role_default_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_default_grant_uq" UNIQUE("tenant_id","role_id","permission")
);
--> statement-breakpoint
ALTER TABLE "iam"."role_default_grant" ADD CONSTRAINT "role_default_grant_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "iam"."role"("tenant_id","id") ON DELETE cascade ON UPDATE no action;