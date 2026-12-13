ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "alerts_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "alert_settings" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"email" boolean DEFAULT false NOT NULL,
	"discord_webhook" varchar(300),
	"telegram_token" text,
	"telegram_chat_id" varchar(40),
	"quiet_start" integer,
	"quiet_end" integer,
	"time_zone" varchar(64) DEFAULT 'UTC' NOT NULL,
	"weekly_report" boolean DEFAULT false NOT NULL,
	"last_weekly_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"kind" varchar(24) NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_to" varchar(100),
	"error" varchar(300),
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_alerts_project_idx" ON "bot_alerts" USING btree ("project_id","opened_at");
