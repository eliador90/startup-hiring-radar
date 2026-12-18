// Public job-board feeds. Careers pages often render their job list with JavaScript from one of
// these boards, so the page text holds no locations; the feed does. Only titles, locations and ad
// links are read: to find a remote role (the remote-first signal for "remote" countries) and to
// confirm an advertised finance/ops role.
import { z } from "zod";
import { politeFetch } from "./http";

export interface BoardRef {
  board: "personio" | "ashby" | "greenhouse" | "lever";
  org: string;
}

/** Board references found in page HTML (links, iframes, embed scripts). */
export function findBoards(html: string): BoardRef[] {
  const refs: BoardRef[] = [];
  const add = (board: BoardRef["board"], org: string | undefined) => {
    if (org && !refs.some((r) => r.board === board && r.org === org)) refs.push({ board, org });
  };
  for (const m of html.matchAll(/([a-z0-9-]+)\.jobs\.personio\.(?:de|com)/gi)) add("personio", m[1]!.toLowerCase());
  for (const m of html.matchAll(/jobs\.ashbyhq\.com\/([A-Za-z0-9._-]+)/g)) add("ashby", m[1]);
  for (const m of html.matchAll(/(?:boards|job-boards)(?:-api)?\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=|v1\/boards\/)?([A-Za-z0-9_-]+)/g)) if (m[1] !== "embed") add("greenhouse", m[1]);
  for (const m of html.matchAll(/jobs\.lever\.co\/([A-Za-z0-9_-]+)/g)) add("lever", m[1]);
  return refs;
}

export interface Job {
  title: string;
  location: string;
  remote: boolean;
  /** The ad itself. */
  url?: string | null;
}

/**
 * Board names to try for a company. One named after its full domain is taken as the company's own;
 * a shorter name can only confirm a role, since another firm may hold it (lever:nova is not Nova).
 */
export function boardGuesses(domain: string | null, name: string): (BoardRef & { owned: boolean })[] {
  const stem = domain?.split(".")[0] ?? "";
  const words = name.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter(Boolean);
  const owned = domain ? [domain] : [];
  const named = [stem, words.join(""), words[0] ?? ""].filter((s) => s.length >= 4);
  const refs: (BoardRef & { owned: boolean })[] = [];
  for (const [orgs, isOwned] of [[owned, true], [[...new Set(named)], false]] as const) {
    for (const org of orgs) for (const board of ["ashby", "greenhouse", "lever", "personio"] as const) {
      if (board !== "personio" || !org.includes(".")) refs.push({ board, org, owned: isOwned });
    }
  }
  return refs;
}

const REMOTE = /\bremote\b|homeoffice|home office|ortsunabh/i;
/** A remote role tied to the Americas says nothing about working from Europe. */
const AMERICAS = /\b(?:us|usa|u\.s\.|united states|canada|latam|americas?|new york|nyc|san francisco|sf|bay area|austin|boston|seattle|chicago|los angeles|miami|denver|toronto|ny|ca|tx|ma|wa)\b/i;

/** A job open to someone in Europe: remote, and not only in the Americas. */
export const remoteFromEurope = (j: Job) => j.remote && !(AMERICAS.test(j.location) && !/europe|emea|eu\b|germany|deutschland|dach|switzerland|austria|worldwide|global|anywhere/i.test(j.location));

const NAMED_ENTITIES: Record<string, string> = { amp: "&", nbsp: " ", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", eacute: "é", egrave: "è", agrave: "à" };

/** "Kaufm&auml;nnische" → "Kaufmännische": job titles are matched word for word. Unknown entities stay as they are. */
export const decodeEntities = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (entity, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED_ENTITIES[name] ?? entity;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });

const clean = (s: string) =>
  decodeEntities(s.replace(/<[^>]+>/g, " ").replace(/&lt;|&gt;|&quot;|&#39;/g, " "))
    .replace(/\s+/g, " ")
    .trim();

async function get(url: string): Promise<Response | null> {
  const res = await politeFetch(url, { minIntervalMs: 1000, retries: 1, passStatuses: [400, 403, 404, 410], timeoutMs: 15_000 });
  return res.ok ? res : null;
}

export async function readBoard(ref: BoardRef): Promise<Job[]> {
  const o = encodeURIComponent(ref.org);
  switch (ref.board) {
    case "personio": {
      const res = await get(`https://${o}.jobs.personio.de/xml`);
      if (!res) return [];
      const xml = await res.text();
      return [...xml.matchAll(/<position>([\s\S]*?)<\/position>/g)].map((m) => {
        const tag = (t: string) => clean(new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${t}>`).exec(m[1]!)?.[1] ?? "");
        const location = [tag("office"), tag("additionalOffices")].filter(Boolean).join(", ");
        return { title: tag("name"), location, remote: REMOTE.test(location), url: `https://${o}.jobs.personio.de/job/${tag("id")}` };
      });
    }
    case "ashby": {
      const res = await get(`https://api.ashbyhq.com/posting-api/job-board/${o}`);
      if (!res) return [];
      const body = z.object({ jobs: z.array(z.object({ title: z.string(), location: z.string().nullable().optional(), isRemote: z.boolean().nullable().optional(), workplaceType: z.string().nullable().optional(), jobUrl: z.string().nullable().optional(), isListed: z.boolean().nullable().optional() })) }).safeParse(await res.json());
      if (!body.success) throw new Error(`Ashby feed for ${ref.org} changed shape: ${body.error.issues[0]?.message}`);
      return body.data.jobs.filter((j) => j.isListed !== false).map((j) => ({ title: clean(j.title), location: clean(j.location ?? ""), remote: !!j.isRemote || /remote/i.test(j.workplaceType ?? "") || REMOTE.test(j.location ?? ""), url: j.jobUrl ?? null }));
    }
    case "greenhouse": {
      const res = await get(`https://boards-api.greenhouse.io/v1/boards/${o}/jobs`);
      if (!res) return [];
      const body = z.object({ jobs: z.array(z.object({ title: z.string(), absolute_url: z.string().nullable().optional(), location: z.object({ name: z.string().nullable().optional() }).nullable().optional() })) }).safeParse(await res.json());
      if (!body.success) throw new Error(`Greenhouse feed for ${ref.org} changed shape: ${body.error.issues[0]?.message}`);
      return body.data.jobs.map((j) => ({ title: j.title, location: j.location?.name ?? "", remote: REMOTE.test(j.location?.name ?? ""), url: j.absolute_url ?? null }));
    }
    case "lever": {
      const res = await get(`https://api.lever.co/v0/postings/${o}?mode=json`);
      if (!res) return [];
      const body = z.array(z.object({ text: z.string(), hostedUrl: z.string().nullable().optional(), workplaceType: z.string().nullable().optional(), categories: z.object({ location: z.string().nullable().optional() }).nullable().optional() })).safeParse(await res.json());
      if (!body.success) throw new Error(`Lever feed for ${ref.org} changed shape: ${body.error.issues[0]?.message}`);
      return body.data.map((j) => ({ title: j.text, location: j.categories?.location ?? "", remote: /remote/i.test(j.workplaceType ?? "") || REMOTE.test(j.categories?.location ?? ""), url: j.hostedUrl ?? null }));
    }
  }
}
