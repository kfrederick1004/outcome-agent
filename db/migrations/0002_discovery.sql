CREATE TABLE "discovery_checks" (
	"id" serial PRIMARY KEY NOT NULL,
	"origin" text NOT NULL,
	"key" text NOT NULL,
	"company" text NOT NULL,
	"outcome" text NOT NULL,
	"source_id" integer,
	"detail" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_checks_origin_key_unique" UNIQUE("origin","key")
);
--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "origin" text DEFAULT 'config' NOT NULL;--> statement-breakpoint
ALTER TABLE "discovery_checks" ADD CONSTRAINT "discovery_checks_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE set null ON UPDATE no action;