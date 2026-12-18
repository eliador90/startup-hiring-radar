import { describe, expect, it } from "vitest";
import { SheetClient, sheetForRun } from "./google";

// The constructor only parses the key; nothing here reaches Google.
const env = { serviceAccountJson: JSON.stringify({ client_email: "bot@example.iam.gserviceaccount.com", private_key: "not-a-real-key" }), sheetId: "sheet-1" };

describe("sheetForRun", () => {
  it("never hands a dry run a Sheet, even with credentials (decision 31)", () => {
    const r = sheetForRun(env, true);
    expect(r.sheet).toBeNull();
    expect(r.skipped).toMatch(/dry run/);
  });
  it("gives a real run the Sheet when credentials are set", () => {
    const r = sheetForRun(env, false);
    expect(r.sheet).toBeInstanceOf(SheetClient);
    expect(r.skipped).toBeNull();
  });
  it("falls back to CSV without credentials", () => {
    expect(sheetForRun({ serviceAccountJson: null, sheetId: "sheet-1" }, false)).toMatchObject({ sheet: null, skipped: expect.stringMatching(/not set/) });
  });
});
