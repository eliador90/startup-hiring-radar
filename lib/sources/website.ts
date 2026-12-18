// Company websites: the Impressum usually shows the UID (CHE-xxx.xxx.xxx) or the Liechtenstein
// register number, which confirms a name match (spec §9). At most three pages per domain.
import { liRegistersInText, normalizeDomain, uidsInText } from "../domain/basics";
import { decodeEntities, findBoards, readBoard, remoteFromEurope, type BoardRef } from "./jobboards";
import { politeFetch } from "./http";

export interface SiteFacts {
  uids: string[];
  liRegisters: string[];
  title: string | null;
  /** Pages actually read, for the evidence trail. */
  pages: string[];
  error: string | null;
}

const LEGAL_LINK = /href="([^"#]*(?:impressum|imprint|legal|mentions-legales|legal-notice|disclaimer)[^"#]*)"/gi;

const visibleText = (html: string) => decodeEntities(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

async function page(url: string): Promise<{ html: string; url: string } | null> {
  const res = await politeFetch(url, { minIntervalMs: 1500, retries: 1, passStatuses: [401, 403, 404, 410], timeoutMs: 15_000 });
  if (!res.ok) {
    console.warn(`[site] ${url}: HTTP ${res.status}, page skipped`);
    return null;
  }
  if (!(res.headers.get("content-type") ?? "").includes("html")) {
    console.warn(`[site] ${url}: not HTML (${res.headers.get("content-type")}), page skipped`);
    return null;
  }
  return { html: (await res.text()).slice(0, 2_000_000), url: res.url };
}

// ---- remote-first signal (international companies) -----------------------------------------

/**
 * Statements about how the team works, never the product. Homepages and about pages describe the
 * product too ("software for distributed teams", "ortsunabhängig beglaubigen"), so there only the
 * unambiguous phrases count; careers and job-board pages may use the broader ones.
 */
const TEAM_PHRASES = [/remote[- ]first/i, /fully[- ]remote/i, /100\s?% remote/i, /(?:vollst(?:ä|ae)ndig|komplett)\s*remote/i];
const CAREERS_PHRASES = [
  ...TEAM_PHRASES,
  /remote[- ]friendly/i,
  /work (?:from )?anywhere/i,
  /work remotely/i,
  /distributed (?:team|company)/i,
  /remote(?:ly)? (?:team|company|culture|work(?:ing|place)?|job|position|role|option)s?\b/i,
  /\bremote\s*[(–—-]\s*(?:eu|europe|emea|dach|germany|austria|switzerland|worldwide|global)/i,
  /\b(?:europe|emea|dach|germany|worldwide)\s*[(–—-]?\s*remote\b/i,
  /ortsunabh(?:ä|ae)ngig/i,
  /remote[- ]arbeit|arbeite(?:n)? remote/i,
];
const CAREERS_URL = /career|jobs?\b|karriere|stellen|join|work-with-us|personio|greenhouse|lever\.co|ashbyhq|workable|recruitee|softgarden|smartrecruiters/i;
/** A match that is really the start of a product term ("remote operation centre"). */
const PRODUCT_REMOTE = /^remote(?:ly)?[- ](?:monitoring|sensing|patient|care|control|diagnos|access|support|maintenance|operation|inspection)/i;

export function remoteSignalInText(text: string, careersPage = false): string | null {
  for (const re of careersPage ? CAREERS_PHRASES : TEAM_PHRASES) {
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      if (!PRODUCT_REMOTE.test(text.slice(m.index))) return m[0].trim();
    }
  }
  return null;
}

const CAREERS_LINK = /href="([^"#]*(?:career|careers|jobs|job|karriere|stellen|join|work-with-us|team|about)[^"#]*)"/gi;
/** Hosted job boards a careers link often points to. */
const JOB_BOARDS = /(?:^|\.)(?:jobs\.personio\.(?:de|com)|join\.com|boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|recruitee\.com|softgarden\.io|jobs\.smartrecruiters\.com)$/;

/** An https link on one of the company's hosts or a hosted job board. */
export function onEmployerHost(url: string, domains: readonly (string | null)[]): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return u.protocol === "https:" && (JOB_BOARDS.test(host) || domains.some((d) => d && (host === d || host.endsWith(`.${d}`))));
  } catch {
    return false;
  }
}

/** Sites often redirect to another domain (acme.de → acme.ai): their own links live there. */
const siteDomains = (home: { url: string }, domain: string) => [domain, normalizeDomain(home.url)];

/** The site's careers links, its own or a hosted board's; careers before "team" and "about". */
function careersLinks(home: { html: string; url: string }, domain: string): string[] {
  const links = [...new Set([...home.html.matchAll(CAREERS_LINK)].map((m) => new URL(m[1]!, home.url).toString()))].filter((u) => onEmployerHost(u, siteDomains(home, domain)));
  return links.sort((a, b) => Number(/team|about/i.test(a)) - Number(/team|about/i.test(b)));
}

export interface RemoteFacts {
  phrase: string | null;
  url: string | null;
  pages: string[];
  error: string | null;
}

/**
 * Homepage, then up to three careers/job-board pages, until a remote-first phrase shows up. Last,
 * the job-board feeds those pages link or embed (Personio, Ashby, Greenhouse, Lever): careers pages
 * rendered with JavaScript show no locations, the feed does. A job located "Remote" counts.
 */
