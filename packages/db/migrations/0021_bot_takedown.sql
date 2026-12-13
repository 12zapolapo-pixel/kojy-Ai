ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "taken_down_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "taken_down_reason" text;
