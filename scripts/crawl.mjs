#!/usr/bin/env node
/**
 * Bulk crawler: walks Awwwards listings into the local index, then optionally fetches site details,
 * element listings and live-site inspections. Single process, resumable, same politeness rules as the
 * MCP server (honest User-Agent, one request at a time per host, 3 s gap on awwwards.com, Retry-After
 * pauses, never bypasses a challenge). Run with: npm run build && npm run crawl -- [flags]
 *
 *   --filters a,b,c     listing filters to walk (default: the six award listings)
 *   --all-filters       every filter from awwwards_list_filters
 *   --details           fetch /sites/<slug> for every indexed site without details
 *   --elements          walk every element category listing (needs AWWWARDS_MCP_IGNORE_ROBOTS=1)
 *   --inspect           inspect the live site of every site with details and no inspection
 *   --max-requests N    stop cleanly after N uncached requests (default: no limit)
 *   --no-resume         ignore <data dir>/crawl-state.json and start over
 *   --refresh           refetch page 1 of each filter first, to pick up new winners
 *
 * A file named STOP in the data dir stops the run cleanly before its next request.
 * Exit codes: 0 finished or --max-requests reached, 2 awwwards.com refused (403/429/challenge), 3 stop file, 130 interrupted.
 */
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const flag = name => argv.includes(`--${name}`);
const option = name => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const known = new Set(["--filters", "--all-filters", "--details", "--elements", "--inspect", "--max-requests", "--resume", "--no-resume", "--refresh"]);
for (const [i, arg] of argv.entries()) {
  if (arg.startsWith("--") && !known.has(arg)) fail(`Unknown flag ${arg}. See the header of scripts/crawl.mjs.`);
  if (!arg.startsWith("--") && !["--filters", "--max-requests"].includes(argv[i - 1])) fail(`Unexpected argument ${arg}.`);
}
const maxRequests = option("max-requests") === undefined ? Infinity : Number(option("max-requests"));
if (!(maxRequests > 0)) fail("--max-requests needs a positive number.");

// The crawler may use most of the hour; the 3 s gap still caps it at 1200 requests an hour.
process.env.AWWWARDS_MCP_HOURLY_BUDGET ??= "1100";
process.env.AWWWARDS_MCP_ROLE = "crawl"; // its own hourly budget, separate from the MCP server's
const { BASE, DATA_DIR, IGNORE_ROBOTS, TTL } = await import("../dist/constants.js");
const { FetchError } = await import("../dist/http.js");
const { parseFilters } = await import("../dist/parse.js");
const loaders = await import("../dist/loaders.js");
const { fetcher, store } = loaders;

const STATE_FILE = path.join(DATA_DIR, "crawl-state.json");
const ELEMENTS_DIR = path.join(DATA_DIR, "elements");
const fresh = { listings: {}, elements: {}, details_failed: {}, inspect_failed: {}, failed_hosts: {}, requests: 0 };
let state = fresh;
if (!flag("no-resume")) {
  try {
    state = { ...fresh, ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) };
  } catch {
    // no saved state yet
  }
}
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...state, saved_at: new Date().toISOString() }, null, 2));

// Count every request that went to the network (robots.txt included).
let used = 0;
const get = fetcher.get.bind(fetcher);
fetcher.get = async (...args) => {
  const result = await get(...args);
  if (!result.fromCache) {
    used++;
    state.requests++;
  }
  return result;
};

const controller = new AbortController();
let interrupted = false;
process.on("SIGINT", () => {
  interrupted = true;
  controller.abort(new Error("interrupted"));
});
process.on("SIGTERM", () => {
  interrupted = true;
  controller.abort(new Error("terminated"));
});
const signal = controller.signal;

