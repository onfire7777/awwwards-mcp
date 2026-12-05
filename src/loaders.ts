/**
 * Fetch (politely, cached), parse, and feed the local index. Shared by the MCP server (src/index.ts)
 * and the bulk crawler (scripts/crawl.mjs), so importing this does not start a server.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseHTML } from "linkedom";
import { ALLOW_LOCAL, BASE, DATA_DIR, TTL } from "./constants.js";
import { FetchError, isPrivateHost, PoliteFetcher } from "./http.js";
import { inspectSite, type InspectReport } from "./inspect.js";
import { parseCards, parseElementCategories, parseSite } from "./parse.js";
import { Store } from "./store.js";

// One queue, one cache, one index per process.
export const fetcher = new PoliteFetcher();
export const store = new Store();
const INSPECT_DIR = path.join(DATA_DIR, "inspect");
fs.mkdirSync(INSPECT_DIR, { recursive: true });

export const dom = (html: string) => parseHTML(html).document as unknown as Document;

export async function loadListing(filter: string, page: number, signal?: AbortSignal, refresh = false) {
  const url = `${BASE}/websites/${encodeURIComponent(filter)}/${page > 1 ? `?page=${page}` : ""}`;
  let result;
  try {
    result = await fetcher.get(url, { ttlMs: TTL.listing, signal, force: refresh });
  } catch (error) {
    if (error instanceof FetchError && error.status === 404) {
      throw new FetchError(`Awwwards has no listing for filter '${filter}'. Call awwwards_list_filters for valid award, category, tag, technology, country, font and colour filters.`, 404);
    }
    throw error;
  }
  const document = dom(result.body);
  const sites = parseCards(document).filter(card => card.kind === "site");
  store.addCards(sites, filter);
  return { sites, hasNext: !!document.querySelector(`a[href*="page=${page + 1}"]`), result };
}

export async function loadSite(slug: string, signal?: AbortSignal, refresh = false) {
  const result = await fetcher.get(`${BASE}/sites/${encodeURIComponent(slug)}`, { ttlMs: TTL.site, signal, force: refresh });
  const detail = parseSite(dom(result.body), slug);
  const record = store.update(slug, entry => {
    entry.detail = detail;
  });
  return { detail, record, result };
}

/** Element categories, read from the filter dropdown on /collections/ (allowed by robots.txt). */
export async function loadElementCategories(signal?: AbortSignal) {
  const result = await fetcher.get(`${BASE}/collections/`, { ttlMs: TTL.collection, signal });
  return parseElementCategories(dom(result.body));
}

/** One page of an element category listing, /elements/<category>/. robots.txt disallows these unless the switch is on. */
export async function loadElements(category: string, page: number, signal?: AbortSignal, refresh = false) {
  const url = `${BASE}/elements/${encodeURIComponent(category)}/${page > 1 ? `?page=${page}` : ""}`;
  let result;
  try {
    result = await fetcher.get(url, { ttlMs: TTL.listing, signal, force: refresh });
  } catch (error) {
    if (error instanceof FetchError && error.status === 404) {
      throw new FetchError(`Awwwards has no element category '${category}'. awwwards_list_filters with group='Element' lists them.`, 404);
    }
    throw error;
  }
  const document = dom(result.body);
  const elements = parseCards(document).filter(card => card.kind === "element");
  return { elements, hasNext: !!document.querySelector(`a[href*="page=${page + 1}"]`), result };
}

/** Inspect a live site (cached 7 days) and, given an Awwwards slug, store a summary on that site. */
export async function inspectAndStore(site: string, options: { render: boolean; maxCssFiles: number; maxJsFiles: number; refresh?: boolean; signal?: AbortSignal }) {
  let slug: string | undefined;
  let url = site.trim();
  if (!/^https?:\/\//i.test(url) || url.includes("awwwards.com/sites/")) {
    slug = slugOf(url, "/sites/");
    const detail = store.get(slug)?.detail ?? (await loadSite(slug, options.signal)).detail;
    if (!detail.live_url) throw new FetchError(`Awwwards lists no live URL for '${slug}'. Pass the site's https URL directly.`);
    url = detail.live_url;
  }
  // Plain http is never fetched: try the https form of the same URL and say so.
  let upgraded: string | undefined;
  if (/^http:\/\//i.test(url) && !(ALLOW_LOCAL && isPrivateHost(new URL(url).hostname))) {
    upgraded = url;
    url = `https://${url.slice("http://".length)}`;
  }
  const cacheFile = path.join(INSPECT_DIR, `${createHash("sha1").update(`${url}|${options.render}|${options.maxCssFiles}|${options.maxJsFiles}`).digest("hex")}.json`);
  let report: InspectReport | undefined;
  if (!options.refresh && fs.existsSync(cacheFile) && Date.now() - fs.statSync(cacheFile).mtimeMs < TTL.inspect) {
    report = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as InspectReport;
  }
  if (!report) {
    try {
      report = await inspectSite(url, fetcher, options);
    } catch (error) {
      if (!upgraded || options.signal?.aborted) throw error;
      throw new FetchError(`${upgraded} is listed with plain http, which this server does not fetch, and its https form ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (upgraded) report.notes.unshift(`Awwwards lists ${upgraded} (plain http); inspected ${url} instead.`);
    fs.writeFileSync(cacheFile, JSON.stringify(report));
  }
  if (slug) {
    const summary = {
      at: report.inspected_at,
      fonts: report.typography.font_faces.map(face => face.family).slice(0, 8),
      libraries: report.libraries.filter(library => !library.unconfirmed).map(library => library.name),
      scroll: report.scroll.signals.slice(0, 6)
    };
    store.update(slug, record => {
      record.inspection = summary;
    });
  }
  return report;
}

export const slugOf = (value: string, marker: string) => {
  const trimmed = value.trim();
  const index = trimmed.indexOf(marker);
  return decodeURIComponent((index >= 0 ? trimmed.slice(index + marker.length) : trimmed).split(/[/?#]/)[0]);
};
