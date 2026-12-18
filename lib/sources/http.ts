// Polite HTTP for external sources (same pattern as Kapitalradar): browser headers, a per-host
// minimum interval, retries with backoff on 429/5xx. Every failure throws with URL and status.

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

const lastRequestAt = new Map<string, number>();

export interface PoliteFetchOptions {
  minIntervalMs?: number;
  retries?: number;
  /** Statuses returned to the caller instead of thrown (e.g. 404 meaning "no match"). */
  passStatuses?: number[];
  timeoutMs?: number;
  init?: RequestInit;
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function politeFetch(url: string, opts: PoliteFetchOptions = {}): Promise<Response> {
  const { minIntervalMs = 1000, retries = 3, init = {}, passStatuses = [], timeoutMs = 20_000 } = opts;
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    // Reserve the slot synchronously, so concurrent callers queue instead of firing together.
    const now = Date.now();
    const at = Math.max(now, (lastRequestAt.get(host) ?? 0) + minIntervalMs);
    lastRequestAt.set(host, at);
    if (at > now) await sleep(at - now);
    let res: Response | undefined;
    let error: unknown;
    try {
      res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "User-Agent": USER_AGENT, "Accept-Language": "en,de;q=0.8,fr;q=0.6", ...init.headers },
      });
    } catch (e) {
      error = e;
    }
    if (res && (res.ok || passStatuses.includes(res.status))) return res;
    const retryable = !res || res.status === 429 || res.status >= 500;
    const reason = res ? `HTTP ${res.status}` : String(error);
    if (!retryable || attempt >= retries) throw new HttpError(`fetch failed: ${url} → ${reason}`, res?.status ?? null);
    const retryAfter = Number(res?.headers.get("retry-after"));
    console.warn(`[http] retry ${attempt + 1}/${retries} after ${reason}: ${url}`);
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 2000);
  }
}

export async function fetchJson(url: string, opts?: PoliteFetchOptions): Promise<unknown> {
  const res = await politeFetch(url, { ...opts, init: { ...opts?.init, headers: { Accept: "application/json", ...opts?.init?.headers } } });
  return res.json();
}
