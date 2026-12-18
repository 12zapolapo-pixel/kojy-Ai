/**
 * KOJYAI Platform — Drizzle ORM PostgreSQL Schema
 *
 * OWNERSHIP: packages/db — the single source of truth for every table. The
 *            API and the worker both import this file (they used to keep two
 *            drifting MySQL copies), and migrations are generated from it.
 *
 * DESIGN PRINCIPLES:
 * - UUIDs at the API layer, serial ints as DB primary keys
 * - All timestamps are timestamptz (stored UTC)
 * - jsonb only where flexibility is REQUIRED (personalities, settings)
 * - Soft-delete pattern: isActive / deletedAt instead of hard DELETE
 * - Every FK-join column has a covering index
 * - Org-level isolation on every multi-tenant table (orgId column + index)
 *
 * Postgres has no `ON UPDATE CURRENT_TIMESTAMP`, so every updatedAt column
 * uses Drizzle's $onUpdate hook instead — it fires on every ORM update().
 */

import {
  pgTable, pgEnum, varchar, integer, serial, bigserial, bigint, boolean,
  timestamp, text, doublePrecision, smallint, jsonb, index, uniqueIndex, unique, vector,
} from "drizzle-orm/pg-core";

// ─── Column helpers ───────────────────────────────────────────────────────────

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").defaultNow().notNull();
const updatedAt = () => ts("updated_at").defaultNow().$onUpdate(() => new Date()).notNull();

// ─── Enums ────────────────────────────────────────────────────────────────────

export const tierEnum = pgEnum("tier", [
  "free", "starter", "pro", "elite", "enterprise", "dev",
]);
export const userRoleEnum = pgEnum("user_role", ["user", "admin", "superadmin"]);
export const userStatusEnum = pgEnum("user_status", [
  "active", "suspended", "pending_verification", "deleted",
]);
export const botStatusEnum = pgEnum("bot_status", [
  "offline", "connecting", "online", "error", "suspended",
]);
export const botRuntimeModeEnum = pgEnum("bot_runtime_mode", [
  "ai", "scripted", "hybrid",
]);
export const memoryTypeEnum = pgEnum("memory_type", [
  "episodic", "semantic", "procedural", "emotional",
]);
export const compressionStateEnum = pgEnum("compression_state", [
  "raw", "compressed", "archived",
]);
export const simStatusEnum = pgEnum("sim_status", [
  "draft", "running", "paused", "completed", "failed",
]);
export const simScenarioEnum = pgEnum("sim_scenario", [
  "social", "economy", "moderation", "churn", "chaos", "custom",
]);
export const subStatusEnum = pgEnum("sub_status", [
  "active", "trialing", "past_due", "canceled", "paused",
]);
export const mktItemTypeEnum = pgEnum("mkt_item_type", [
  "bot_config", "personality", "plugin", "template", "rental",
]);
export const mktItemStatusEnum = pgEnum("mkt_item_status", [
  "draft", "published", "suspended",
]);
export const secSeverityEnum = pgEnum("sec_severity", [
  "low", "medium", "high", "critical",
]);
export const secCategoryEnum = pgEnum("sec_category", [
  "auth", "rate_limit", "toxicity", "fraud", "impersonation", "account_takeover",
]);
export const metricPeriodEnum = pgEnum("metric_period", [
  "hour", "day", "week", "month",
]);
export const notifTypeEnum = pgEnum("notif_type", [
  "bot_offline", "bot_error", "billing_due", "simulation_complete",
  "new_member", "security_alert", "system",
]);
export const relTypeEnum = pgEnum("rel_type", [
  "ally", "rival", "neutral", "mentor", "student", "friend", "enemy",
]);
export const roomStatusEnum = pgEnum("room_status", [
  "active", "inactive", "archived",
]);
export const orgStatusEnum = pgEnum("org_status", [
  "active", "suspended", "trialing", "past_due",
]);
export const taskStatusEnum = pgEnum("task_status", [
  "idle", "planning", "coding", "testing", "deploying", "done", "failed",
]);
export const scriptTestStatusEnum = pgEnum("script_test_status", [
  "pending", "passed", "failed", "timeout",
]);
export const composerLanguageEnum = pgEnum("composer_language", ["python", "javascript"]);
export const composerStageEnum = pgEnum("composer_stage", [
  "idle", "spec", "codegen", "sandbox", "testing",
  "fixing", "deploying", "monitoring", "done", "failed",
]);
export const marketplacePurchaseStatusEnum = pgEnum("mkt_purchase_status", [
  "pending", "completed", "refunded", "failed",
]);

// ─── Users ────────────────────────────────────────────────────────────────────
// Purpose: Auth principal + tier/billing anchor
// Ownership: modules/auth, modules/billing
// Scaling: low-write, high-read — cache user by session

export const users = pgTable("users", {
  id:               serial("id").primaryKey(),
  uuid:             varchar("uuid", { length: 36 }).notNull(),
  email:            varchar("email", { length: 255 }).notNull(),
  username:         varchar("username", { length: 100 }).notNull(),
  displayName:      varchar("display_name", { length: 150 }),
  passwordHash:     varchar("password_hash", { length: 255 }).notNull(),
  role:             userRoleEnum("role").default("user").notNull(),
  status:           userStatusEnum("status").default("pending_verification").notNull(),
  tier:             tierEnum("tier").default("free").notNull(),
  isDev:            boolean("is_dev").default(false).notNull(),
  walletBalance:    doublePrecision("wallet_balance").default(0).notNull(),
  stripeCustomerId: varchar("stripe_customer_id", { length: 200 }),
  avatarUrl:        varchar("avatar_url", { length: 500 }),
  locale:           varchar("locale", { length: 10 }).default("en").notNull(),
  timezone:         varchar("timezone", { length: 50 }).default("UTC").notNull(),
  // White-label branding (enterprise only)
  brandName:        varchar("brand_name", { length: 100 }),
  brandColor:       varchar("brand_color", { length: 20 }),
  brandLogoUrl:     varchar("brand_logo_url", { length: 500 }),
  // Security
  failedLoginCount: smallint("failed_login_count").default(0).notNull(),
  lockedUntil:      ts("locked_until"),
  lastLoginAt:      ts("last_login_at"),
  lastLoginIp:      varchar("last_login_ip", { length: 45 }),
  // Step 41: two-step sign-in. The secret is encrypted; it's only used once totpEnabledAt is set.
  totpSecret:       varchar("totp_secret", { length: 600 }),
  totpEnabledAt:    ts("totp_enabled_at"),
  /** The last 30-second step a code was used for, so the same code can't be used twice. */
  totpLastStep:     integer("totp_last_step"),
  /** SHA-256 hashes of the unused recovery codes. */
  recoveryCodes:    jsonb("recovery_codes").$type<string[]>().default([]).notNull(),
  deletedAt:        ts("deleted_at"),
  createdAt:        createdAt(),
  updatedAt:        updatedAt(),
}, (t) => ({
  emailIdx:    uniqueIndex("users_email_idx").on(t.email),
  usernameIdx: uniqueIndex("users_username_idx").on(t.username),
  uuidIdx:     uniqueIndex("users_uuid_idx").on(t.uuid),
  tierIdx:     index("users_tier_idx").on(t.tier),
  statusIdx:   index("users_status_idx").on(t.status),
}));

// ─── OTP Codes ────────────────────────────────────────────────────────────────

export const otpCodes = pgTable("otp_codes", {
  id:        serial("id").primaryKey(),
  userId:    integer("user_id").notNull(),
  code:      varchar("code", { length: 6 }).notNull(),
  purpose:   varchar("purpose", { length: 50 }).notNull(),
  expiresAt: ts("expires_at").notNull(),
  used:      boolean("used").default(false).notNull(),
  createdAt: createdAt(),
}, (t) => ({
  userIdx: index("otp_user_idx").on(t.userId),
}));

// ─── Sessions ─────────────────────────────────────────────────────────────────

