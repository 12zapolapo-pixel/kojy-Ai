CREATE TABLE IF NOT EXISTS "bot_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"status" varchar(10) DEFAULT 'running' NOT NULL,
	"trigger" varchar(12) NOT NULL,
	"reds" integer DEFAULT 0 NOT NULL,
	"warns" integer DEFAULT 0 NOT NULL,
	"data" jsonb,
	"error" varchar(400),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_reports_project_idx" ON "bot_reports" USING btree ("project_id","id");
