/**
 * One award model for every site: merged from the listings it was seen in, the awards on its detail page
 * and its developer score (a published dev score means the developer jury awarded it: on 2026-12-05,
 * 2,726 of 2,741 sites with a dev score were also in the Developer Award listing).
 */
import type { SiteRecord } from "./store.js";

export const AWARDS = ["Site of the Year", "Site of the Month", "Site of the Day", "Developer Award", "Honorable Mention", "Nominee"] as const;
export type Award = (typeof AWARDS)[number];

export const AWARD_SLUGS: Record<Award, string> = {
  "Site of the Year": "site-of-the-year",
  "Site of the Month": "site-of-the-month",
  "Site of the Day": "site-of-the-day",
  "Developer Award": "developer-award",
  "Honorable Mention": "honorable-mention",
  Nominee: "nominee"
};

const FROM_LISTING: Record<string, Award> = {
  sites_of_the_year: "Site of the Year",
  sites_of_the_month: "Site of the Month",
  sites_of_the_day: "Site of the Day",
  developer: "Developer Award",
  honorable: "Honorable Mention",
  nominees: "Nominee"
};

const norm = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");
const ALIASES = new Map<string, Award>([
  ...AWARDS.map(award => [norm(award), award] as [string, Award]),
  ...Object.entries(AWARD_SLUGS).map(([award, slug]) => [norm(slug), award as Award] as [string, Award]),
  ...Object.entries(FROM_LISTING).map(([listing, award]) => [norm(listing), award] as [string, Award]),
  ["sotd", "Site of the Day"],
  ["sotm", "Site of the Month"],
  ["soty", "Site of the Year"],
  ["dev", "Developer Award"],
  ["honorablemention", "Honorable Mention"],
  ["hm", "Honorable Mention"]
]);

/** Canonical award name for a name, slug, listing filter or badge ("SOTD"), or undefined. */
export function canonicalAward(value: string): Award | undefined {
  return ALIASES.get(norm(value));
}

/** "Dec 4, 2026" or "2026-12-04" to "2026-12-04". */
function isoDate(value?: string): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : `${value} UTC`);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined;
}

export interface AwardInfo {
  awards: { award: Award; date?: string }[];
  top_award?: Award;
  year?: number;
}

export function awardsOf(record: SiteRecord): AwardInfo {
  const found = new Map<Award, string | undefined>();
  const add = (award: Award | undefined, date?: string) => {
    if (award && (!found.has(award) || (!found.get(award) && date))) found.set(award, date);
  };
  for (const award of record.detail?.awards ?? []) add(canonicalAward(award.award), isoDate(award.date));
  for (const listing of record.seen_in) add(FROM_LISTING[listing]);
  if (record.detail?.dev_score !== undefined) add("Developer Award");
  const awards = AWARDS.filter(award => found.has(award)).map(award => (found.get(award) ? { award, date: found.get(award) } : { award }));
  const date = awards.find(award => award.date)?.date ?? isoDate(record.card?.date);
  return { awards, top_award: awards[0]?.award, year: date ? Number(date.slice(0, 4)) : undefined };
}

/** Lower is better; sites without an award sort last. */
export const awardRank = (award?: Award) => (award ? AWARDS.indexOf(award) : AWARDS.length);
