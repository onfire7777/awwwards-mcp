/**
 * End-to-end check of the built server against a local mock of awwwards.com and of an awarded site.
 * Run with: npm run build && npm test
 */
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import * as fx from "./fixtures.js";
import { awardsOf } from "../src/awards.js";

let origin = "";
let hits: string[] = [];
let blocked = false; // makes the mock answer 403 on listings, like a refusal from awwwards.com
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-mcp-test-"));
const client = new Client({ name: "test", version: "1.0.0" });

const mock = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", origin);
  hits.push(url.pathname + url.search);
  if (blocked && url.pathname.startsWith("/websites/")) return res.writeHead(403).end("Forbidden");
  const send = (body: string, type = "text/html") => {
    res.writeHead(200, { "content-type": type });
    res.end(body.replaceAll("LIVE_ORIGIN", origin + "/live"));
  };
  const routes: Record<string, () => void> = {
    "/robots.txt": () => send("User-agent: *\nDisallow: /elements/*\nDisallow: /websites/?\nDisallow: /live/private/\n", "text/plain"),
    "/websites/": () => send(fx.listingPage(1)),
    "/websites/sites_of_the_day/": () => send(fx.listingPage(Number(url.searchParams.get("page") ?? 1))),
    "/sites/garcy-studio": () => send(fx.sitePage),
    "/sites/casa-momo": () => send(fx.sitePage.replaceAll("Garcy Studio", "Casa Momo")),
    // .invalid never resolves (RFC 2606), so the https attempt fails without reaching a real host.
    "/sites/http-only": () => send(fx.sitePage.replace('class="toolbar-bts__item" href="LIVE_ORIGIN/"', 'class="toolbar-bts__item" href="http://http-only.invalid/"')),
    "/inspiration/k-studio-search": () => send(fx.elementPage),
    "/collections/": () => send(fx.collectionsPage),
    "/awwwards/collections/free-fonts/": () => send(fx.collectionPage),
    "/live/": () => send(fx.livePage.replaceAll('"/assets/', '"/live/assets/')),
    "/live/assets/main.css": () => send(fx.liveCss, "text/css"),
    "/live/assets/app.js": () => send(fx.liveJs, "text/javascript"),
    "/live/assets/chunk.js": () => send(fx.chunkJs, "text/javascript"),
    "/live/assets/gsap.js": () => send(fx.gsapJs, "text/javascript"),
    "/live/assets/lazy.js": () => send(fx.lazyJs, "text/javascript"),
    "/elements/menu/": () => send(fx.elementsPage(Number(url.searchParams.get("page") ?? 1)))
  };
  const route = routes[url.pathname];
  if (route) return route();
  res.writeHead(404).end("not found");
});

const call = async (name: string, args: Record<string, unknown> = {}, using = client) => {
  const result = await using.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[]).map(part => part.text).join("\n");
  return { ...result, text, data: result.structuredContent as Record<string, any> };
};

// A second server with the robots.txt opt-in switch on, and its own data dir.
const optInDir = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-mcp-optin-"));
const optIn = new Client({ name: "test-optin", version: "1.0.0" });
const crawlDir = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-mcp-crawl-"));
const env = (dir: string, extra: Record<string, string> = {}) => ({
  ...getDefaultEnvironment(), AWWWARDS_MCP_ALLOW_LOCAL: "1", AWWWARDS_MCP_BASE_URL: origin, AWWWARDS_MCP_DATA_DIR: dir, AWWWARDS_MCP_MIN_INTERVAL_MS: "1000", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1", ...extra
});

before(async () => {
  await new Promise<void>(resolve => mock.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: env(dataDir) }));
  // The crawl CLI has spent 500 requests this hour; the server's own budget (120) must not count them.
  const now = Date.now();
  fs.writeFileSync(path.join(optInDir, "state.json"), JSON.stringify({ budgets: { crawl: Array.from({ length: 500 }, (_, i) => now - i * 1000) } }));
  await optIn.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: env(optInDir, { AWWWARDS_MCP_IGNORE_ROBOTS: "1" }) }));
});