export const sessions = pgTable("sessions", {
  id:          varchar("id", { length: 128 }).primaryKey(),
  userId:      integer("user_id").notNull(),
  expiresAt:   ts("expires_at").notNull(),
  ip:          varchar("ip", { length: 45 }),
  userAgent:   varchar("user_agent", { length: 512 }),
  // activeOrgId tracks which org is active for multi-org users.
  // auth.switchOrg writes this; bots router resolveOrgId() reads it.
  // Nullable — null means "use the user's primary/first org".
  activeOrgId: integer("active_org_id"),
  /** Step 41: when this device last used the site (updated at most every few minutes), for Settings → Security. */
  lastSeenAt:  ts("last_seen_at"),
  createdAt:   createdAt(),
}, (t) => ({
  userIdx:      index("session_user_idx").on(t.userId),
  expiryIdx:    index("session_expiry_idx").on(t.expiresAt),
  activeOrgIdx: index("session_active_org_idx").on(t.activeOrgId),
}));

// ─── Organizations ────────────────────────────────────────────────────────────
// Purpose: Multi-tenant isolation boundary. All bots, rooms, and data belong to an org.
// Ownership: modules/auth (creation), modules/billing (plan)

export const organizations = pgTable("organizations", {
  id:           serial("id").primaryKey(),
  uuid:         varchar("uuid", { length: 36 }).notNull(),
  ownerId:      integer("owner_id").notNull(),
  name:         varchar("name", { length: 100 }).notNull(),
  slug:         varchar("slug", { length: 100 }).notNull(),
  plan:         tierEnum("plan").default("free").notNull(),
  status:       orgStatusEnum("status").default("active").notNull(),
  botQuota:     integer("bot_quota").default(1).notNull(),
  settings:     jsonb("settings").$type<Record<string, unknown>>().default({}).notNull(),
  brandName:    varchar("brand_name", { length: 100 }),
  brandColor:   varchar("brand_color", { length: 20 }),
  brandLogoUrl: varchar("brand_logo_url", { length: 500 }),
  deletedAt:    ts("deleted_at"),
  createdAt:    createdAt(),
  updatedAt:    updatedAt(),
}, (t) => ({
  uuidIdx:    uniqueIndex("org_uuid_idx").on(t.uuid),
  slugIdx:    uniqueIndex("org_slug_idx").on(t.slug),
  ownerIdx:   index("org_owner_idx").on(t.ownerId),
  planIdx:    index("org_plan_idx").on(t.plan),
}));

// ─── Org Members ─────────────────────────────────────────────────────────────

export const orgMembers = pgTable("org_members", {
  id:        serial("id").primaryKey(),
  orgId:     integer("org_id").notNull(),
  userId:    integer("user_id").notNull(),
  role:      userRoleEnum("role").default("user").notNull(),
  invitedBy: integer("invited_by"),
  joinedAt:  ts("joined_at").defaultNow().notNull(),
  // Step 40: what this member may do with the team's bots. owner: everything;
  // editor: use Kojy, edit code, run and stop; viewer: status and logs only.
  teamRole:  varchar("team_role", { length: 10 }).default("owner").notNull(),
}, (t) => ({
  orgUserIdx: uniqueIndex("org_member_unique").on(t.orgId, t.userId),
  orgIdx:     index("org_member_org_idx").on(t.orgId),
  userIdx:    index("org_member_user_idx").on(t.userId),
}));

// ─── Bots ─────────────────────────────────────────────────────────────────────
// Purpose: Core deployable agent entity. Each bot has its own runtime process.
// Ownership: modules/bots (CRUD), bot-runtime (lifecycle)

export const bots = pgTable("bots", {
  id:                    serial("id").primaryKey(),
  uuid:                  varchar("uuid", { length: 36 }).notNull(),
  orgId:                 integer("org_id").notNull(),
  ownerId:               integer("owner_id").notNull(),
  name:                  varchar("name", { length: 150 }).notNull(),
  avatarUrl:             varchar("avatar_url", { length: 500 }),
  highriseApiKey:        varchar("highrise_api_key", { length: 600 }).notNull(),
  activeRoomId:          varchar("active_room_id", { length: 200 }),
  status:                botStatusEnum("status").default("offline").notNull(),
  runtimeMode:           botRuntimeModeEnum("runtime_mode").default("ai").notNull(),
  healthScore:           smallint("health_score").default(0).notNull(),
  greetMessage:          text("greet_message").default("Welcome! 👋"),
  personality:           text("personality").default(""),
  personalityProfileId:  integer("personality_profile_id"),
  connectionError:       text("connection_error"),
  language:              varchar("language", { length: 10 }).default("en").notNull(),
  isActive:              boolean("is_active").default(true).notNull(),
  version:               integer("version").default(1).notNull(),
  tags:                  jsonb("tags").$type<string[]>().default([]).notNull(),
  extraRooms:            jsonb("extra_rooms").$type<string[]>().default([]).notNull(),
  lastSeen:              ts("last_seen"),
  lastHeartbeat:         ts("last_heartbeat"),
  ownerHighriseUsername: varchar("owner_highrise_username", { length: 128 }).default(""),
  deletedAt:             ts("deleted_at"),
  createdAt:             createdAt(),
  updatedAt:             updatedAt(),
}, (t) => ({
  uuidIdx:      uniqueIndex("bot_uuid_idx").on(t.uuid),
  orgIdx:       index("bot_org_idx").on(t.orgId),
  ownerIdx:     index("bot_owner_idx").on(t.ownerId),
  statusIdx:    index("bot_status_idx").on(t.status),
  heartbeatIdx: index("bot_heartbeat_idx").on(t.lastHeartbeat),
  activeIdx:    index("bot_active_idx").on(t.isActive, t.status),
}));

// ─── Bot Stats ────────────────────────────────────────────────────────────────

export const botStats = pgTable("bot_stats", {
  id:             serial("id").primaryKey(),
  botId:          integer("bot_id").notNull(),
  totalMessages:  bigint("total_messages", { mode: "number" }).default(0).notNull(),
  totalGreetings: bigint("total_greetings", { mode: "number" }).default(0).notNull(),
  totalCommands:  bigint("total_commands", { mode: "number" }).default(0).notNull(),
  uptimeSeconds:  bigint("uptime_seconds", { mode: "number" }).default(0).notNull(),
  uniqueUsers:    integer("unique_users").default(0).notNull(),
  returningUsers: integer("returning_users").default(0).notNull(),
  updatedAt:      updatedAt(),
}, (t) => ({
  botIdx: uniqueIndex("bot_stats_bot_idx").on(t.botId),
}));

// ─── Personality Profiles ─────────────────────────────────────────────────────
// Purpose: Versioned personality DNA for each bot. Version column supports rollback.

export const botPersonalityProfiles = pgTable("bot_personality_profiles", {
  id:           serial("id").primaryKey(),
  botId:        integer("bot_id").notNull(),
  version:      integer("version").default(1).notNull(),
  isActive:     boolean("is_active").default(true).notNull(),
  // OCEAN trait scores 0.0–1.0
  openness:          doublePrecision("openness").default(0.5).notNull(),
  conscientiousness: doublePrecision("conscientiousness").default(0.5).notNull(),
  extraversion:      doublePrecision("extraversion").default(0.5).notNull(),
  agreeableness:     doublePrecision("agreeableness").default(0.5).notNull(),
  neuroticism:       doublePrecision("neuroticism").default(0.5).notNull(),
  // Additional dimensions
  humor:             doublePrecision("humor").default(0.5).notNull(),
  empathy:           doublePrecision("empathy").default(0.5).notNull(),
  assertiveness:     doublePrecision("assertiveness").default(0.5).notNull(),
  creativity:        doublePrecision("creativity").default(0.5).notNull(),
  // Voice
  tone:            varchar("tone", { length: 20 }).default("casual").notNull(),
  verbosity:       varchar("verbosity", { length: 20 }).default("normal").notNull(),
  useEmoji:        boolean("use_emoji").default(true).notNull(),
  signaturePhrase: varchar("signature_phrase", { length: 200 }),
  // Rules and evolved state
  behaviorRules: jsonb("behavior_rules").default([]),
  evolvedState:  jsonb("evolved_state").default({}),
  createdAt:     createdAt(),
}, (t) => ({
  botVersionIdx: uniqueIndex("personality_bot_version_idx").on(t.botId, t.version),
  botActiveIdx:  index("personality_bot_active_idx").on(t.botId, t.isActive),
}));

