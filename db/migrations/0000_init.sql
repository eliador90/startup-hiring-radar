CREATE TABLE "cache" (
	"namespace" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cache_namespace_key_pk" PRIMARY KEY("namespace","key")
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uid" text,
	"li_register" text,
	"domain" text,
	"fte_id" text,
	"name" text NOT NULL,
	"country" text,
	"canton" text,
	"city" text,
	"description" text,
	"founded" integer,
	"source_sectors" text[] DEFAULT '{}'::text[] NOT NULL,
	"sector" text,
	"sector_source" text,
	"venture_style" boolean DEFAULT true NOT NULL,
	"treasury_complexity" boolean DEFAULT false NOT NULL,
	"remote_first" boolean DEFAULT false NOT NULL,
	"investors" text[] DEFAULT '{}'::text[] NOT NULL,
	"headcount" integer,
	"headcount_source" text,
	"enriched_at" timestamp with time zone,
	"apollo_org_id" text,
	"linkedin_url" text,
	"kapitalradar_tier" text,
	"sources" text[] DEFAULT '{}'::text[] NOT NULL,
	"match_confidence" text DEFAULT 'high' NOT NULL,
	"match_note" text,
	"manual" boolean DEFAULT false NOT NULL,
	"manual_note" text,
	"state" text DEFAULT 'candidate' NOT NULL,
	"close_reason" text,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"role_angles" text[] DEFAULT '{}'::text[] NOT NULL,
	"engagement_fit" text[] DEFAULT '{}'::text[] NOT NULL,
	"comp_hint" text,
	"score" real DEFAULT 0 NOT NULL,
	"score_parts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"runway_months_left" real,
	"total_raised_chf" bigint,
	"finance_check" text,
	"ops_check" text,
	"people_checked_at" timestamp with time zone,
	"xray_done_at" timestamp with time zone,
	"jobs" jsonb,
	"jobs_checked_at" timestamp with time zone,
	"wedge_draft" text,
	"wedge" text,
	"classification_hash" text,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_checked" timestamp with time zone,
	"last_change" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"title" text,
	"linkedin_url" text,
	"email" text,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"input" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"company_id" uuid,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "outreach" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT '' NOT NULL,
	"priority" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"do_not_contact" boolean DEFAULT false NOT NULL,
	"status_changed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"result" text NOT NULL,
	"profile_count" integer,
	"matching_titles" text[] DEFAULT '{}'::text[] NOT NULL,
	"evidence_url" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"date" date NOT NULL,
	"amount" bigint,
	"currency" text,
	"amount_chf" bigint,
	"stage" text NOT NULL,
	"source" text NOT NULL,
	"source_ref" text NOT NULL,
	"confidence" text NOT NULL,
	"evidence_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"apollo_paid_calls" integer DEFAULT 0 NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"type" text NOT NULL,
	"date" date NOT NULL,
	"summary" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence_url" text,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox" ADD CONSTRAINT "inbox_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach" ADD CONSTRAINT "outreach_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people_checks" ADD CONSTRAINT "people_checks_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_uid" ON "companies" USING btree ("uid");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_domain" ON "companies" USING btree ("domain");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_fte_id" ON "companies" USING btree ("fte_id");--> statement-breakpoint
CREATE INDEX "companies_state" ON "companies" USING btree ("state");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_company_name" ON "contacts" USING btree ("company_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_input" ON "inbox" USING btree ("input");--> statement-breakpoint
CREATE UNIQUE INDEX "overrides_company_kind" ON "overrides" USING btree ("company_id","kind");--> statement-breakpoint
CREATE INDEX "people_checks_company" ON "people_checks" USING btree ("company_id","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rounds_source_ref" ON "rounds" USING btree ("source","source_ref");--> statement-breakpoint
CREATE INDEX "rounds_company" ON "rounds" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signals_dedupe" ON "signals" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "signals_created" ON "signals" USING btree ("created_at");