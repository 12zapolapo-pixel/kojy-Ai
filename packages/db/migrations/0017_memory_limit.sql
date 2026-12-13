ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "memory_limit_mb" integer DEFAULT 512 NOT NULL;