after(async () => {
  await client.close();
  await optIn.close();
  mock.close();
  for (const dir of [dataDir, optInDir, crawlDir]) fs.rmSync(dir, { recursive: true, force: true });
});

test("lists every tool", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    "awwwards_browse_awards", "awwwards_crawl_status", "awwwards_get_collection", "awwwards_get_element", "awwwards_get_site", "awwwards_inspect_site",
    "awwwards_list_collections", "awwwards_list_elements", "awwwards_list_filters", "awwwards_list_sites", "awwwards_search_index", "awwwards_sync_sites"
  ]);
});

test("filters are grouped, including colours without a label", async () => {
  const { data } = await call("awwwards_list_filters", { response_format: "json" });
  const by = (group: string) => data.filters.filter((f: any) => f.group === group).map((f: any) => f.slug);
  assert.deepEqual(by("Awards"), ["sites_of_the_day", "honorable"]);
  assert.deepEqual(by("Technology"), ["three-js", "gsap"]);
  assert.deepEqual(by("Country"), ["United States"]);
  assert.deepEqual(by("Color"), ["#CDDE7E", "#404040"]);
  assert.deepEqual(by("Element"), ["404_page", "hero_image", "menu"]);
});

test("listing returns cards, paginates, and is served from cache the second time", async () => {
  const first = await call("awwwards_list_sites", { response_format: "json" });
  assert.equal(first.data.sites.length, 2);
  assert.deepEqual(first.data.sites[0], {
    kind: "site", slug: "garcy-studio", title: "Garcy Studio", url: `${origin}/sites/garcy-studio`,
    tags: ["Design Agencies", "Animation", "3D", "Microinteractions"],
    thumbnail: "https://assets.awwwards.com/awards/submissions/2026/10/garcy-studio.png", live_url: `${origin}/live/`, date: "2026-12-04"
  });
  assert.deepEqual(first.data.next, { page: 2, offset: 0 });
  const before = hits.length;
  const again = await call("awwwards_list_sites", { require_tags: ["typography"], response_format: "json" });
  assert.equal(hits.length, before, "second call must not hit the network");
  assert.deepEqual(again.data.sites.map((s: any) => s.slug), ["casa-momo"]);
  const page2 = await call("awwwards_list_sites", { page: 2, response_format: "json" });
  assert.equal(page2.data.has_more, false);
});