// ─── Bot Memories ─────────────────────────────────────────────────────────────
// Purpose: Episodic/semantic memory storage. Compressed over time by worker job.

export const botMemories = pgTable("bot_memories", {
  id:               serial("id").primaryKey(),
  uuid:             varchar("uuid", { length: 36 }).notNull(),
  botId:            integer("bot_id").notNull(),
  orgId:            integer("org_id").notNull(),
  type:             memoryTypeEnum("type").default("episodic").notNull(),
  summary:          text("summary").notNull(),
  rawPayload:       jsonb("raw_payload"),
  importance:       doublePrecision("importance").default(0.5).notNull(),
  compressionState: compressionStateEnum("compression_state").default("raw").notNull(),
  relatedEntities:  jsonb("related_entities").default([]),
  expiresAt:        ts("expires_at"),
  createdAt:        createdAt(),
}, (t) => ({
  uuidIdx:       uniqueIndex("memory_uuid_idx").on(t.uuid),
  botIdx:        index("memory_bot_idx").on(t.botId),
  orgIdx:        index("memory_org_idx").on(t.orgId),
  typeIdx:       index("memory_type_idx").on(t.type),
  importanceIdx: index("memory_importance_idx").on(t.importance),
  compressIdx:   index("memory_compress_idx").on(t.compressionState, t.createdAt),
}));

// ─── Bot Relationships ────────────────────────────────────────────────────────
// Purpose: Social graph between bots and between bots and users.

export const botRelationships = pgTable("bot_relationships", {
  id:               serial("id").primaryKey(),
  botId:            integer("bot_id").notNull(),
  targetType:       varchar("target_type", { length: 10 }).notNull(), // "user" | "bot"
  targetId:         integer("target_id").notNull(),
  type:             relTypeEnum("type").default("neutral").notNull(),
  trust:            doublePrecision("trust").default(0).notNull(),    // -1 to 1
  loyalty:          doublePrecision("loyalty").default(0).notNull(),  // 0 to 1
  affinity:         doublePrecision("affinity").default(0).notNull(), // -1 to 1
  interactionCount: integer("interaction_count").default(0).notNull(),
  lastUpdated:      ts("last_updated").defaultNow().$onUpdate(() => new Date()).notNull(),
}, (t) => ({
  botTargetIdx: uniqueIndex("rel_bot_target_idx").on(t.botId, t.targetType, t.targetId),
  botIdx:       index("rel_bot_idx").on(t.botId),
  targetIdx:    index("rel_target_idx").on(t.targetType, t.targetId),
  typeIdx:      index("rel_type_idx").on(t.type),
}));

// ─── Rooms ────────────────────────────────────────────────────────────────────

export const rooms = pgTable("rooms", {
  id:               serial("id").primaryKey(),
  uuid:             varchar("uuid", { length: 36 }).notNull(),
  orgId:            integer("org_id").notNull(),
  name:             varchar("name", { length: 200 }).notNull(),
  highriseRoomId:   varchar("highrise_room_id", { length: 200 }).notNull(),
  status:           roomStatusEnum("status").default("active").notNull(),
  activeBotIds:     jsonb("active_bot_ids").default([]),
  settings:         jsonb("settings").default({}),
  analyticsSummary: jsonb("analytics_summary").default({}),
  deletedAt:        ts("deleted_at"),
  createdAt:        createdAt(),
  updatedAt:        updatedAt(),
}, (t) => ({
  uuidIdx:   uniqueIndex("room_uuid_idx").on(t.uuid),
  orgIdx:    index("room_org_idx").on(t.orgId),
  statusIdx: index("room_status_idx").on(t.status),
}));

// ─── Interactions ─────────────────────────────────────────────────────────────
// Purpose: Every message/event in a room session. High-volume append-only log.

export const interactions = pgTable("interactions", {
  id:        bigserial("id", { mode: "number" }).primaryKey(),
  orgId:     integer("org_id").notNull(),
  roomId:    integer("room_id").notNull(),
  botId:     integer("bot_id"),
  userId:    integer("user_id"),
  role:      varchar("role", { length: 20 }).notNull(), // "bot" | "user" | "system"
  content:   text("content").notNull(),
  sentiment: doublePrecision("sentiment"), // -1 to 1
  language:  varchar("language", { length: 10 }).default("en"),
  metadata:  jsonb("metadata").default({}),
  createdAt: createdAt(),
}, (t) => ({
  orgIdx:     index("interaction_org_idx").on(t.orgId),
  roomIdx:    index("interaction_room_idx").on(t.roomId),
  botIdx:     index("interaction_bot_idx").on(t.botId),
  timeIdx:    index("interaction_time_idx").on(t.createdAt),
  orgTimeIdx: index("interaction_org_time_idx").on(t.orgId, t.createdAt),
}));

// ─── Simulations ─────────────────────────────────────────────────────────────

export const simulations = pgTable("simulations", {
  id:          serial("id").primaryKey(),
  uuid:        varchar("uuid", { length: 36 }).notNull(),
  orgId:       integer("org_id").notNull(),
  name:        varchar("name", { length: 200 }).notNull(),
  scenario:    simScenarioEnum("scenario").default("social").notNull(),
  status:      simStatusEnum("status").default("draft").notNull(),
  config:      jsonb("config").default({}),
  result:      jsonb("result"),
  createdBy:   integer("created_by").notNull(),
  startedAt:   ts("started_at"),
  completedAt: ts("completed_at"),
  createdAt:   createdAt(),
}, (t) => ({
  uuidIdx:      uniqueIndex("sim_uuid_idx").on(t.uuid),
  orgIdx:       index("sim_org_idx").on(t.orgId),
  statusIdx:    index("sim_status_idx").on(t.status),
  orgStatusIdx: index("sim_org_status_idx").on(t.orgId, t.status),
}));

// ─── Subscriptions ────────────────────────────────────────────────────────────

export const subscriptions = pgTable("subscriptions", {
  id:                   serial("id").primaryKey(),
  uuid:                 varchar("uuid", { length: 36 }).notNull(),
  orgId:                integer("org_id").notNull(),
  plan:                 tierEnum("plan").default("free").notNull(),
  status:               subStatusEnum("status").default("active").notNull(),
  stripeSubscriptionId: varchar("stripe_subscription_id", { length: 200 }),
  stripeCustomerId:     varchar("stripe_customer_id", { length: 200 }),
  stripePriceId:        varchar("stripe_price_id", { length: 200 }),
  currentPeriodStart:   ts("current_period_start").notNull(),
  currentPeriodEnd:     ts("current_period_end").notNull(),
  cancelAtPeriodEnd:    boolean("cancel_at_period_end").default(false).notNull(),
  limits:               jsonb("limits").notNull(),
  trialEndsAt:          ts("trial_ends_at"),
  createdAt:            createdAt(),
  updatedAt:            updatedAt(),
}, (t) => ({
  uuidIdx:   uniqueIndex("sub_uuid_idx").on(t.uuid),
  orgIdx:    uniqueIndex("sub_org_idx").on(t.orgId),
  statusIdx: index("sub_status_idx").on(t.status),
  stripeIdx: index("sub_stripe_idx").on(t.stripeSubscriptionId),
}));

// ─── Usage Records ────────────────────────────────────────────────────────────

export const usageRecords = pgTable("usage_records", {
  id:           bigserial("id", { mode: "number" }).primaryKey(),
  orgId:        integer("org_id").notNull(),
  botId:        integer("bot_id"),
  resourceType: varchar("resource_type", { length: 50 }).notNull(),
  quantity:     integer("quantity").default(0).notNull(),
  cost:         doublePrecision("cost").default(0).notNull(),
  period:       varchar("period", { length: 20 }).notNull(), // "2025-01"
  createdAt:    createdAt(),
}, (t) => ({
  orgPeriodIdx: index("usage_org_period_idx").on(t.orgId, t.period),
  typeIdx:      index("usage_type_idx").on(t.resourceType),
}));

