// Sector classification and the first wedge draft (spec §6 classify, §10 Wedge). Headless Claude
// Code on the subscription (`claude -p`, isolated CLAUDE_CONFIG_DIR, no tools, JSON schema), the
// same backend pattern as Kapitalradar. Cached by (input hash, model, prompt version), so a re-run
// costs nothing. CLASSIFIER=rules, or a backend failure, falls back to mapping the source's sector
// tags, recorded as sector_source "rules".
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { config, type Pitch } from "../config";
import { sha256 } from "../domain/basics";
import { SECTORS, type Sector } from "../domain/vocab";
import { getCached, putCached } from "./cache";

export const MODEL_ID = "claude-opus-5-5";
/** Bump when the sector list or instructions change: cached answers are keyed by it. */
export const PROMPT_VERSION = "classify-v2";
const PROMPT_FILE = "prompts/classify-v1.md";

export interface ClassifyInput {
  name: string;
  description: string | null;
  website: string | null;
  country: string | null;
  city: string | null;
  sourceSectors: string[];
  investors: string[];
}

export const classificationSchema = z.object({
  sector: z.enum(SECTORS),
  isVentureStartup: z.boolean(),
  treasuryComplexity: z.boolean(),
  remoteFirst: z.boolean(),
  // Trimmed, not rejected: an over-long sentence is still a usable draft.
  wedge: z.string().transform((s) => s.trim().slice(0, 220)),
  rationale: z.string().transform((s) => s.trim().slice(0, 400)),
});
export type Classification = z.infer<typeof classificationSchema> & { source: "claude" | "rules" };

const JSON_SCHEMA = {
  type: "object",
  properties: {
    sector: { type: "string", enum: [...SECTORS] },
    isVentureStartup: { type: "boolean" },
    treasuryComplexity: { type: "boolean" },
    remoteFirst: { type: "boolean" },
    wedge: { type: "string", maxLength: 200 },
    rationale: { type: "string", maxLength: 300 },
  },
  required: ["sector", "isVentureStartup", "treasuryComplexity", "remoteFirst", "wedge", "rationale"],
  additionalProperties: false,
} as const;

export class UsageLimitError extends Error {}

/** The real executable: on Windows `claude` is a .cmd shim that needs a shell, so use the .exe. */
function claudeBinary(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  if (process.platform === "win32" && process.env.APPDATA) {
    const exe = join(process.env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    if (existsSync(exe)) return exe;
  }
  return "claude";
}

export function claudeAvailable(): string | null {
  const configDir = resolve(process.env.CLAUDE_CONFIG_DIR_CLASSIFIER ?? ".claude-classifier");
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN || existsSync(join(configDir, ".credentials.json"))) return null;
  return `no Claude login in ${configDir} and no CLAUDE_CODE_OAUTH_TOKEN`;
}

export interface ClaudeCall {
  systemPrompt: string;
  message: string;
  jsonSchema: object;
  /** Built-in tools to allow (e.g. WebSearch, WebFetch); none by default. */
  tools?: string[];
  effort?: "low" | "medium" | "high";
  timeoutMs?: number;
}

/**
 * One headless `claude -p` call on the subscription: isolated config dir, empty working directory,
 * no MCP, no settings, allowlisted environment, structured JSON output. Tools are off unless named;
 * named tools are auto-approved (read-only web tools only, by convention).
 */