test("site detail: award, scores, palette, tags, elements with categories", async () => {
  const { data, isError, text } = await call("awwwards_get_site", { slug: `${origin}/sites/garcy-studio`, response_format: "json" });
  assert.ok(!isError, text);
  assert.equal(data.title, "Garcy Studio");
  assert.deepEqual(data.awards, [{ award: "Site of the Day", date: "Dec 4, 2026" }]);
  assert.equal(data.score, 7.31);
  assert.deepEqual(data.scores, { design: 7.34, usability: 6.86, creativity: 7.84, content: 7.42 });
  assert.equal(data.dev_score, 7.32);
  assert.deepEqual(data.dev_scores, { semantics: 7.4, animations: 7.6, accessibility: 6.8, wpo: 7.2, responsive: 7.25, markup: 7.6 });
  assert.equal(data.live_url, `${origin}/live/`);
  assert.deepEqual(data.author, { name: "garcy studio", profile_url: `${origin}/garcystudio/` });
  assert.match(data.description, /^An independent design studio brought to life through playful/);
  assert.deepEqual(data.colors, [{ hex: "#F9FC50", filter: "#CDDE7E" }, { hex: "#000000", filter: "#404040" }]);
  assert.deepEqual(data.tags.map((t: any) => t.slug), ["design-agencies", "3d", "css3"]);
  assert.deepEqual(data.elements.map((e: any) => [e.slug, e.category]), [["k-studio-search", "Menu"], ["client-stories", "Scroll"]]);
  assert.equal(data.screenshots.length, 2);
  const markdown = await call("awwwards_get_site", { slug: "garcy-studio" });
  assert.match(markdown.text, /Score: 7\.31\/10 \(design 7\.34/);
  assert.match(markdown.text, /Developer score: 7\.32\/10 \(semantics 7\.4, animations 7\.6, accessibility 6\.8, WPO 7\.2, responsive 7\.25, markup 7\.6\)/);
});

test("element, collections index and collection", async () => {
  const element = await call("awwwards_get_element", { slug: "k-studio-search", response_format: "json" });
  assert.deepEqual(element.data.tags, ["navigation", "search"]);
  assert.deepEqual(element.data.site, { slug: "garcy-studio", title: "Garcy Studio" });
  const index = await call("awwwards_list_collections", { response_format: "json" });
  assert.deepEqual(index.data.collections[0], { id: "awwwards/free-fonts", title: "Free Fonts", url: `${origin}/awwwards/collections/free-fonts/`, description: "Best free fonts for designers.", category: "Typography", followers: 4116 });
  const collection = await call("awwwards_get_collection", { id: "awwwards/free-fonts", response_format: "json" });
  assert.equal(collection.data.total, 288);
  assert.equal(collection.data.items[0].slug, "galgo-condensed");
});

test("sync fetches missing details, then search works offline", async () => {
  const sync = await call("awwwards_sync_sites", { pages: 1, max_details: 5 });
  assert.match(sync.text, /2 sites listed, 1 already had details, 1 details fetched now/);
  const before = hits.length;
  const search = await call("awwwards_search_index", { text: "frosted glass", min_score: 7, color: "#f5f84c", sort: "score", response_format: "json" });
  assert.equal(hits.length, before);
  assert.equal(search.data.total, 2);
  const none = await call("awwwards_search_index", { tags: ["WebGL"] });
  assert.match(none.text, /No indexed site matches/);
});

test("inspect reads typography, motion, scroll craft and libraries from the live site", async () => {
  const { data, isError, text } = await call("awwwards_inspect_site", { site: "garcy-studio", response_format: "json" });
  assert.ok(!isError, text);
  assert.deepEqual(data.typography.font_faces.map((f: any) => [f.family, f.weights]), [["Neue Montreal", ["400", "500"]], ["Instrument Serif", []]]);
  assert.ok(!hits.some(hit => hit.includes("googleapis")) && data.sources.skipped.length === 0, "no test may reach a real host");
  const sizes = data.typography.font_sizes.map((s: any) => s.value);
  assert.ok(sizes.includes("8.2rem (--text-82)") && sizes.includes("8.2rem (--text-big)"), `var() resolved: ${sizes}`);
  assert.equal(data.typography.fluid_type.clamp, 1);
  const colors = data.color.top_colors.map((c: any) => c.value);
  assert.ok(!colors.includes("#0000") && !colors.some((c: string) => /rgba\(0,0,0,0\)|from/.test(c)), `transparent or relative colours kept: ${colors}`);
  assert.deepEqual(data.typography.variable_font_axes, []);
  assert.deepEqual(data.typography.opentype_features, [{ value: '"ss01" 1', count: 1 }]);
  assert.equal(data.media.css_background_images, 1);
  assert.ok(data.sources.inline_css_bytes > 0 && data.sources.css_files === 1);
  assert.equal(data.sources.js_files, 4, "app.js, the modulepreload chunk, a static and a dynamic import");
  assert.ok(!hits.some(hit => hit.endsWith("vendor.js")), "imports are followed one level only");
  const smoother = data.libraries.find((l: any) => l.name === "GSAP ScrollSmoother");
  assert.equal(smoother?.unconfirmed, true);
  assert.equal(data.libraries.find((l: any) => l.name === "Lenis").unconfirmed, undefined);
  assert.ok(data.notes.some((n: string) => /likely incomplete/.test(n)));
  assert.deepEqual(data.typography.font_services, ["Google Fonts"]);
  assert.equal(data.typography.families_used[0].value, "Neue Montreal");
  assert.equal(data.typography.fluid_type.clamp, 1);
  assert.equal(data.typography.uppercase_rules, 1);
  assert.equal(data.motion.easings[0].value, "cubic-bezier(0.16,1,0.3,1)");
  assert.deepEqual(data.motion.keyframes, ["fade-up"]);
  assert.equal(data.motion.easing_tokens["--ease-out-expo"], "cubic-bezier(0.16,1,0.3,1)");
  assert.equal(data.color.color_tokens["--color-paper"], "#f9fc50");
  assert.deepEqual(data.layout.breakpoints.map((b: any) => b.value).sort(), ["min-width:1280px", "min-width:768px"]);
  const names = data.libraries.map((l: any) => l.name);
  for (const name of ["GSAP", "GSAP ScrollTrigger", "Lenis", "Three.js", "Astro"]) assert.ok(names.includes(name), `${name} not detected in ${names}`);
  assert.ok(data.scroll.signals.some((s: string) => s.includes("Lenis")));
  assert.equal(data.scroll.sticky, 1);
  assert.equal(data.scroll.css_scroll_timelines, 1);
  assert.equal(data.scroll.parallax_attributes, 1);
  const indexed = await call("awwwards_search_index", { tags: ["Lenis"], response_format: "json" });
  assert.deepEqual(indexed.data.sites.map((s: any) => s.slug), ["garcy-studio"]);
});

test("an http live URL is inspected over https, never plain http", async () => {
  const before = hits.length;
  const result = await call("awwwards_inspect_site", { site: "http-only" });
  assert.equal(result.isError, true);
  assert.match(result.text, /http:\/\/http-only\.invalid\/ is listed with plain http, .* its https form https:\/\/http-only\.invalid\/ failed/);
  assert.deepEqual(hits.slice(before), ["/sites/http-only"]);
});

test("robots.txt, bad input and unknown slugs come back as readable tool errors", async () => {
  const blocked = await call("awwwards_inspect_site", { site: `${origin}/live/private/page` });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /robots\.txt .* disallows/);
  const missing = await call("awwwards_get_site", { slug: "does-not-exist" });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /Not found/);
  const invalid = await call("awwwards_list_sites", { filter: "a/b" });
  assert.equal(invalid.isError, true);
  const status = await call("awwwards_crawl_status");
  assert.ok(status.data.requests_last_hour > 5 && status.data.index.with_details === 3);
  assert.equal(status.data.robots_txt, "honoured");
  assert.match(status.data.user_agent, /honors robots\.txt/);
});