// ─── Analytics Snapshots ──────────────────────────────────────────────────────
// Purpose: Pre-aggregated metrics — saves re-querying interactions at render time.

export const analyticsSnapshots = pgTable("analytics_snapshots", {
  id:          bigserial("id", { mode: "number" }).primaryKey(),
  orgId:       integer("org_id").notNull(),
  botId:       integer("bot_id"),
  metricType:  varchar("metric_type", { length: 100 }).notNull(),
  metricValue: doublePrecision("metric_value").notNull(),
  dimensions:  jsonb("dimensions").default({}),
  period:      metricPeriodEnum("period").notNull(),
  periodStart: ts("period_start").notNull(),
  createdAt:   createdAt(),
}, (t) => ({
  orgPeriodIdx: index("snap_org_period_idx").on(t.orgId, t.period, t.periodStart),
  metricIdx:    index("snap_metric_idx").on(t.metricType),
  botPeriodIdx: index("snap_bot_period_idx").on(t.botId, t.period),
  // Target of the worker's per-period upserts: one row per org/bot/metric/period.
  // NULLS NOT DISTINCT so org-level rows (botId NULL) still collide.
  uniqueSnap: unique("snap_unique").on(t.orgId, t.botId, t.metricType, t.period, t.periodStart).nullsNotDistinct(),
}));

// ─── Marketplace Items ────────────────────────────────────────────────────────

export const marketplaceItems = pgTable("marketplace_items", {
  id:            serial("id").primaryKey(),
  uuid:          varchar("uuid", { length: 36 }).notNull(),
  sellerId:      integer("seller_id").notNull(),
  type:          mktItemTypeEnum("type").notNull(),
  title:         varchar("title", { length: 200 }).notNull(),
  description:   text("description"),
  price:         integer("price").default(0).notNull(), // cents
  currency:      varchar("currency", { length: 3 }).default("USD").notNull(),
  metadata:      jsonb("metadata").default({}),
  status:        mktItemStatusEnum("status").default("draft").notNull(),
  purchaseCount: integer("purchase_count").default(0).notNull(),
  rating:        doublePrecision("rating"),
  deletedAt:     ts("deleted_at"),
  createdAt:     createdAt(),
  updatedAt:     updatedAt(),
}, (t) => ({
  uuidIdx:   uniqueIndex("mkt_uuid_idx").on(t.uuid),
  sellerIdx: index("mkt_seller_idx").on(t.sellerId),
  typeIdx:   index("mkt_type_idx").on(t.type),
  statusIdx: index("mkt_status_idx").on(t.status),
}));

// ─── Notifications ────────────────────────────────────────────────────────────

export const notifications = pgTable("notifications", {
  id:        serial("id").primaryKey(),
  userId:    integer("user_id").notNull(),
  type:      notifTypeEnum("type").notNull(),
  title:     varchar("title", { length: 200 }).notNull(),
  body:      text("body").notNull(),
  actionUrl: varchar("action_url", { length: 500 }),
  readAt:    ts("read_at"),
  createdAt: createdAt(),
}, (t) => ({
  userIdx:   index("notif_user_idx").on(t.userId),
  unreadIdx: index("notif_unread_idx").on(t.userId, t.readAt),
}));

// ─── Audit Logs ───────────────────────────────────────────────────────────────
// Retention: 2 years per GDPR. Purge job runs monthly.

export const auditLogs = pgTable("audit_logs", {
  id:           bigserial("id", { mode: "number" }).primaryKey(),
  // Scopes audit.list to the caller's org. Nullable because a handful of
  // write sites (see events/audit.ts) can't always attribute a row to one org.
  orgId:        integer("org_id"),
  actorId:      integer("actor_id").notNull(),
  actorType:    varchar("actor_type", { length: 10 }).notNull(), // "user" | "bot" | "system"
  action:       varchar("action", { length: 100 }).notNull(),
  resourceType: varchar("resource_type", { length: 50 }).notNull(),
  resourceId:   varchar("resource_id", { length: 36 }).notNull(),
  beforeState:  jsonb("before_state"),
  afterState:   jsonb("after_state"),
  ip:           varchar("ip", { length: 45 }),
  userAgent:    varchar("user_agent", { length: 512 }),
  createdAt:    createdAt(),
}, (t) => ({
  actorIdx:    index("audit_actor_idx").on(t.actorId),
  resourceIdx: index("audit_resource_idx").on(t.resourceType, t.resourceId),
  timeIdx:     index("audit_time_idx").on(t.createdAt),
  actionIdx:   index("audit_action_idx").on(t.action),
  orgIdx:      index("audit_org_idx").on(t.orgId, t.createdAt),
}));

// ─── Security Events ─────────────────────────────────────────────────────────

export const securityEvents = pgTable("security_events", {
  id:         serial("id").primaryKey(),
  // Scopes security.getEvents to the caller's org. Nullable: some events
  // (e.g. a login attempt for an unknown email) have no org context.
  orgId:      integer("org_id"),
  severity:   secSeverityEnum("severity").notNull(),
  category:   secCategoryEnum("category").notNull(),
  actorId:    integer("actor_id"),
  ip:         varchar("ip", { length: 45 }).notNull(),
  payload:    jsonb("payload").$type<Record<string, unknown>>().default({}).notNull(),
  resolved:   boolean("resolved").default(false).notNull(),
  resolvedAt: ts("resolved_at"),
  createdAt:  createdAt(),
}, (t) => ({
  severityIdx: index("sec_severity_idx").on(t.severity),
  categoryIdx: index("sec_category_idx").on(t.category),
  ipIdx:       index("sec_ip_idx").on(t.ip),
  resolvedIdx: index("sec_resolved_idx").on(t.resolved, t.createdAt),
  orgIdx:      index("sec_org_idx").on(t.orgId, t.createdAt),
}));

// ─── Bot Logs ─────────────────────────────────────────────────────────────────
// Purpose: Persistent log entries from bot runtime (errors, events, AI decisions).
// Live logs are streamed via WebSocket (bot_log events); this table stores the
// historical record for paginated retrieval. Retention: 30 days.

export const botLogs = pgTable("bot_logs", {
  id:        bigserial("id", { mode: "number" }).primaryKey(),
  botId:     integer("bot_id").notNull(),
  orgId:     integer("org_id").notNull(),
  level:     varchar("level", { length: 10 }).notNull(),   // "info" | "warn" | "error" | "debug"
  source:    varchar("source", { length: 50 }).notNull(),  // "runtime" | "ai" | "manager" | "skill"
  message:   text("message").notNull(),
  metadata:  jsonb("metadata").default({}),
  createdAt: createdAt(),
}, (t) => ({
  botIdx:     index("bot_log_bot_idx").on(t.botId),
  orgIdx:     index("bot_log_org_idx").on(t.orgId),
  levelIdx:   index("bot_log_level_idx").on(t.level),
  timeIdx:    index("bot_log_time_idx").on(t.createdAt),
  botTimeIdx: index("bot_log_bot_time_idx").on(t.botId, t.createdAt),
}));

// ─── Stripe Webhook Events ────────────────────────────────────────────────────
// Durable record of every Stripe event received (replay + audit trail).

export const stripeWebhookEvents = pgTable("stripe_webhook_events", {
  id:            serial("id").primaryKey(),
  stripeEventId: varchar("stripe_event_id", { length: 200 }).notNull(),
  type:          varchar("type", { length: 100 }).notNull(),
  payload:       jsonb("payload").notNull(),
  processed:     boolean("processed").default(false).notNull(),
  processedAt:   ts("processed_at"),
  error:         text("error"),
  createdAt:     createdAt(),
}, (t) => ({
  stripeEventIdx: uniqueIndex("stripe_webhook_event_id_idx").on(t.stripeEventId),
  typeIdx:        index("stripe_webhook_type_idx").on(t.type),
  processedIdx:   index("stripe_webhook_processed_idx").on(t.processed, t.createdAt),
}));

