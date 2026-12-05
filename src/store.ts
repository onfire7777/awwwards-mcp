/** Local index of everything fetched so far: one JSON file per site, so the knowledge base grows incrementally. */
import fs from "node:fs";
import path from "node:path";
import { awardRank, awardsOf, canonicalAward } from "./awards.js";
import { DATA_DIR } from "./constants.js";
import type { Card, SiteDetail } from "./parse.js";

export interface SiteRecord {
  slug: string;
  card?: Card;
  detail?: SiteDetail;
  /** Listing filters this site was seen under, e.g. "sites_of_the_day", "three-js". */
  seen_in: string[];
  /** Condensed result of the last awwwards_inspect_site run. */
  inspection?: { at: string; fonts: string[]; libraries: string[]; scroll: string[] };
  updated_at: string;
}

export interface SearchQuery {
  text?: string;
  tags?: string[];
  seen_in?: string;
  min_score?: number;
  color?: string;
  details_only?: boolean;
  /** Canonical award name, slug or listing filter, e.g. "Site of the Month", "sotm", "developer". */
  award?: string;
  year?: number;
  sort: "score" | "date" | "award";
}

const SITES_DIR = path.join(DATA_DIR, "sites");
const file = (slug: string) => path.join(SITES_DIR, `${encodeURIComponent(slug)}.json`);

export class Store {
  constructor() {
    fs.mkdirSync(SITES_DIR, { recursive: true });
  }

  get(slug: string): SiteRecord | undefined {
    try {
      return JSON.parse(fs.readFileSync(file(slug), "utf8")) as SiteRecord;
    } catch {
      return undefined;
    }
  }

  update(slug: string, change: (record: SiteRecord) => void): SiteRecord {
    const record = this.get(slug) ?? { slug, seen_in: [], updated_at: "" };
    change(record);
    record.updated_at = new Date().toISOString();
    // Atomic replace: the crawl, the inspect worker and the server may write site files at the same time.
    const tmp = `${file(slug)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record));
    fs.renameSync(tmp, file(slug));
    return record;
  }

  addCards(cards: Card[], filter: string) {
    for (const card of cards) {
      if (card.kind !== "site") continue;
      this.update(card.slug, record => {
        record.card = card;
        if (!record.seen_in.includes(filter)) record.seen_in.push(filter);
      });
    }
  }

  all(): SiteRecord[] {
    return fs
      .readdirSync(SITES_DIR)
      .filter(name => name.endsWith(".json"))
      .map(name => this.get(decodeURIComponent(name.slice(0, -5))))
      .filter((record): record is SiteRecord => !!record);
  }

  stats() {
    const records = this.all();
    return { sites: records.length, with_details: records.filter(r => r.detail).length, inspected: records.filter(r => r.inspection).length };
  }

  search(query: SearchQuery): SiteRecord[] {
    const words = (query.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const wanted = (query.tags ?? []).map(norm);
    const target = query.color ? rgb(query.color) : undefined;
    const award = query.award ? canonicalAward(query.award) : undefined;
    if (query.award && !award) throw new Error(`Unknown award '${query.award}'. Use Site of the Year, Site of the Month, Site of the Day, Developer Award, Honorable Mention or Nominee.`);
    const matches = this.all().filter(record => {
      if (award || query.year) {
        const info = awardsOf(record);
        if (award && !info.awards.some(entry => entry.award === award)) return false;
        if (query.year && info.year !== query.year) return false;
      }
      if (query.details_only && !record.detail) return false;
      if (query.seen_in && !record.seen_in.includes(query.seen_in)) return false;
      if (query.min_score !== undefined && (record.detail?.score ?? 0) < query.min_score) return false;
      const tags = recordTags(record);
      if (!wanted.every(tag => tags.includes(tag))) return false;
      if (target && !(record.detail?.colors ?? []).some(color => distance(rgb(color.hex), target) <= 60)) return false;
      if (words.length === 0) return true;
      const haystack = haystackOf(record);
      return words.every(word => haystack.includes(word));
    });
    const date = (record: SiteRecord) => record.card?.date ?? "";
    if (query.sort === "award") {
      const rank = new Map(matches.map(record => [record.slug, awardRank(awardsOf(record).top_award)]));
      return matches.sort((a, b) => rank.get(a.slug)! - rank.get(b.slug)! || date(b).localeCompare(date(a)));
    }
    return matches.sort((a, b) =>
      query.sort === "score" ? (b.detail?.score ?? 0) - (a.detail?.score ?? 0) || date(b).localeCompare(date(a)) : date(b).localeCompare(date(a))
    );
  }
}

const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

function recordTags(record: SiteRecord): string[] {
  return [
    ...(record.card?.tags ?? []),
    ...(record.detail?.tags ?? []).flatMap(tag => [tag.name, tag.slug]),
    ...(record.inspection?.libraries ?? []),
    ...record.seen_in
  ].map(norm);
}

function haystackOf(record: SiteRecord): string {
  const detail = record.detail;
  return [
    record.slug,
    record.card?.title,
    ...(record.card?.tags ?? []),
    detail?.description,
    detail?.author?.name,
    ...(detail?.tags ?? []).map(tag => tag.name),
    ...(detail?.elements ?? []).flatMap(element => [element.title, element.category, ...element.tags]),
    ...(record.inspection ? [...record.inspection.fonts, ...record.inspection.libraries, ...record.inspection.scroll] : [])
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function rgb(hex: string): [number, number, number] {
  let value = hex.replace("#", "");
  if (value.length === 3) value = [...value].map(c => c + c).join("");
  const int = Number.parseInt(value.slice(0, 6), 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}

const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