test("element listings are refused under robots.txt unless the operator opts in", async () => {
  const before = hits.length;
  const refused = await call("awwwards_list_elements", { category: "menu" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /robots\.txt .* disallows \/elements\/menu\/.*AWWWARDS_MCP_IGNORE_ROBOTS=1/);
  assert.ok(!hits.slice(before).some(hit => hit.startsWith("/elements/")), "a disallowed path must not be fetched");

  const page1 = await call("awwwards_list_elements", { category: "menu", response_format: "json" }, optIn);
  assert.ok(!page1.isError, page1.text);
  assert.deepEqual(page1.data.elements.map((e: any) => [e.slug, e.category, e.tags]), [
    ["k-studio-search", "Menu", ["navigation", "search"]],
    ["fullscreen-menu", "Menu", ["menu", "fullscreen"]]
  ]);
  assert.equal(page1.data.elements[0].live_url, `${origin}/live/?open=search`);
  assert.deepEqual(page1.data.next, { page: 2, offset: 0 });
  const page2 = await call("awwwards_list_elements", { category: "menu", page: 2 }, optIn);
  assert.match(page2.text, /Side menu[\s\S]*End of listing/);
  const status = await call("awwwards_crawl_status", {}, optIn);
  assert.equal(status.data.budget_role, "server");
  assert.ok(status.data.requests_last_hour < 10, "the crawl's 500 requests are on its own budget");
  const shared = JSON.parse(fs.readFileSync(path.join(optInDir, "state.json"), "utf8"));
  assert.equal(shared.budgets.crawl.length, 500, "the server rewrote only its own budget key");
  assert.ok(shared.budgets.server.length > 0 && shared.lastRequest["127.0.0.1:" + new URL(origin).port] > 0);
  // A 429 pause recorded by the other process stops this one too.
  fs.writeFileSync(path.join(optInDir, "state.json"), JSON.stringify({ ...shared, pausedUntil: Date.now() + 600_000 }));
  const paused = await call("awwwards_list_elements", { category: "menu", page: 3 }, optIn);
  assert.equal(paused.isError, true);
  assert.match(paused.text, /paused until/);
  assert.match(status.data.robots_txt, /ignored/);
  assert.match(status.data.user_agent, /robots\.txt ignored by operator choice/);
});

test("crawl CLI walks listings and details, stops at --max-requests, and resumes", async () => {
  const run = promisify(execFile);
  const crawl = (...flags: string[]) => run("node", ["scripts/crawl.mjs", "--filters", "sites_of_the_day", "--details", ...flags], { env: env(crawlDir) });
  // robots.txt + listing page 1 + listing page 2 = 3 requests, then it must stop before any detail.
  const first = await crawl("--max-requests", "3");
  assert.match(first.stdout, /robots\.txt honoured/);
  assert.match(first.stdout, /listing sites_of_the_day p2: 1 sites \(last page\)/);
  assert.match(first.stdout, /Reached --max-requests 3/);
  const state = JSON.parse(fs.readFileSync(path.join(crawlDir, "crawl-state.json"), "utf8"));
  assert.deepEqual(state.listings.sites_of_the_day, { next_page: 3, done: true, sites: 3 });
  const budgets = JSON.parse(fs.readFileSync(path.join(crawlDir, "state.json"), "utf8")).budgets;
  assert.deepEqual(Object.keys(budgets), ["crawl"], "the CLI spends its own budget, not the server's");
  const second = await crawl("--elements");
  assert.match(second.stdout, /details: 3 sites to fetch/);
  assert.match(second.stdout, /details garcy-studio: 7\.31 dev 7\.32 2 elements/);
  assert.match(second.stdout, /details third-site failed: Not found/);
  assert.match(second.stdout, /elements: skipped\. .*AWWWARDS_MCP_IGNORE_ROBOTS=1/);
  assert.match(second.stdout, /Crawl finished\. Index: 3 sites, 2 with details/);
});

test("data export writes sites, jsonl and manifest; import adds missing or newer records only", async () => {
  const run = promisify(execFile);
  const from = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-data-from-"));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-data-out-"));
  const into = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-data-into-"));
  try {
    const write = (dir: string, file: string, value: unknown) => {
      fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), typeof value === "string" ? value : JSON.stringify(value));
    };
    write(from, "sites/a.json", { slug: "a", seen_in: ["sites_of_the_day"], updated_at: "2026-12-05T01:00:00Z", card: { date: "2026-12-01" }, detail: { title: "A", score: 7.5, dev_score: 7.2, colors: [{ hex: "#FFF" }], tags: [{ name: "Portfolio", slug: "portfolio" }], elements: [{ title: "Menu", category: "Menu" }] } });
    write(from, "sites/b.json", { slug: "b", seen_in: ["developer"], updated_at: "2026-12-05T00:00:00Z", card: { date: "2026-11-01", title: "B" } });
    write(from, "sites/half.json", '{"slug":"ha'); // a file the crawl is still writing
    write(from, "elements/menu.json", [{ slug: "m1" }, { slug: "m2" }]);
    write(from, "inspect/r1.json", { url: "https://a.example/" });
    write(from, "http/x.gz", "raw cache");
    write(from, "state.json", { budgets: {} });
    const env = { ...process.env, AWWWARDS_MCP_DATA_DIR: from, AWWWARDS_MCP_EXPORT_DIR: out };
    const exported = await run("node", ["scripts/sync-data.mjs", "export"], { env });
    assert.match(exported.stdout, /Exported 2 sites, 1 element categories, 1 inspection reports .*skipped 1 file/);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
    assert.deepEqual([manifest.sites, manifest.sites_with_details, manifest.element_cards, manifest.published_on_awwwards], [2, 1, 2, { from: "2026-11-01", to: "2026-12-01" }]);
    const lines = fs.readFileSync(path.join(out, "sites.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(lines[0].elements, ["Menu [Menu]"]);
    assert.deepEqual([lines[0].dev_score, lines[0].tags, lines[1].title], [7.2, ["Portfolio"], "B"]);
    assert.ok(!fs.existsSync(path.join(out, "http")) && !fs.existsSync(path.join(out, "state.json")), "cache and state stay out");
    assert.match(fs.readFileSync(path.join(out, "INDEX.md"), "utf8"), /\| 2026 \| \[1\]\(by-award\/site-of-the-day\/2026\.md\)/);
    assert.match(fs.readFileSync(path.join(out, "by-award", "site-of-the-day", "2026.md"), "utf8"), /\| 2026-12-01 \| \[A\]\(https:\/\/www\.awwwards\.com\/sites\/a\)/);
    const all = fs.readFileSync(path.join(out, "by-award", "all.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(all.map(row => [row.slug, row.top_award]), [["a", "Site of the Day"], ["b", "Developer Award"]]);
    assert.match(fs.readFileSync(path.join(out, "sites", "a.json"), "utf8"), /^\{\n  "card"/, "pretty, sorted keys");

    write(into, "sites/a.json", { slug: "a", seen_in: [], updated_at: "2026-12-06T00:00:00Z", local: true }); // newer locally
    const imported = await run("node", ["scripts/sync-data.mjs", "import"], { env: { ...env, AWWWARDS_MCP_DATA_DIR: into } });
    assert.match(imported.stdout, /Imported 3 file\(s\).* 1 already up to date/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(into, "sites", "a.json"), "utf8")).local, true, "newer local data is kept");
    assert.equal(JSON.parse(fs.readFileSync(path.join(into, "sites", "b.json"), "utf8")).slug, "b");
  } finally {
    for (const dir of [from, out, into]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("award model merges listings, detail awards and the developer score", () => {
  const base = { slug: "x", updated_at: "" };
  const many = awardsOf({ ...base, seen_in: ["sites_of_the_day", "sites_of_the_year", "developer", "nominees"], detail: { awards: [{ award: "Site of the Day", date: "Dec 4, 2026" }], dev_score: 7.3 } as any });
  assert.deepEqual(many, {
    awards: [{ award: "Site of the Year" }, { award: "Site of the Day", date: "2026-12-04" }, { award: "Developer Award" }, { award: "Nominee" }],
    top_award: "Site of the Year",
    year: 2026
  });
  assert.deepEqual(awardsOf({ ...base, seen_in: ["nominees"], card: { date: "2019-03-02" } as any }), { awards: [{ award: "Nominee" }], top_award: "Nominee", year: 2019 });
  const dev = awardsOf({ ...base, seen_in: [], detail: { awards: [], dev_score: 7.1 } as any });
  assert.deepEqual([dev.top_award, dev.awards.length], ["Developer Award", 1]);
});

test("browse by award and search with award, year and sort=award", async () => {
  const counts = await call("awwwards_browse_awards", { response_format: "json" });
  assert.equal(counts.data.totals["Site of the Day"], 4, "three listed sites and http-only, whose page names its Site of the Day award");
  assert.equal(counts.data.totals["Developer Award"], 3, "the three detail pages built from the fixture carry a developer score");
  const list = await call("awwwards_browse_awards", { award: "developer", response_format: "json" });
  assert.deepEqual(list.data.sites.find((s: any) => s.slug === "garcy-studio").awards, ["Site of the Day", "Developer Award"]);
  assert.ok(!list.data.sites.some((s: any) => s.slug === "third-site"), "no details, no dev score, not in the developer listing");
  const search = await call("awwwards_search_index", { award: "sotd", year: 2026, sort: "award", response_format: "json" });
  assert.equal(search.data.sites[0].slug, "garcy-studio");
  const bad = await call("awwwards_search_index", { award: "best in show" });
  assert.equal(bad.isError, true);
});

test("inspect-only worker inspects stored sites, never awwwards.com, and parks failures", async () => {
  const run = promisify(execFile);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-inspect-"));
  try {
    fs.mkdirSync(path.join(dir, "sites"));
    const site = (slug: string, live: string, date: string) =>
      fs.writeFileSync(path.join(dir, "sites", `${slug}.json`), JSON.stringify({ slug, seen_in: ["sites_of_the_day"], updated_at: "", detail: { slug, title: slug, live_url: live, awards: [{ award: "Site of the Day", date }], colors: [], tags: [], elements: [], screenshots: [] } }));
    site("good", `${origin}/live/`, "Dec 4, 2026");
    site("gone", "http://gone.invalid/", "Jan 1, 2010");
    fs.writeFileSync(path.join(dir, "sites", "nodetail.json"), JSON.stringify({ slug: "nodetail", seen_in: [], updated_at: "" }));
    const before = hits.length;
    const first = await run("node", ["scripts/inspect-worker.mjs", "--once"], { env: env(dir) });
    assert.match(first.stdout, /2 site\(s\) to inspect/);
    assert.match(first.stdout, /ok good/);
    assert.match(first.stdout, /fail gone .*: http_only/);
    assert.ok(hits.slice(before).every(hit => hit.startsWith("/live/") || hit === "/robots.txt"), `only the live site was fetched: ${hits.slice(before)}`);
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, "sites", "good.json"), "utf8")).inspection.libraries.includes("GSAP"));
    const failure = JSON.parse(fs.readFileSync(path.join(dir, "inspect-failures.json"), "utf8")).gone;
    assert.equal(failure.reason, "http_only");
    const second = await run("node", ["scripts/inspect-worker.mjs", "--once"], { env: env(dir) });
    assert.doesNotMatch(second.stdout, /to inspect/, "a failed site waits 14 days");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("supervisor stops on a stop file, on two refusals in a row, and over the data limit", async () => {
  const run = promisify(execFile);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-supervise-"));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "awwwards-supervise-out-"));
  const supervise = (extra: Record<string, string> = {}) =>
    run("node", ["scripts/supervise.mjs"], {
      env: env(dir, { AWWWARDS_MCP_EXPORT_DIR: out, AWWWARDS_MCP_SUPERVISOR_PUSH: "0", AWWWARDS_MCP_SUPERVISOR_INSPECT: "0", AWWWARDS_MCP_SUPERVISOR_HANDOVER: "0", AWWWARDS_MCP_BLOCK_WAIT_MS: "100", AWWWARDS_MCP_RUN_REQUESTS: "2", ...extra })
    });
  const reason = () => JSON.parse(fs.readFileSync(path.join(dir, "supervisor-status.json"), "utf8")).stop_reason;
  try {
    fs.writeFileSync(path.join(dir, "STOP"), "");
    await supervise();
    assert.match(reason(), /stop file/);
    fs.rmSync(path.join(dir, "STOP"));

    blocked = true;
    const refused = await supervise();
    blocked = false;
    assert.match(refused.stdout, /Refused once; waiting/);
    assert.match(reason(), /refused twice in a row/);

    fs.rmSync(path.join(dir, "supervisor-status.json"));
    await supervise({ AWWWARDS_MCP_DATA_LIMIT_MB: "0" });
    assert.match(reason(), /over the 0 MB limit; not pushed/);
  } finally {
    blocked = false;
    for (const d of [dir, out]) fs.rmSync(d, { recursive: true, force: true });
  }
});
