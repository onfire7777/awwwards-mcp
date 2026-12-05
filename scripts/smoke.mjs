#!/usr/bin/env node
/**
 * Live self-check: starts the built server over stdio and calls every tool against the real
 * awwwards.com and one awarded site. About 12 requests, spaced by the crawl delay (~1 minute).
 * Run with: npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const env = { ...getDefaultEnvironment() };
for (const key of Object.keys(process.env)) if (key.startsWith("AWWWARDS_MCP_") || /^(https?|no)_proxy$/i.test(key)) env[key] = process.env[key];

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env }));

const call = async (name, args = {}) => {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: { ...args, ...(name === "awwwards_sync_sites" || name === "awwwards_crawl_status" ? {} : { response_format: "json" }) } });
  const text = result.content.map(part => part.text).join("\n");
  assert.ok(!result.isError, `${name} failed: ${text}`);
  console.log(`\n=== ${name} ${JSON.stringify(args)} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  return result.structuredContent ?? text;
};

const { tools } = await client.listTools();
assert.equal(tools.length, 12);

const filters = await call("awwwards_list_filters");
const groups = {};
for (const filter of filters.filters) groups[filter.group] = (groups[filter.group] ?? 0) + 1;
console.log(groups);
assert.ok(filters.count > 100, "expected the full filter taxonomy");

const listing = await call("awwwards_list_sites", { filter: "sites_of_the_day", limit: 5 });
console.log(listing.sites.map(site => `${site.date} ${site.slug} -> ${site.live_url} [${site.tags.slice(0, 4).join(", ")}]`).join("\n"));
assert.ok(listing.sites.length === 5 && listing.sites.every(site => site.slug && site.live_url), "listing cards need slug and live_url");

const site = await call("awwwards_get_site", { slug: listing.sites[0].slug });
console.log({ title: site.title, awards: site.awards, score: site.score, scores: site.scores, live_url: site.live_url, author: site.author?.name, colors: site.colors, tags: site.tags.map(tag => tag.slug), elements: site.elements.map(el => `[${el.category}] ${el.title}`), screenshots: site.screenshots.length, description: site.description?.slice(0, 100) });
assert.ok(site.live_url && site.tags.length > 0 && site.colors.length > 0, "site detail needs live_url, tags and colours");
assert.ok(site.score > 0 && site.scores?.design > 0, "a Site of the Day should have scores");

if (site.elements[0]) {
  const element = await call("awwwards_get_element", { slug: site.elements[0].slug });
  console.log({ title: element.title, tags: element.tags, site: element.site, live_url: element.live_url, media: element.media });
  assert.equal(element.site?.slug, site.slug);
}

const collections = await call("awwwards_list_collections");
console.log(collections.collections.slice(0, 5).map(c => `${c.id} "${c.title}" [${c.category}]`).join("\n"));
assert.ok(collections.count > 0);
const collection = await call("awwwards_get_collection", { id: collections.collections[0].id });
console.log({ title: collection.title, total: collection.total, items: collection.items.slice(0, 3).map(item => `${item.kind}:${item.slug}`) });
assert.ok(collection.items.length > 0);

console.log(await call("awwwards_sync_sites", { filter: "sites_of_the_day", pages: 1, max_details: 2 }));

const search = await call("awwwards_search_index", { sort: "score", details_only: true, limit: 5 });
console.log(search.sites.map(record => `${record.detail.score} ${record.slug}`).join("\n"));
assert.ok(search.total >= 3);

const report = await call("awwwards_inspect_site", { site: site.slug });
console.log({
  sources: report.sources,
  fonts: report.typography.font_faces.map(face => `${face.family} ${face.weights.join("/")}`),
  services: report.typography.font_services,
  sizes: report.typography.font_sizes.slice(0, 6),
  easings: report.motion.easings.slice(0, 4),
  durations: report.motion.durations.slice(0, 4),
  scroll: report.scroll.signals,
  libraries: report.libraries.map(library => library.name),
  notes: report.notes
});

// Robots and validation errors must reach the model as readable tool errors.
const invalid = await client.callTool({ name: "awwwards_list_sites", arguments: { filter: "a/b" } });
assert.equal(invalid.isError, true);

console.log(await call("awwwards_crawl_status"));
await client.close();
console.log("\nSmoke test passed");
