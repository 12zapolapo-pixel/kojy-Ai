ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "web_name" varchar(40);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bot_projects_web_name_idx" ON "bot_projects" USING btree ("web_name");