const log = line => console.log(`${new Date().toISOString().slice(11, 19)} [${used}/${maxRequests === Infinity ? "∞" : maxRequests}] ${line}`);
function fail(message) {
  console.error(message);
  process.exit(1);
}
function finish(code, message) {
  save();
  const stats = store.stats();
  log(`${message} Index: ${stats.sites} sites, ${stats.with_details} with details, ${stats.inspected} inspected. State saved to ${STATE_FILE}.`);
  process.exit(code);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Runs one step; returns false to skip the item. Exits on a block from awwwards.com, on Ctrl-C and at the request cap. */
async function step(label, task) {
  for (;;) {
    if (interrupted) finish(130, "Interrupted.");
    if (fs.existsSync(path.join(DATA_DIR, "STOP"))) finish(3, "Stop file found; stopping.");
    if (used >= maxRequests) finish(0, `Reached --max-requests ${maxRequests}; run the same command again to continue.`);
    try {
      await task();
    } catch (error) {
      if (interrupted) finish(130, "Interrupted.");
      if (error instanceof FetchError && error.reason === "budget") {
        log(`Hourly budget spent; waiting 60 s. (${error.message.slice(0, 120)})`);
        await sleep(60_000);
        continue;
      }
      if (fetcher.lastBlock) finish(2, `awwwards.com refused: ${fetcher.lastBlock} Stopping.`);
      log(`${label} failed: ${error instanceof Error ? error.message.slice(0, 200) : error}`);
      return false;
    }
    if (fetcher.lastBlock) finish(2, `awwwards.com refused: ${fetcher.lastBlock} Stopping.`);
    return true;
  }
}

log(`Crawl starting. robots.txt ${IGNORE_ROBOTS ? "IGNORED (AWWWARDS_MCP_IGNORE_ROBOTS=1)" : "honoured"}; data in ${DATA_DIR}.`);

// (a) listings
let filters = (option("filters") ?? "sites_of_the_day,sites_of_the_month,sites_of_the_year,developer,honorable,nominees").split(",").map(f => f.trim()).filter(Boolean);
if (flag("all-filters")) {
  await step("filters", async () => {
    const result = await fetcher.get(`${BASE}/websites/`, { ttlMs: TTL.filters, signal });
    filters = [...new Set(parseFilters(loaders.dom(result.body)).map(filter => filter.slug))];
  });
}
for (const filter of filters) {
  if (flag("refresh")) {
    await step(`refresh ${filter}`, async () => {
      const { sites } = await loaders.loadListing(filter, 1, signal, true);
      log(`refresh ${filter} p1: ${sites.length} sites`);
    });
  }
  const progress = (state.listings[filter] ??= { next_page: 1, done: false, sites: 0 });
  while (!progress.done) {
    const ok = await step(`listing ${filter} p${progress.next_page}`, async () => {
      const { sites, hasNext } = await loaders.loadListing(filter, progress.next_page, signal);
      progress.sites += sites.length;
      log(`listing ${filter} p${progress.next_page}: ${sites.length} sites${hasNext ? "" : " (last page)"}`);
      progress.done = !hasNext || sites.length === 0;
      progress.next_page++;
    });
    if (!ok) progress.done = true;
    save();
  }
}

// (b) details, award winners first, newest first
if (flag("details")) {
  const rank = record => (record.seen_in.some(f => f.startsWith("sites_of_the_")) ? 0 : record.seen_in.includes("developer") ? 1 : 2);
  const todo = store
    .all()
    .filter(record => !record.detail && !state.details_failed[record.slug])
    .sort((a, b) => rank(a) - rank(b) || (b.card?.date ?? "").localeCompare(a.card?.date ?? ""));
  log(`details: ${todo.length} sites to fetch`);
  for (const record of todo) {
    const ok = await step(`details ${record.slug}`, async () => {
      const { detail } = await loaders.loadSite(record.slug, signal);
      log(`details ${record.slug}: ${detail.score ?? "-"}${detail.dev_score !== undefined ? ` dev ${detail.dev_score}` : ""} ${detail.elements.length} elements`);
    });
    if (!ok) state.details_failed[record.slug] = true;
    save();
  }
}

// (c) element listings
if (flag("elements")) {
  if (!IGNORE_ROBOTS) {
    log("elements: skipped. awwwards.com's robots.txt disallows /elements/*; the operator can opt in with AWWWARDS_MCP_IGNORE_ROBOTS=1.");
  } else {
    let categories = [];
    await step("element categories", async () => {
      categories = await loaders.loadElementCategories(signal);
    });
    log(`elements: ${categories.length} categories`);
    fs.mkdirSync(ELEMENTS_DIR, { recursive: true });
    for (const category of categories) {
      const file = path.join(ELEMENTS_DIR, `${category.slug}.json`);
      const progress = (state.elements[category.slug] ??= { next_page: 1, done: false, elements: 0 });
      while (!progress.done) {
        const ok = await step(`elements ${category.slug} p${progress.next_page}`, async () => {
          const { elements, hasNext } = await loaders.loadElements(category.slug, progress.next_page, signal);
          const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
          const seen = new Set(saved.map(card => card.slug));
          saved.push(...elements.filter(card => !seen.has(card.slug)).map(card => ({ ...card, category: card.category ?? category.name })));
          fs.writeFileSync(file, JSON.stringify(saved));
          progress.elements = saved.length;
          log(`elements ${category.slug} p${progress.next_page}: ${elements.length} elements (${saved.length} saved)${hasNext ? "" : " (last page)"}`);
          progress.done = !hasNext || elements.length === 0;
          progress.next_page++;
        });
        if (!ok) progress.done = true;
        save();
      }
    }
  }
}

// (d) live-site inspections, skipping hosts that failed
if (flag("inspect")) {
  const todo = store.all().filter(record => record.detail?.live_url && !record.inspection && !state.inspect_failed[record.slug]);
  log(`inspect: ${todo.length} sites to inspect`);
  for (const record of todo) {
    let host;
    try {
      host = new URL(record.detail.live_url).host;
    } catch {
      state.inspect_failed[record.slug] = "bad live URL";
      continue;
    }
    if (state.failed_hosts[host]) {
      state.inspect_failed[record.slug] = `host ${host} failed before`;
      continue;
    }
    let reason;
    const ok = await step(`inspect ${record.slug}`, async () => {
      try {
        const report = await loaders.inspectAndStore(record.slug, { render: false, maxCssFiles: 8, maxJsFiles: 10, signal });
        log(`inspect ${record.slug}: ${report.typography.font_faces.length} font faces, ${report.libraries.map(l => l.name).join(", ") || "no libraries"}`);
      } catch (error) {
        reason = error instanceof Error ? error.message.slice(0, 160) : String(error);
        throw error;
      }
    });
    if (!ok) {
      state.inspect_failed[record.slug] = reason ?? "failed";
      state.failed_hosts[host] = reason ?? "failed";
    }
    save();
  }
}

finish(0, "Crawl finished.");
