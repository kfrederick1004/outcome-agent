CREATE TABLE "digests" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer,
	"status" text NOT NULL,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"threshold" integer NOT NULL,
	"posting_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gmail_message_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "digests" ADD CONSTRAINT "digests_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;