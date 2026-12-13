ALTER TABLE "org_members" ADD COLUMN IF NOT EXISTS "team_role" varchar(10) DEFAULT 'owner' NOT NULL;
--> statement-breakpoint
ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "public_slug" varchar(60);
--> statement-breakpoint
ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "public_about" text;
--> statement-breakpoint
ALTER TABLE "bot_projects" ADD COLUMN IF NOT EXISTS "public_invite" varchar(300);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bot_projects_public_slug_idx" ON "bot_projects" USING btree ("public_slug");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_invites" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"email" varchar(255) NOT NULL,
	"team_role" varchar(10) DEFAULT 'editor' NOT NULL,
	"invited_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "team_invites_org_email_idx" ON "team_invites" USING btree ("org_id","email");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "push_subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" varchar(200) NOT NULL,
	"auth" varchar(100) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_endpoint_idx" ON "push_subscriptions" USING btree ("endpoint");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "app_keys" (
	"name" varchar(40) PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