// ─── Feature Flags ────────────────────────────────────────────────────────────

export const featureFlags = pgTable("feature_flags", {
  id:                serial("id").primaryKey(),
  key:               varchar("key", { length: 100 }).notNull(),
  enabled:           boolean("enabled").default(false).notNull(),
  rolloutPercentage: smallint("rollout_percentage").default(0).notNull(),
  audience:          jsonb("audience").default({}),
  description:       varchar("description", { length: 500 }),
  createdAt:         createdAt(),
  updatedAt:         updatedAt(),
}, (t) => ({
  keyIdx: uniqueIndex("ff_key_idx").on(t.key),
}));

// ─── The Delegation ───────────────────────────────────────────────────────────
//
// Each user has one Delegation — their personal AI agent: the user describes a
// bot feature, the agent writes the code, tests it in a sandbox and deploys it.
//
// delegation_sessions:  conversation history + agent memory per user
// bot_scripts:          scripts per bot, versioned (latest isActive=true)
// delegation_memories:  pgvector embeddings for semantic recall (below)

export const delegationSessions = pgTable("delegation_sessions", {
  id:         serial("id").primaryKey(),
  uuid:       varchar("uuid", { length: 128 }).notNull(),
  userId:     integer("user_id").notNull(),
  orgId:      integer("org_id").notNull(),
  // Full conversation history as JSON array of {role, content} messages
  messages:   jsonb("messages").default([]).notNull(),
  // Agent long-term memory — facts extracted from past sessions
  memory:     jsonb("memory").default({}).notNull(),
  // Current agent task (null = idle)
  activeTask: varchar("active_task", { length: 1000 }),
  taskStatus: taskStatusEnum("task_status").default("idle").notNull(),
  createdAt:  createdAt(),
  updatedAt:  updatedAt(),
}, (t) => ({
  uuidIdx: uniqueIndex("delegation_uuid_idx").on(t.uuid),
  userIdx: uniqueIndex("delegation_user_idx").on(t.userId),
  orgIdx:  index("delegation_org_idx").on(t.orgId),
}));

export const botScripts = pgTable("bot_scripts", {
  id:          serial("id").primaryKey(),
  uuid:        varchar("uuid", { length: 128 }).notNull(),
  botId:       integer("bot_id").notNull(),
  orgId:       integer("org_id").notNull(),
  // Human-readable name for this script (e.g. "Emote command system")
  name:        varchar("name", { length: 300 }).notNull(),
  code:        text("code").notNull(),
  description: text("description"),
  // Version counter — incremented on each deploy by the agent
  version:     integer("version").default(1).notNull(),
  // Only the latest version of each named script is active
  isActive:    boolean("is_active").default(true).notNull(),
  // Test results from the last sandbox run
  lastTestOutput: text("last_test_output"),
  lastTestStatus: scriptTestStatusEnum("last_test_status").default("pending").notNull(),
  lastTestedAt:   ts("last_tested_at"),
  // The agent session that created/last modified this script
  delegationSessionId: integer("delegation_session_id"),
  createdAt:   createdAt(),
  updatedAt:   updatedAt(),
}, (t) => ({
  uuidIdx: uniqueIndex("bot_scripts_uuid_idx").on(t.uuid),
  botIdx:  index("bot_scripts_bot_idx").on(t.botId, t.isActive),
  orgIdx:  index("bot_scripts_org_idx").on(t.orgId),
}));

// 384 dimensions matches common small open embedding models (e.g.
// all-MiniLM-L6-v2) and OpenAI text-embedding-3-small with dimensions=384.
export const EMBEDDING_DIMENSIONS = 384;

export const delegationMemories = pgTable("delegation_memories", {
  id:                  serial("id").primaryKey(),
  uuid:                varchar("uuid", { length: 64 }).notNull(),
  userId:              integer("user_id").notNull(),
  orgId:               integer("org_id").notNull(),
  delegationSessionId: integer("delegation_session_id"),
  botScriptId:         integer("bot_script_id"),
  // "feature_request" | "script_outcome" | "user_preference" | "fact"
  kind:      varchar("kind", { length: 40 }).notNull(),
  summary:   text("summary").notNull(),
  embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  // Free-form structured detail (e.g. the script diff, test results), JSON-encoded
  metadata:  text("metadata"),
  createdAt: createdAt(),
}, (t) => ({
  embeddingIdx: index("delegation_memories_embedding_idx")
    .using("hnsw", t.embedding.op("vector_cosine_ops")),
  userIdx: index("delegation_memories_user_idx").on(t.userId),
  orgIdx:  index("delegation_memories_org_idx").on(t.orgId),
}));

export type DelegationMemory = typeof delegationMemories.$inferSelect;
export type NewDelegationMemory = typeof delegationMemories.$inferInsert;

// highriseEmotes intentionally lives in SQLite instead — see
// apps/worker/src/sqlite/emoteCache.ts. It's global reference data with no
// multi-tenant dimension, a better fit for a small local file.

// ─── Composer Projects ───────────────────────────────────────────────────────
// One row per Highrise bot project created in the Bot Composer workbench:
// prompt history, generated spec, files, test results and deployment status.

export const composerProjects = pgTable("composer_projects", {
  id:         serial("id").primaryKey(),
  uuid:       varchar("uuid", { length: 36 }).notNull(),
  userId:     integer("user_id").notNull(),
  orgId:      integer("org_id").notNull(),
  // Link to the real bots table. Null until the project's first successful
  // deploy, then never changed — a composer-built bot and a dashboard bot are
  // the same row, not two parallel registries.
  botId:      integer("bot_id"),
  botName:    varchar("bot_name", { length: 200 }).notNull(),
  language:   composerLanguageEnum("language").default("python").notNull(),
  sdkVersion: varchar("sdk_version", { length: 20 }).default("25.1.0"),
  roomId:     varchar("room_id", { length: 200 }).default(""),
  // Encrypted bot API token — decrypted server-side only, never sent to frontend
  tokenVault: text("token_vault"),
  stage:      composerStageEnum("stage").default("idle").notNull(),
  activeTask: text("active_task"),
  // Generated artifacts
  spec:        jsonb("spec"),          // HighriseBotSpec
  files:       jsonb("files"),         // ProjectFile[]
  testResults: jsonb("test_results"),  // TestResult[]
  history:     jsonb("history"),       // ConversationMessage[]
  logs:        jsonb("logs"),          // string[]
  botPid:      integer("bot_pid"),
  lastError:   text("last_error"),
  isArchived:  boolean("is_archived").default(false).notNull(),
  createdAt:   createdAt(),
  updatedAt:   updatedAt(),
}, (t) => ({
  uuidIdx:  uniqueIndex("composer_projects_uuid_idx").on(t.uuid),
  userIdx:  index("composer_projects_user_idx").on(t.userId, t.isArchived),
  orgIdx:   index("composer_projects_org_idx").on(t.orgId),
  stageIdx: index("composer_projects_stage_idx").on(t.stage),
  // A bot can only have been created by one composer project. Postgres
  // unique indexes don't count NULLs against each other, so many
  // never-deployed projects (botId NULL) are fine.
  botIdx:   uniqueIndex("composer_projects_bot_idx").on(t.botId),
}));

// ─── Marketplace Purchases ────────────────────────────────────────────────────
// Every completed or pending purchase. Used for idempotency and delivery tracking.

export const marketplacePurchases = pgTable("marketplace_purchases", {
  id:                    serial("id").primaryKey(),
  uuid:                  varchar("uuid", { length: 36 }).notNull(),
  itemId:                integer("item_id").notNull(),   // FK → marketplace_items.id
  buyerId:               integer("buyer_id").notNull(),  // FK → users.id
  sellerId:              integer("seller_id"),           // denormalized for analytics
  price:                 integer("price").notNull().default(0), // cents
  status:                marketplacePurchaseStatusEnum("status").notNull().default("pending"),
  stripePaymentIntentId: varchar("stripe_payment_intent_id", { length: 255 }),
  deliveredAt:           ts("delivered_at"),
  createdAt:             createdAt(),
  updatedAt:             updatedAt(),
}, (t) => ({
  uuidIdx:        uniqueIndex("mkt_purchases_uuid_idx").on(t.uuid),
  buyerIdx:       index("mkt_purchases_buyer_idx").on(t.buyerId, t.status),
  itemIdx:        index("mkt_purchases_item_idx").on(t.itemId),
  uniquePurchase: uniqueIndex("mkt_purchases_buyer_item_idx").on(t.buyerId, t.itemId),
}));