export function callClaude(c: ClaudeCall): Promise<unknown> {
  const configDir = resolve(process.env.CLAUDE_CONFIG_DIR_CLASSIFIER ?? ".claude-classifier");
  const cwd = resolve(".data/classifier-cwd"); // empty, so no project instructions load
  mkdirSync(cwd, { recursive: true });
  const tools = c.tools ?? [];
  const timeoutMs = c.timeoutMs ?? 180_000;
  const args = [
    "-p",
    "--model", MODEL_ID,
    "--effort", c.effort ?? "low",
    "--system-prompt", c.systemPrompt,
    "--json-schema", JSON.stringify(c.jsonSchema),
    "--tools", tools.join(","),
    ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources", "",
    "--output-format", "json",
  ];
  const message = c.message;
  return new Promise((done, fail) => {
    // Allowlisted environment: the child never sees the database, Apollo, search or Sheet secrets.
    const pass = ["PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "CLAUDE_CODE_OAUTH_TOKEN"];
    const env = Object.fromEntries(pass.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
    const child = spawn(claudeBinary(), args, { cwd, env: { ...env, CLAUDE_CONFIG_DIR: configDir } });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`claude -p timed out after ${timeoutMs / 1000} s`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(new Error(`could not start claude: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let j: Record<string, unknown>;
      try {
        j = JSON.parse(out);
      } catch {
        const msg = `${err}\n${out}`.slice(0, 400);
        return fail(/usage limit|rate limit|limit reached|429/i.test(msg) ? new UsageLimitError(msg) : new Error(`claude exit ${code}, no JSON: ${msg}`));
      }
      if (j.is_error) {
        const text = String(j.result ?? "");
        return fail(j.api_error_status === 429 || /usage limit|limit reached|rate limit/i.test(text) ? new UsageLimitError(text) : new Error(`claude error: ${text.slice(0, 300)}`));
      }
      done(j.structured_output ?? safeJson(String(j.result ?? "")));
    });
    child.stdin.end(message); // over stdin: no argument-length limits
  });
}

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// ---- rules fallback ------------------------------------------------------------------------

const RULES: [RegExp, Sector][] = [
  [/crypto|blockchain|web3|defi|token|digital asset/i, "web3"],
  [/insurtech|fintech|payment|banking software|wealth|lending|regtech|neobank/i, "fintech"],
  [/\bbank(ing)?\b/i, "banking"],
  [/\binsurance\b/i, "insurance"],
  [/\bai\b|artificial intelligence|machine learning|llm|genai|agent/i, "ai"],
  [/robot|drone|autonomous/i, "robotics"],
  [/longevity|ageing|aging/i, "longevity"],
  [/biotech|therapeutic|drug|pharma|life science/i, "biotech"],
  [/medtech|medical device|diagnostic/i, "medtech"],
  [/health/i, "healthtech"],
  [/deep ?tech|quantum|semiconductor|photonic|space|material/i, "deeptech"],
  [/food|beverage|drink|agri|protein|restaurant|grocery|nutrition/i, "food"],
  [/consumer|d2c|e-?commerce|retail|fashion|beauty|lifestyle|sports|travel|gaming/i, "consumer"],
  [/software|saas|b2b|enterprise|developer|cyber|security|data/i, "saas"],
];

export function rulesClassification(input: ClassifyInput): Classification {
  // Source tags first (curated), then the description.
  const pick = (text: string) => RULES.find(([re]) => re.test(text))?.[1];
  const sector = pick(input.sourceSectors.join(" ")) ?? pick(`${input.description ?? ""} ${input.name}`) ?? "other";
  return {
    source: "rules",
    sector,
    isVentureStartup: true,
    treasuryComplexity: sector === "web3",
    remoteFirst: /remote[- ]first|fully remote|distributed team/i.test(input.description ?? ""),
    wedge: "",
    rationale: `mapped from source tags: ${input.sourceSectors.join(", ") || "none"}`,
  };
}

/**
 * Fill the reader's role and bio from the profile. Without a bio the paragraph is left out.
 * The pitch only shapes the wedge draft (drafted once), so changing it needs no cache bump.
 */
export function renderPrompt(template: string, pitch: Pitch): string {
  const about = pitch.about.trim() ? `\nThe reader of the wedge is ${pitch.about.trim()} Do not mention the reader in the wedge; write the company-specific problem only.\n` : "";
  return template.replace("{{role}}", pitch.role).replace("{{about}}", about);
}

// ---- runner --------------------------------------------------------------------------------

export const classificationHash = (input: ClassifyInput) => sha256(JSON.stringify(input));

export interface ClassifierRun {
  classify(input: ClassifyInput): Promise<Classification>;
  stats: { cached: number; claude: number; rules: number; errors: number };
  /** Why Claude is not used, if it isn't (logged in the run). */
  disabledReason: string | null;
}

export function classifier(opts: { cap: number }): ClassifierRun {
  const mode = process.env.CLASSIFIER ?? "claude";
  let disabledReason = mode === "rules" ? "CLASSIFIER=rules" : claudeAvailable();
  let prompt: string | null = null;
  const stats = { cached: 0, claude: 0, rules: 0, errors: 0 };
  const run: ClassifierRun = {
    stats,
    get disabledReason() {
      return disabledReason;
    },
    async classify(input) {
      const key = `${MODEL_ID}:${PROMPT_VERSION}:${classificationHash(input)}`;
      const hit = await getCached("classification", key);
      if (hit) {
        stats.cached++;
        return { ...classificationSchema.parse(hit), source: "claude" };
      }
      if (!disabledReason && stats.claude >= opts.cap) disabledReason = `classification cap (${opts.cap}) reached this run`;
      if (disabledReason) {
        stats.rules++;
        return rulesClassification(input);
      }
      prompt ??= renderPrompt(readFileSync(PROMPT_FILE, "utf8"), config().pitch);
      try {
        const raw = await callClaude({ systemPrompt: prompt, message: JSON.stringify(input, null, 1), jsonSchema: JSON_SCHEMA });
        const parsed = classificationSchema.parse(raw);
        await putCached("classification", key, parsed);
        stats.claude++;
        return { ...parsed, source: "claude" };
      } catch (e) {
        if (e instanceof UsageLimitError) disabledReason = `subscription usage limit: ${e.message.slice(0, 120)}`;
        stats.errors++;
        console.error(`[classify] ${input.name}: ${(e as Error).message.slice(0, 200)}; using rules`);
        stats.rules++;
        return rulesClassification(input);
      }
    },
  };
  return run;
}
