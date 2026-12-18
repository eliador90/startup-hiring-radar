// Google Sheets REST with a service account (RS256 JWT → access token), no SDK. The service
// account's email needs edit access to the Sheet; nothing else is shared.
import { createSign } from "node:crypto";
import { z } from "zod";
import { politeFetch } from "../sources/http";

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const API = "https://sheets.googleapis.com/v4/spreadsheets";

const saSchema = z.object({ client_email: z.string(), private_key: z.string() });

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/**
 * The Sheet a run may read and write, or why it has none. A dry run never gets one: it would take in
 * edits without rewriting the tabs, and the next real run would read a stale copy and undo them
 * (decision 31).
 */
export function sheetForRun(env: { serviceAccountJson: string | null; sheetId: string | null }, dryRun: boolean): { sheet: SheetClient | null; skipped: string | null } {
  if (!env.serviceAccountJson || !env.sheetId) return { sheet: null, skipped: "Sheet sync (GOOGLE_SERVICE_ACCOUNT_JSON / SHEET_ID not set): CSV export instead" };
  if (dryRun) return { sheet: null, skipped: "Sheet sync (dry run): CSV export instead, your edits wait for the next real run" };
  return { sheet: new SheetClient(env.serviceAccountJson, env.sheetId), skipped: null };
}

export class SheetClient {
  private token: { value: string; expires: number } | null = null;
  private readonly sa: z.infer<typeof saSchema>;

  constructor(
    serviceAccountJson: string,
    readonly sheetId: string,
  ) {
    this.sa = saSchema.parse(JSON.parse(serviceAccountJson));
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iss: this.sa.client_email, scope: SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }))}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(this.sa.private_key).toString("base64url");
    const res = await politeFetch("https://oauth2.googleapis.com/token", {
      minIntervalMs: 0,
      init: { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }) },
    });
    const body = z.object({ access_token: z.string(), expires_in: z.number() }).parse(await res.json());
    this.token = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async call(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await politeFetch(`${API}/${this.sheetId}${path}`, {
      minIntervalMs: 300,
      passStatuses: [400, 403, 404],
      init: { ...init, headers: { Authorization: `Bearer ${await this.accessToken()}`, "Content-Type": "application/json", ...init.headers } },
    });
    // Google explains 4xx errors in the body (bad request field, missing share): keep that text.
    if (!res.ok) throw new Error(`Sheets API ${res.status} on ${path.split("?")[0] || "/"}: ${(await res.text()).slice(0, 400)}`);
    return res.json();
  }

  async tabs(): Promise<{ title: string; sheetId: number }[]> {
    const body = z.object({ sheets: z.array(z.object({ properties: z.object({ title: z.string(), sheetId: z.number() }) })) }).parse(await this.call("?fields=sheets.properties(title,sheetId)"));
    return body.sheets.map((s) => s.properties);
  }

  batchUpdate(requests: object[]): Promise<unknown> {
    return requests.length ? this.call(":batchUpdate", { method: "POST", body: JSON.stringify({ requests }) }) : Promise.resolve(null);
  }

  async read(tab: string): Promise<string[][]> {
    const body = z.object({ values: z.array(z.array(z.unknown())).optional() }).parse(await this.call(`/values/${encodeURIComponent(`'${tab}'`)}?valueRenderOption=FORMATTED_VALUE`));
    return (body.values ?? []).map((r) => r.map((c) => String(c ?? "")));
  }

  /**
   * Replace a tab's contents: write first, then clear only the rows below. A failed write leaves
   * the previous contents in place (spec §12: the Sheet keeps its last good state). RAW input: a
   * cell starting with "=" stays text, never a formula.
   */
  async replace(tab: string, rows: readonly (readonly (string | number)[])[]): Promise<void> {
    const width = Math.max(1, ...rows.map((r) => r.length));
    // Pad every row to full width so shorter rows overwrite stale cells to their right.
    const values = rows.map((r) => [...r, ...Array<string>(width - r.length).fill("")]);
    if (values.length) await this.call(`/values/${encodeURIComponent(`'${tab}'!A1`)}?valueInputOption=RAW`, { method: "PUT", body: JSON.stringify({ values }) });
    await this.call(`/values/${encodeURIComponent(`'${tab}'!A${values.length + 1}:ZZ`)}:clear`, { method: "POST", body: "{}" });
  }
}