// ─── Org Library Items ────────────────────────────────────────────────────────
// Delivered marketplace items (bot_config, personality, template) stored per org.

export const orgLibraryItems = pgTable("org_library_items", {
  id:        serial("id").primaryKey(),
  orgId:     integer("org_id").notNull(),
  itemId:    integer("item_id").notNull(),
  itemType:  varchar("item_type", { length: 50 }).notNull(),
  config:    jsonb("config"),
  createdAt: createdAt(),
}, (t) => ({
  orgItemIdx: uniqueIndex("org_library_org_item_idx").on(t.orgId, t.itemId),
  orgIdx:     index("org_library_org_idx").on(t.orgId),
}));

// ─── Org Plugins ──────────────────────────────────────────────────────────────

export const orgPlugins = pgTable("org_plugins", {
  id:        serial("id").primaryKey(),
  orgId:     integer("org_id").notNull(),
  pluginId:  integer("plugin_id").notNull(),
  enabled:   boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
}, (t) => ({
  orgPluginIdx: uniqueIndex("org_plugins_org_plugin_idx").on(t.orgId, t.pluginId),
  orgIdx:       index("org_plugins_org_idx").on(t.orgId),
}));

// ─── Org Rentals ─────────────────────────────────────────────────────────────

export const orgRentals = pgTable("org_rentals", {
  id:        serial("id").primaryKey(),
  orgId:     integer("org_id").notNull(),
  itemId:    integer("item_id").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
}, (t) => ({
  orgRentalIdx: uniqueIndex("org_rentals_org_item_idx").on(t.orgId, t.itemId),
  orgIdx:       index("org_rentals_org_idx").on(t.orgId),
  expiryIdx:    index("org_rentals_expiry_idx").on(t.expiresAt),
}));

// ─── Bot Projects (Python bot hosting) ───────────────────────────────────────
// A project is a folder of bot code (e.g. an uploaded Replit bot) that the
// runner service executes as its own Python process with the official
// Highrise SDK. Files live on disk (PROJECTS_DIR/<uuid>/), not in the DB.

export const projectStateEnum = pgEnum("project_state", ["running", "stopped"]);
export const projectStatusEnum = pgEnum("project_status", [
  "stopped", "installing", "starting", "running", "crashed", "error",
]);

export const agentStateEnum = pgEnum("agent_state", ["idle", "working", "waiting"]);

export const botProjects = pgTable("bot_projects", {
  id:            serial("id").primaryKey(),
  uuid:          varchar("uuid", { length: 36 }).notNull(),
  orgId:         integer("org_id").notNull(),
  ownerId:       integer("owner_id").notNull(),
  name:          varchar("name", { length: 150 }).notNull(),
  // "package.module:BotClass"; detected from the code on upload, editable.
  entrypoint:    varchar("entrypoint", { length: 300 }).default("").notNull(),
  // What the owner asked for; the runner keeps the process matching it.
  desiredState:  projectStateEnum("desired_state").default("stopped").notNull(),
  // What the runner last reported.
  status:        projectStatusEnum("status").default("stopped").notNull(),
  statusMessage: text("status_message"),
  /** Security plan S4: an admin took this bot down (miner, spam, abuse). It can't start until an admin restores it. */
  takenDownAt:     timestamp("taken_down_at", { withTimezone: true }),
  takenDownReason: text("taken_down_reason"),
  lastExitCode:  integer("last_exit_code"),
  restartCount:  integer("restart_count").default(0).notNull(),
  lastStartedAt: ts("last_started_at"),
  // The coder AI: what it's doing now, and whether it may fix crashes on its own.
  agentState:    agentStateEnum("agent_state").default("idle").notNull(),
  autoFix:       boolean("auto_fix").default(true).notNull(),
  // Once a day Kojy reads the bot's errors and reports (AI only if there are any).
  dailyCheckup:  boolean("daily_checkup").default(false).notNull(),
  lastCheckupAt: ts("last_checkup_at"),
  // Where the bot runs: no host = KojyAI's own server. Otherwise bot_hosts.id
  // and the server's identifier there (no server yet = KojyAI is waiting for
  // a free one; the bot keeps running here meanwhile).
  hostId:        integer("host_id"),
  hostServer:    varchar("host_server", { length: 64 }),
  // What was last uploaded to that server, so only changed files are sent.
  hostSync:      jsonb("host_sync").$type<HostSync>(),
  // Whether the bot is really in its Highrise room, from the launcher's checks
  // (null: not known — not running, starting, or no check yet), the room's
  // name, what the latest check said, and when. "Running" only says the
  // process is up; this says the bot is where it should be.
  inRoom:        boolean("in_room"),
  roomName:      varchar("room_name", { length: 120 }),
  presenceNote:  varchar("presence_note", { length: 300 }),
  presenceAt:    ts("presence_at"),
  // Highrise was seen listing this bot among its room's users, so from now on
  // the bot missing from that list means it isn't in the room.
  roomListsBot:  boolean("room_lists_bot").default(false).notNull(),
  // Step 30: a copy of another bot running in another room (that bot's id). Code changes can go to every copy at once.
  copyOf:        integer("copy_of"),
  // Step 34: the Python the bot runs on ("3.11", "3.12", "3.13"); null = the server's default.
  pythonVersion: varchar("python_version", { length: 5 }),
  // Step 34: a web address for the bot (/b/<uuid>/ → its PORT), with an optional password (scrypt hash).
  webEnabled:    boolean("web_enabled").notNull().default(false),
  webPassword:   varchar("web_password", { length: 200 }),
  // A custom name for the web address (/b/<name>/ as well as /b/<uuid>/); null: the id only.
  webName:       varchar("web_name", { length: 40 }),
  // Step 35: the most memory the bot (with its child processes) may use, in MB.
  memoryLimitMb: integer("memory_limit_mb").default(512).notNull(),
  // Step 36: problems with this bot are sent to the owner's alert channels.
  alertsEnabled: boolean("alerts_enabled").default(true).notNull(),
  // Step 40: a public page at /bot/<slug> (null: none) and what it says.
  publicSlug:    varchar("public_slug", { length: 60 }),
  publicAbout:   text("public_about"),
  publicInvite:  varchar("public_invite", { length: 300 }),
  createdAt:     createdAt(),
  updatedAt:     updatedAt(),
}, (t) => ({
  uuidIdx: uniqueIndex("bot_projects_uuid_idx").on(t.uuid),
  orgIdx:  index("bot_projects_org_idx").on(t.orgId),
  webNameIdx: uniqueIndex("bot_projects_web_name_idx").on(t.webName),
}));

export interface HostSync {
  /** The server these files went to. */
  server: string;
  /** Path → sha256 of what was uploaded (the bot's data files are not listed). */
  files: Record<string, string>;
  /** The bot's data/ and database files went up once (they then live on the host). */
  dataUploaded: boolean;
}

// Outside bot hosts an org connected (Pterodactyl-style panels such as
// Silly Development) where its Python bots can run instead of on KojyAI's
// server. The panel API key is encrypted with ENCRYPTION_KEY and never sent
// back to the browser.
export const botHosts = pgTable("bot_hosts", {
  id:          serial("id").primaryKey(),
  orgId:       integer("org_id").notNull(),
  createdBy:   integer("created_by").notNull(),
  provider:    varchar("provider", { length: 32 }).notNull(),
  // The account's name on the host, to show which account is connected.
  account:     varchar("account", { length: 120 }).default("").notNull(),
  apiKeyVault: text("api_key_vault").notNull(),
  // The key's first characters (its public id on Silly Development).
  keyHint:     varchar("key_hint", { length: 24 }).default("").notNull(),
  createdAt:   createdAt(),
  updatedAt:   updatedAt(),
}, (t) => ({
  orgIdx: index("bot_hosts_org_idx").on(t.orgId),
}));

