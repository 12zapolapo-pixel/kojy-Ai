ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "web_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "web_password" varchar(200);
