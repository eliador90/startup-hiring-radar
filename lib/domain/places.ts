// City → canton for Swiss HQs (funding.tech.eu gives a city, Zefix a legal seat). Unknown places
// return null; the canton only feeds the local-area score bonus and the Sheet column.
import { normalizeName } from "./basics";

const CANTON_BY_PLACE: Record<string, string> = {
  zurich: "ZH", zuerich: "ZH", winterthur: "ZH", schlieren: "ZH", duebendorf: "ZH", wallisellen: "ZH", opfikon: "ZH", kloten: "ZH",
  uster: "ZH", waedenswil: "ZH", horgen: "ZH", thalwil: "ZH", kuesnacht: "ZH", "glattbrugg": "ZH", "regensdorf": "ZH", "dietikon": "ZH", "adliswil": "ZH",
  zug: "ZG", baar: "ZG", cham: "ZG", rotkreuz: "ZG", steinhausen: "ZG", risch: "ZG", huenenberg: "ZG", oberaegeri: "ZG", unteraegeri: "ZG",
  basel: "BS", allschwil: "BL", muttenz: "BL", pratteln: "BL", liestal: "BL", reinach: "BL", arlesheim: "BL",
  bern: "BE", biel: "BE", "biel bienne": "BE", thun: "BE", burgdorf: "BE",
  lausanne: "VD", ecublens: "VD", epalinges: "VD", nyon: "VD", renens: "VD", morges: "VD", yverdon: "VD", "yverdon les bains": "VD", vevey: "VD", montreux: "VD", "st sulpice": "VD",
  geneva: "GE", geneve: "GE", genf: "GE", "plan les ouates": "GE", carouge: "GE", meyrin: "GE",
  lucerne: "LU", luzern: "LU", kriens: "LU", horw: "LU", ebikon: "LU",
  "st. gallen": "SG", "st gallen": "SG", "sankt gallen": "SG", rapperswil: "SG", "rapperswil jona": "SG", wil: "SG",
  lugano: "TI", bellinzona: "TI", manno: "TI", mendrisio: "TI", locarno: "TI",
  aarau: "AG", baden: "AG", "baden daettwil": "AG", wettingen: "AG", brugg: "AG", villigen: "AG", wohlen: "AG",
  neuchatel: "NE", "la chaux de fonds": "NE", fribourg: "FR", freiburg: "FR", sion: "VS", martigny: "VS", visp: "VS",
  chur: "GR", davos: "GR", schaffhausen: "SH", solothurn: "SO", olten: "SO", grenchen: "SO", frauenfeld: "TG", kreuzlingen: "TG",
  pfaeffikon: "SZ", schwyz: "SZ", "freienbach": "SZ", lachen: "SZ", "wollerau": "SZ", stans: "NW", sarnen: "OW", altdorf: "UR", herisau: "AR", appenzell: "AI", glarus: "GL", delemont: "JU",
};

export function cantonOf(place: string | null | undefined): string | null {
  if (!place) return null;
  const key = normalizeName(place).replace(/\./g, "").trim();
  return CANTON_BY_PLACE[key] ?? CANTON_BY_PLACE[key.split(" ")[0] ?? ""] ?? null;
}

/** funding.tech.eu country names to ISO codes (only the ones we may ingest or meet). */
const ISO_BY_COUNTRY: Record<string, string> = {
  switzerland: "CH", liechtenstein: "LI", germany: "DE", austria: "AT", "united kingdom": "GB", france: "FR", netherlands: "NL",
  sweden: "SE", denmark: "DK", finland: "FI", norway: "NO", spain: "ES", italy: "IT", portugal: "PT", ireland: "IE", belgium: "BE", poland: "PL",
  estonia: "EE", luxembourg: "LU", "united states": "US", "czech republic": "CZ", czechia: "CZ",
};

export const isoCountry = (name: string | null | undefined): string | null => (name ? (ISO_BY_COUNTRY[name.toLowerCase().trim()] ?? null) : null);