// An org's GitHub account, for the Git panel (pull, commit & push, import).
// The token (a personal access token) is encrypted with ENCRYPTION_KEY; the
// runner decrypts it only for the git command that needs it, and it never
// goes back to the browser or into a project's .git/config.
export const gitConnections = pgTable("git_connections", {
  id:          serial("id").primaryKey(),
  orgId:       integer("org_id").notNull(),
  createdBy:   integer("created_by").notNull(),
  provider:    varchar("provider", { length: 16 }).default("github").notNull(),
  login:       varchar("login", { length: 100 }).notNull(),
  // Commit author: the account's name (or login) and its GitHub no-reply email.
  name:        varchar("name", { length: 200 }).default("").notNull(),
  email:       varchar("email", { length: 200 }).notNull(),
  tokenVault:  text("token_vault").notNull(),
  createdAt:   createdAt(),
  updatedAt:   updatedAt(),
}, (t) => ({
  orgProviderIdx: uniqueIndex("git_connections_org_provider_idx").on(t.orgId, t.provider),
}));

// Environment variables handed to a project's process (HIGHRISE_ROOM_ID,
// HIGHRISE_BOT_TOKEN, GROQ_API_KEY, ...). Values are encrypted with the
// platform ENCRYPTION_KEY and never sent back to the browser.
export const projectSecrets = pgTable("project_secrets", {
  id:         serial("id").primaryKey(),
  projectId:  integer("project_id").notNull(),
  key:        varchar("key", { length: 100 }).notNull(),
  valueVault: text("value_vault").notNull(),
  createdAt:  createdAt(),
  updatedAt:  updatedAt(),
}, (t) => ({
  projectKeyIdx: uniqueIndex("project_secrets_project_key_idx").on(t.projectId, t.key),
}));

// The project's chat with the coder AI. Rows are both what the page shows and
// the AI's conversation history:
//   role user       — the owner's messages (kind "text"), or app events such
//                     as "secrets saved" / "code uploaded" (kind "event")
//   role assistant  — the AI's replies; data.toolCalls holds its tool calls
//   role tool       — a tool's result (content, trimmed); data.summary is the
//                     one-line version shown in the chat; kind "secret_request"
//                     renders the "add these secrets" card
// Secret values never appear here.
export const projectMessages = pgTable("project_messages", {
  id:        serial("id").primaryKey(),
  // Which conversation: "project:<bot_projects.id>" (a Python bot's chat),
  // "bot:<bots.id>" (a JS bot's chat) or "studio:<org id>" (the Studio chat,
  // about all bots). projectId is 0 for the last two.
  thread:    varchar("thread", { length: 64 }).default("").notNull(),
  projectId: integer("project_id").notNull(),
  role:      varchar("role", { length: 16 }).notNull(),
  kind:      varchar("kind", { length: 32 }).default("text").notNull(),
  content:   text("content").default("").notNull(),
  data:      jsonb("data").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, (t) => ({
  projectIdx: index("project_messages_project_idx").on(t.projectId, t.id),
  threadIdx:  index("project_messages_thread_idx").on(t.thread, t.id),
}));

// What the coder AI learned (fixes that worked, how a bot is built). Notes
// with a projectId are about that bot; notes without one apply to all of the
// org's bots. source: "kojy" (saved by Kojy with remember) or "owner" (typed
// in "What Kojy knows"). Pinned notes and the owner's own are always read.
export const agentMemories = pgTable("agent_memories", {
  id:        serial("id").primaryKey(),
  orgId:     integer("org_id").notNull(),
  projectId: integer("project_id"),
  content:   text("content").notNull(),
  source:    varchar("source", { length: 10 }).default("kojy").notNull(),
  pinned:    boolean("pinned").default(false).notNull(),
  createdAt: createdAt(),
}, (t) => ({
  orgIdx: index("agent_memories_org_idx").on(t.orgId, t.projectId),
}));

// Kojy's work log: one row per owner request in a chat thread — what was
// asked, how it ended, the files it changed and the steps it took. Written by
// the runner after every part of a request (the same row is updated), read
// back into Kojy's prompt and shown to the owner. Not removed by "New chat".
export const agentWorkLog = pgTable("agent_work_log", {
  id:               serial("id").primaryKey(),
  // Same thread names as project_messages ("project:<id>", "bot:<id>", "studio:<org>").
  thread:           varchar("thread", { length: 64 }).notNull(),
  projectId:        integer("project_id").default(0).notNull(),
  // The owner's message that started the request.
  requestMessageId: integer("request_message_id").notNull(),
  request:          text("request").notNull(),
  // done | waiting_for_owner | in_progress | paused | stopped | error
  status:           varchar("status", { length: 24 }).notNull(),
  summary:          text("summary").default("").notNull(),
  files:            jsonb("files").$type<{ path: string; change: string }[]>().default([]).notNull(),
  actions:          jsonb("actions").$type<string[]>().default([]).notNull(),
  failed:           jsonb("failed").$type<string[]>().default([]).notNull(),
  startedAt:        ts("started_at").notNull(),
  updatedAt:        updatedAt(),
}, (t) => ({
  requestIdx: uniqueIndex("agent_work_log_request_idx").on(t.thread, t.requestMessageId),
  threadIdx:  index("agent_work_log_thread_idx").on(t.thread, t.updatedAt),
}));

// Saved room tests: a fake-room scenario Kojy (or the owner) keeps for a bot
// and re-runs after later changes, so a feature that worked keeps working.
// events = the test_in_room events; expect = text the bot's actions must contain.
export const roomTests = pgTable("room_tests", {
  id:         serial("id").primaryKey(),
  projectId:  integer("project_id").notNull(),
  name:       varchar("name", { length: 80 }).notNull(),
  events:     jsonb("events").$type<Record<string, unknown>[]>().notNull(),
  expect:     jsonb("expect").$type<string[]>().default([]).notNull(),
  moderator:  boolean("moderator").default(true).notNull(),
  lastResult: varchar("last_result", { length: 12 }),
  lastRunAt:  ts("last_run_at"),
  createdAt:  createdAt(),
  updatedAt:  updatedAt(),
}, (t) => ({
  projectNameIdx: uniqueIndex("room_tests_project_name_idx").on(t.projectId, t.name),
}));

// What bots did, for analytics — written by both runtimes:
//   source "bot"     → JS bots (sourceId = bots.id), from the API's runtime
//   source "project" → Python bots (sourceId = bot_projects.id), from the
//                      runner (the launcher reports the SDK events it sees)
// kind: chat, whisper, reply, join, leave, tip, emote, start, stop, crash.
// actorId/actorName are the Highrise user (not a KojyAI account).
// amount: gold for a tip. detail: the command word of a chat that starts
// with ! or / (e.g. "!dance") — never the rest of the message.
export const botActivity = pgTable("bot_activity", {
  id:        bigserial("id", { mode: "number" }).primaryKey(),
  orgId:     integer("org_id").notNull(),
  source:    varchar("source", { length: 10 }).notNull(),
  sourceId:  integer("source_id").notNull(),
  kind:      varchar("kind", { length: 20 }).notNull(),
  actorId:   varchar("actor_id", { length: 64 }),
  actorName: varchar("actor_name", { length: 100 }),
  amount:    integer("amount"),
  detail:    varchar("detail", { length: 40 }),
  createdAt: createdAt(),
}, (t) => ({
  orgTimeIdx:    index("bot_activity_org_time_idx").on(t.orgId, t.createdAt),
  sourceTimeIdx: index("bot_activity_source_time_idx").on(t.source, t.sourceId, t.createdAt),
}));

// Problems a Python bot had: one row per kind of problem (the same error in
// the same place = the same signature), counted each time it happens again.
// Written by the runner for every exit the owner didn't ask for and every
// error the bot survived; read by the bot page ("Problems"), Kojy's get_logs
// and the automatic fixes, which keep their state here so a KojyAI restart
// doesn't lose it.
//   category  code | frozen | not_in_room | network | highrise_refused |
//             missing_secret | missing_package | out_of_memory | config | unknown
//   phase     import | startup | in_room | unknown
//   state     open | queued | fixing | waiting_for_ai | watching | fixed |
//             ignored | needs_owner
//   note      what happens next, or why nothing is happening (for the owner)
//   summary   the error with names and numbers taken out — safe to show the AI
//   example   one real error line, for the owner (may contain a visitor's name)
export const botIncidents = pgTable("bot_incidents", {
  id:            serial("id").primaryKey(),
  projectId:     integer("project_id").notNull(),
  signature:     varchar("signature", { length: 300 }).notNull(),
  category:      varchar("category", { length: 24 }).notNull(),
  phase:         varchar("phase", { length: 12 }).default("unknown").notNull(),
  // false: the bot kept running (an error in a handler it survived).
  fatal:         boolean("fatal").default(true).notNull(),
  state:         varchar("state", { length: 20 }).default("open").notNull(),
  note:          varchar("note", { length: 400 }),
  summary:       varchar("summary", { length: 300 }).default("").notNull(),
  example:       text("example").default("").notNull(),
  count:         integer("count").default(1).notNull(),
  firstSeenAt:   ts("first_seen_at").defaultNow().notNull(),
  lastSeenAt:    ts("last_seen_at").defaultNow().notNull(),
  attempts:      integer("attempts").default(0).notNull(),
  lastAttemptAt: ts("last_attempt_at"),
  retryAt:       ts("retry_at"),
  // An automatic fix: the undo point from before it, the code right after it, how long it's watched.
  fixSnapshotId: varchar("fix_snapshot_id", { length: 20 }),
  fixFiles:      jsonb("fix_files").$type<Record<string, string>>(),
  watchUntil:    ts("watch_until"),
  data:          jsonb("data").$type<IncidentData>(),
  createdAt:     createdAt(),
  updatedAt:     updatedAt(),
}, (t) => ({
  projectSignatureIdx: uniqueIndex("bot_incidents_project_signature_idx").on(t.projectId, t.signature),
  projectSeenIdx:      index("bot_incidents_project_seen_idx").on(t.projectId, t.lastSeenAt),
}));

export interface IncidentData {
  /** What happened to it, newest last (at most 20 entries). */
  timeline?: { at: number; what: string }[];
  /** The launcher's crash report from the latest occurrence, when there was one. */
  report?: Record<string, unknown>;
  /** How the bot stopped the latest time ("code 1", "SIGKILL", "out of memory"). */
  exit?: string;
  /** When the owner was told about it (cleared once it's resolved, so they're told again if it comes back). */
  alertedAt?: number;
  /**
   * What an automatic fix needs to pick the work up again after a KojyAI
   * restart: the crash (signature, its traceback lines), the chat request and
   * undo point of a fix in progress, and whether it was an error the bot survived.
   */
  fix?: {
    signature: string;
    tail: string[];
    streak: number;
    requestId?: number;
    snapshotId?: string | null;
    survived?: { handler: string; command?: string };
    /** The handler that was running when it failed (to replay it in a test room). */
    event?: { handler?: string; command?: string };
    earlier?: string;
    /** Already picked up once after a restart (it isn't again, so a restart loop can't loop the fix). */
    resumed?: boolean;
  };
}

/**
 * Report cards (apps/runner/src/agent/report.ts): one row per check of a
 * bot. "running" while the checks run; the newest "done" one is the card on
 * the Checks tab, and the ones before it are its history.
 */
/** Step 34: a bot's scheduled jobs ("python report.py" every day at 09:00), run by the runner. */
export const botJobs = pgTable("bot_jobs", {
  id:         serial("id").primaryKey(),
  projectId:  integer("project_id").notNull(),
  command:    varchar("command", { length: 300 }).notNull(),
  schedule:   varchar("schedule", { length: 100 }).notNull(),
  timezone:   varchar("timezone", { length: 64 }).default("UTC").notNull(),
  enabled:    boolean("enabled").default(true).notNull(),
  lastRunAt:  ts("last_run_at"),
  lastExit:   integer("last_exit"),
  lastOutput: text("last_output"),
  createdAt:  createdAt(),
}, (t) => ({
  projectIdx: index("bot_jobs_project_idx").on(t.projectId),
}));

/** Step 40: people invited to a team who don't have an account yet; they join when they sign up with that email. */
export const teamInvites = pgTable("team_invites", {
  id:        serial("id").primaryKey(),
  orgId:     integer("org_id").notNull(),
  email:     varchar("email", { length: 255 }).notNull(),
  teamRole:  varchar("team_role", { length: 10 }).default("editor").notNull(),
  invitedBy: integer("invited_by").notNull(),
  createdAt: createdAt(),
}, (t) => ({
  orgEmailIdx: uniqueIndex("team_invites_org_email_idx").on(t.orgId, t.email),
}));

/** Step 40: phones and browsers that get alerts as notifications (Web Push). */
export const pushSubscriptions = pgTable("push_subscriptions", {
  id:        serial("id").primaryKey(),
  userId:    integer("user_id").notNull(),
  endpoint:  text("endpoint").notNull(),
  p256dh:    varchar("p256dh", { length: 200 }).notNull(),
  auth:      varchar("auth", { length: 100 }).notNull(),
  createdAt: createdAt(),
}, (t) => ({
  endpointIdx: uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint),
  userIdx:     index("push_subscriptions_user_idx").on(t.userId),
}));

