// Web research check (replaces Apollo's people search, which the free Apollo plan blocks): headless
// Claude with read-only web tools looks for a finance leader, an ops leader, the founder and the
// company's status. Cached per company and month; at most `caps.researchPerRun` companies per run.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { companies } from "../../db/schema";
import { monthKey } from "../domain/basics";
import { cached } from "./cache";
import { recordCheck, type CheckContext } from "./checks";
import { callClaude, claudeAvailable, UsageLimitError } from "./classify";
import { markOpenRole } from "./roles";
import { insertContact, isInPlay, type CompanyRow } from "./store";

export const RESEARCH_VERSION = "research-v3";
const PROMPT_FILE = "prompts/research-v3.md";

const person = z.object({ found: z.boolean(), name: z.string().nullable(), title: z.string().nullable(), source: z.string().nullable() });
export const researchSchema = z.object({
  finance: person,
  ops: person,
  founder: z.object({ name: z.string().nullable(), title: z.string().nullable(), linkedin: z.string().nullable() }),
  status: z.enum(["operating", "acquired", "closed", "unknown"]),
  openRole: z.object({ open: z.boolean(), title: z.string().nullable(), source: z.string().nullable() }),
  notes: z.string().transform((s) => s.slice(0, 240)),
});
export type Research = z.infer<typeof researchSchema>;

const orNull = { type: ["string", "null"] };
const personJson = { type: "object", properties: { found: { type: "boolean" }, name: orNull, title: orNull, source: orNull }, required: ["found", "name", "title", "source"], additionalProperties: false };
const JSON_SCHEMA = {
  type: "object",
  properties: {
    finance: personJson,
    ops: personJson,
    founder: { type: "object", properties: { name: orNull, title: orNull, linkedin: orNull }, required: ["name", "title", "linkedin"], additionalProperties: false },
    status: { type: "string", enum: ["operating", "acquired", "closed", "unknown"] },
    openRole: { type: "object", properties: { open: { type: "boolean" }, title: orNull, source: orNull }, required: ["open", "title", "source"], additionalProperties: false },
    notes: { type: "string", maxLength: 200 },
  },
  required: ["finance", "ops", "founder", "status", "openRole", "notes"],
  additionalProperties: false,
};

export interface ResearchInput {
  name: string;
  website: string | null;
  country: string | null;
  city: string | null;
  description: string | null;
}

export async function researchCompany(input: ResearchInput): Promise<Research> {
  const raw = await callClaude({
    systemPrompt: readFileSync(PROMPT_FILE, "utf8"),
    message: JSON.stringify(input, null, 1),
    jsonSchema: JSON_SCHEMA,
    tools: ["WebSearch", "WebFetch"],
    timeoutMs: 300_000,
  });
  return researchSchema.parse(raw);
}

const DUE_STATES = new Set(["candidate", "qualified", "contacted", "in_conversation"]);

/** Pipeline companies (not Watch) never researched, or researched longer ago than the re-check window. */
export const researchDue = (c: CompanyRow, asOf: string, recheckDays: number) =>
  (DUE_STATES.has(c.state) || (c.manual && isInPlay(c))) &&
  (!c.researchedAt || Date.parse(`${asOf}T00:00:00Z`) - c.researchedAt.getTime() > recheckDays * 86_400_000);

export async function researchChecks(list: readonly CompanyRow[], ctx: CheckContext): Promise<{ researched: number; stopped: string | null }> {
  const unavailable = claudeAvailable();
  if (unavailable) return { researched: 0, stopped: unavailable };
  const d = await db();
  const todo = list.filter((c) => researchDue(c, ctx.asOf, ctx.cfg.checks.researchRecheckAfterDays)).sort((a, b) => b.score - a.score);
  const cap = ctx.cfg.caps.researchPerRun;
  if (todo.length > cap) ctx.log(`[research] ${todo.length} due, cap ${cap}; the rest waits for the next run`);
  let next = 0;
  let researched = 0;
  let stopped: string | null = null;
  const work = todo.slice(0, cap);
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (next < work.length && !stopped) {
        const c = work[next++]!;
        try {
          const r = await cached<Research>(RESEARCH_VERSION, `${c.id}:${monthKey(ctx.asOf)}`, () =>
            researchCompany({ name: c.name, website: c.domain, country: c.country, city: c.city, description: c.description }),
          );
          const titled = (p: Research["finance"]) => [p.name, p.title].filter(Boolean).join(", ");
          await recordCheck(c, "finance", "web", r.finance.found ? "leader_found" : "none_found", null, r.finance.found ? [titled(r.finance)] : [], r.finance.source, ctx.asOf);
          await recordCheck(c, "ops", "web", r.ops.found ? "leader_found" : "none_found", null, r.ops.found ? [titled(r.ops)] : [], r.ops.source, ctx.asOf);
          if (r.founder.name) await insertContact({ companyId: c.id, name: r.founder.name, title: r.founder.title ?? "Founder", linkedinUrl: r.founder.linkedin, source: "web" });
          if (r.openRole.open) await markOpenRole(c, r.openRole.title ?? "finance/ops leader", r.openRole.source, ctx.asOf);
          await d
            .update(companies)
            .set({
              financeCheck: r.finance.found ? "leader_found" : "none_found",
              opsCheck: r.ops.found ? "leader_found" : "none_found",
              webStatus: r.status === "acquired" ? "was_acquired" : r.status === "closed" ? "closed" : null,
              researchNotes: r.notes || null,
              researchedAt: new Date(),
              xrayDoneAt: null, // a fresh "none found" earns a fresh X-ray second check
            })
            .where(eq(companies.id, c.id));
          researched++;
          if (researched % 10 === 0) ctx.log(`[research] ${researched}/${work.length}`);
        } catch (e) {
          if (e instanceof UsageLimitError) stopped = `subscription usage limit: ${e.message.slice(0, 120)}`;
          else ctx.errors.push(`research ${c.name}: ${(e as Error).message.slice(0, 160)}`);
        }
      }
    }),
  );
  return { researched, stopped };
}
