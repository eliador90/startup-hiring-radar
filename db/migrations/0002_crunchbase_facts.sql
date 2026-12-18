ALTER TABLE "companies" ADD COLUMN "cb_url" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "cb_employees" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "cb_funding_total_usd" bigint;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "cb_status" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "cb_checked_at" timestamp with time zone;