/** Step 40: keys the server makes for itself once (the Web Push key pair), shared by the API and the runner. */
export const appKeys = pgTable("app_keys", {
  name:      varchar("name", { length: 40 }).primaryKey(),
  value:     text("value").notNull(),
  createdAt: createdAt(),
});

/** Step 36: where a user's alerts go (one row per user). The Telegram token is encrypted. */
export const alertSettings = pgTable("alert_settings", {
  userId:         integer("user_id").primaryKey(),
  email:          boolean("email").default(false).notNull(),
  discordWebhook: varchar("discord_webhook", { length: 300 }),
  telegramToken:  text("telegram_token"),
  telegramChatId: varchar("telegram_chat_id", { length: 40 }),
  quietStart:     integer("quiet_start"),
  quietEnd:       integer("quiet_end"),
  timeZone:       varchar("time_zone", { length: 64 }).default("UTC").notNull(),
  weeklyReport:   boolean("weekly_report").default(false).notNull(),
  lastWeeklyAt:   ts("last_weekly_at"),
  updatedAt:      updatedAt(),
});

/** Step 36: one row per problem (not per crash). Open while closedAt is null; sentAt null = not sent yet (quiet hours). */
export const botAlerts = pgTable("bot_alerts", {
  id:         serial("id").primaryKey(),
  projectId:  integer("project_id").notNull(),
  kind:       varchar("kind", { length: 24 }).notNull(),
  detail:     text("detail").default("").notNull(),
  openedAt:   ts("opened_at").defaultNow().notNull(),
  lastSeenAt: ts("last_seen_at").defaultNow().notNull(),
  sentAt:     ts("sent_at"),
  sentTo:     varchar("sent_to", { length: 100 }),
  error:      varchar("error", { length: 300 }),
  closedAt:   ts("closed_at"),
}, (t) => ({
  projectIdx: index("bot_alerts_project_idx").on(t.projectId, t.openedAt),
}));

export const botReports = pgTable("bot_reports", {
  id:         serial("id").primaryKey(),
  projectId:  integer("project_id").notNull(),
  status:     varchar("status", { length: 10 }).default("running").notNull(),
  trigger:    varchar("trigger", { length: 12 }).notNull(),
  reds:       integer("reds").default(0).notNull(),
  warns:      integer("warns").default(0).notNull(),
  data:       jsonb("data").$type<Record<string, unknown>>(),
  error:      varchar("error", { length: 400 }),
  createdAt:  createdAt(),
  finishedAt: ts("finished_at"),
}, (t) => ({
  projectIdx: index("bot_reports_project_idx").on(t.projectId, t.id),
}));