export async function readRemoteSignal(domain: string): Promise<RemoteFacts> {
  const facts: RemoteFacts = { phrase: null, url: null, pages: [], error: null };
  const boards: BoardRef[] = [];
  const look = (html: string, url: string) => {
    facts.pages.push(url);
    for (const b of findBoards(`${url} ${html}`)) if (!boards.some((x) => x.board === b.board && x.org === b.org)) boards.push(b);
    const phrase = remoteSignalInText(visibleText(html), CAREERS_URL.test(url));
    if (phrase) Object.assign(facts, { phrase, url });
    return phrase !== null;
  };
  const tryBoards = async () => {
    for (const b of boards.slice(0, 2)) {
      const jobs = await readBoard(b);
      const remote = jobs.find(remoteFromEurope);
      facts.pages.push(`${b.board}:${b.org} (${jobs.length} jobs)`);
      if (remote) return Object.assign(facts, { phrase: `remote job: ${remote.title} (${remote.location || "remote"})`, url: `${b.board}:${b.org}` });
    }
    return null;
  };
  try {
    const home = await page(`https://${domain}/`);
    if (!home) {
      facts.error = "homepage unavailable";
      return facts;
    }
    if (look(home.html, home.url)) return facts;
    for (const u of careersLinks(home, domain).slice(0, 3)) {
      const p = await page(u);
      if (p && look(p.html, p.url)) return facts;
    }
    await tryBoards();
  } catch (e) {
    facts.error = (e as Error).message.slice(0, 200);
    console.warn(`[site] ${domain}: ${facts.error}; remote check incomplete`);
  }
  return facts;
}

const ANCHOR = /<a\b[^>]*href="((?!javascript:|mailto:|tel:|data:)[^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi;

export interface CareerLink {
  title: string;
  location: string;
  url: string;
}

/** Job boards the site links or embeds, and the links on its careers pages (never team or about pages). */
export async function readCareers(domain: string): Promise<{ boards: BoardRef[]; links: CareerLink[] }> {
  const boards: BoardRef[] = [];
  const links: CareerLink[] = [];
  const look = (html: string, url: string) => {
    for (const b of findBoards(`${url} ${html}`)) if (!boards.some((x) => x.board === b.board && x.org === b.org)) boards.push(b);
  };
  try {
    const home = await page(`https://${domain}/`);
    if (!home) return { boards, links };
    look(home.html, home.url);
    const own = careersLinks(home, domain).filter((u) => !/team|about/i.test(u));
    const origin = new URL(home.url).origin;
    for (const u of (own.length ? own : ["/careers", "/karriere", "/jobs"].map((path) => origin + path)).slice(0, 3)) {
      const p = await page(u);
      if (!p) continue;
      look(p.html, p.url);
      if (!CAREERS_URL.test(p.url)) continue;
      for (const m of p.html.matchAll(ANCHOR)) {
        const title = visibleText(m[2]!).trim();
        if (!title || title.length > 200) continue;
        const url = new URL(m[1]!, p.url).toString();
        if (onEmployerHost(url, siteDomains(home, domain))) links.push({ title, location: "", url });
      }
    }
  } catch (e) {
    // An unreachable site says nothing about a role: the job boards may still answer.
    console.warn(`[site] ${domain}: ${(e as Error).message.slice(0, 200)}; careers check incomplete`);
  }
  return { boards, links };
}

/** One job ad, or null when it cannot be read. A 404 or 410 means it is gone; anything else says nothing. */
export async function readAd(url: string): Promise<{ url: string; gone: boolean; heading: string; text: string } | null> {
  try {
    const res = await politeFetch(url, { minIntervalMs: 1500, retries: 1, passStatuses: [401, 403, 404, 410, 429], timeoutMs: 15_000 });
    if (res.status === 404 || res.status === 410) return { url, gone: true, heading: "", text: "" };
    if (!res.ok) {
      console.warn(`[site] ${url}: HTTP ${res.status}, ad not read`);
      return null;
    }
    if (!(res.headers.get("content-type") ?? "").includes("html")) {
      console.warn(`[site] ${url}: not HTML (${res.headers.get("content-type")}), ad not read`);
      return null;
    }
    const html = (await res.text()).slice(0, 2_000_000);
    const tag = (t: string) => visibleText(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i").exec(html)?.[1] ?? "");
    return { url, gone: false, heading: `${tag("title")} ${tag("h1")}`, text: visibleText(html) };
  } catch (e) {
    console.warn(`[site] ${url}: ${(e as Error).message.slice(0, 200)}; ad not read`);
    return null;
  }
}

export async function readSite(domain: string): Promise<SiteFacts> {
  const facts: SiteFacts = { uids: [], liRegisters: [], title: null, pages: [], error: null };
  const add = (html: string, url: string) => {
    const text = visibleText(html);
    facts.uids = [...new Set([...facts.uids, ...uidsInText(text)])];
    facts.liRegisters = [...new Set([...facts.liRegisters, ...liRegistersInText(text)])];
    facts.pages.push(url);
  };
  try {
    const home = await page(`https://${domain}/`);
    if (!home) {
      facts.error = "homepage unavailable";
      console.warn(`[site] ${domain}: homepage unavailable; matching by name only`);
      return facts;
    }
    facts.title = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(home.html)?.[1]?.trim() ?? null;
    add(home.html, home.url);
    if (facts.uids.length || facts.liRegisters.length) return facts;
    const links = [...new Set([...home.html.matchAll(LEGAL_LINK)].map((m) => new URL(m[1]!, home.url).toString()))].filter((u) => new URL(u).hostname.endsWith(domain));
    const guesses = links.length ? links : [`https://${domain}/impressum`, `https://${domain}/imprint`];
    for (const u of guesses.slice(0, 2)) {
      const p = await page(u);
      if (!p) continue;
      add(p.html, p.url);
      if (facts.uids.length || facts.liRegisters.length) break;
    }
  } catch (e) {
    facts.error = (e as Error).message.slice(0, 200);
  }
  // Resolution falls back to Zefix name matching; say why the website did not help.
  if (facts.error) console.warn(`[site] ${domain}: ${facts.error}; matching by name only`);
  return facts;
}
