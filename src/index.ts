#!/usr/bin/env node
/**
 * awwwards-mcp-server: polite, cached design research on awwwards.com and its awarded sites.
 * stdio only: it is meant to run on your own machine next to Claude Code.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { BASE, CHARACTER_LIMIT, DATA_DIR, IGNORE_ROBOTS, TTL, VERSION } from "./constants.js";
import { FetchError } from "./http.js";
import { AWARDS, awardRank, awardsOf, canonicalAward } from "./awards.js";
import type { InspectReport } from "./inspect.js";
import { dom, fetcher, inspectAndStore, loadElementCategories, loadElements, loadListing, loadSite, slugOf, store } from "./loaders.js";
import { parseCollection, parseCollectionsIndex, parseElement, parseFilters, type Card, type SiteDetail } from "./parse.js";
import type { SiteRecord } from "./store.js";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const format = z.enum(["markdown", "json"]).default("markdown").describe("'markdown' for readable text, 'json' for structured data");

type Reply = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown> };
function reply(mode: "markdown" | "json", data: Record<string, unknown>, markdown: () => string): Reply {
  if (mode === "json") return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
  return { content: [{ type: "text", text: markdown() }] };
}

/** Shrinks a page of items until its rendered text fits CHARACTER_LIMIT. */
function fit<T>(items: T[], render: (items: T[]) => string): T[] {
  let page = items;
  while (page.length > 1 && render(page).length > CHARACTER_LIMIT) page = page.slice(0, Math.ceil(page.length / 2));
  return page;
}

const age = (at: number) => {
  const hours = (Date.now() - at) / 3_600_000;
  return hours < 1 ? "fetched just now" : hours < 48 ? `cached ${Math.round(hours)}h ago` : `cached ${Math.round(hours / 24)}d ago`;
};

// ---- Markdown ----

const cardLine = (card: Card) =>
  `- **${card.title}** (\`${card.slug}\`)${card.category ? ` [${card.category}]` : ""}${card.date ? ` · ${card.date}` : ""}${card.live_url ? ` · ${card.live_url}` : ""}${card.tags.length ? `\n  ${card.tags.join(", ")}` : ""}`;

function siteMarkdown(detail: SiteDetail, record?: SiteRecord): string {
  const scores = detail.scores;
  const lines = [
    `# ${detail.title} (\`${detail.slug}\`)`,
    detail.awards.map(award => `${award.award}${award.date ? ` (${award.date})` : ""}`).join(" · ") || "No award listed",
    detail.score !== undefined
      ? `Score: ${detail.score}/10${scores ? ` (design ${scores.design}, usability ${scores.usability}, creativity ${scores.creativity}, content ${scores.content})` : ""}`
      : "Score: not published (Awwwards publishes jury scores for Sites of the Day)",
    `Live: ${detail.live_url ?? "unknown"} · Awwwards: ${detail.url}${detail.author ? ` · By: ${detail.author.name}` : ""}`
  ];
  if (detail.dev_score !== undefined || detail.dev_scores) {
    const dev = detail.dev_scores ?? {};
    const parts = Object.entries({ semantics: dev.semantics, animations: dev.animations, accessibility: dev.accessibility, WPO: dev.wpo, responsive: dev.responsive, markup: dev.markup })
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name} ${value}`);
    lines.splice(3, 0, `Developer score: ${detail.dev_score ?? "?"}/10${parts.length ? ` (${parts.join(", ")})` : ""}`);
  }
  if (detail.description) lines.push("", detail.description);
  if (detail.colors.length) lines.push("", `Palette: ${detail.colors.map(color => color.hex).join(", ")}`);
  if (detail.tags.length) lines.push(`Tags: ${detail.tags.map(tag => `${tag.name} (\`${tag.slug}\`)`).join(", ")}`);
  if (detail.elements.length) lines.push("", `## Elements (${detail.elements.length})`, ...detail.elements.map(cardLine));
  if (detail.screenshots.length) lines.push("", "## Screenshots", ...detail.screenshots.map(src => `- ${src}`));
  if (record?.inspection) {
    lines.push("", `## Last inspection (${record.inspection.at.slice(0, 10)})`, `Fonts: ${record.inspection.fonts.join(", ") || "none found"}`, `Libraries: ${record.inspection.libraries.join(", ") || "none found"}`);
  } else {
    lines.push("", `Next: awwwards_inspect_site with site='${detail.slug}' reads the live site's typography, motion and scroll craft.`);
  }
  return lines.join("\n");
}

const ranked = (items: { value: string; count: number }[], limit = 10) => items.slice(0, limit).map(item => `${item.value} ×${item.count}`).join(" · ") || "none";
const tokenList = (tokens: Record<string, string>, limit: number) =>
  Object.entries(tokens).slice(0, limit).map(([name, value]) => `${name}: ${value}`).join(" · ") || "none";

function inspectMarkdown(report: InspectReport): string {
  const { typography: type, color, layout, motion, scroll, media } = report;
  const lines = [
    `# Inspection of ${report.url}`,
    `${report.title ?? ""}${report.generator ? ` · generator: ${report.generator}` : ""}`,
    `Read ${report.sources.css_files} stylesheet file(s) (${Math.round(report.sources.css_bytes / 1024)} KB) plus ${Math.round(report.sources.inline_css_bytes / 1024)} KB of inline CSS, and ${report.sources.js_files} script(s) (${Math.round(report.sources.js_bytes / 1024)} KB). Static source analysis: hints, not proof.`,
    "",
    "## Typography",
    ...type.font_faces.map(face => `- **${face.family}**${face.weights.length ? ` weights ${face.weights.join(", ")}` : ""}${face.styles.length ? ` styles ${face.styles.join(", ")}` : ""}${face.display ? ` display ${face.display}` : ""}${face.files.length ? ` · ${face.files.slice(0, 3).join(", ")}` : ""}`),
    `Font services: ${type.font_services.join(", ") || "none (self-hosted or none found)"}`,
    `Families in use: ${ranked(type.families_used)}`,
    `Font sizes: ${ranked(type.font_sizes, 16)}`,
    `Fluid type: ${type.fluid_type.clamp} clamp()/min()/max() sizes, ${type.fluid_type.viewport_units} with viewport units`,
    `Line heights: ${ranked(type.line_heights, 6)}`,
    `Letter spacing: ${ranked(type.letter_spacing, 6)}`,
    `Weights: ${ranked(type.font_weights, 6)} · uppercase rules: ${type.uppercase_rules}`,
    ...(type.variable_font_axes.length ? [`Variable font axes: ${ranked(type.variable_font_axes, 5)}`] : []),
    ...(type.opentype_features.length ? [`OpenType features: ${ranked(type.opentype_features, 5)}`] : []),
    "",
    "## Colour",
    `Top colours: ${ranked(color.top_colors, 12)}`,
    `Colour tokens: ${tokenList(color.color_tokens, 20)}`,
    `Dark scheme rules: ${color.color_scheme_dark ? "yes" : "no"} · blend modes: ${ranked(color.blend_modes, 4)}`,
    "",
    "## Layout",
    `Breakpoints: ${ranked(layout.breakpoints, 8)}`,
    `Grid rules: ${layout.grid_rules} · flex rules: ${layout.flex_rules} · container queries: ${layout.container_queries}`,
    `Aspect ratios: ${ranked(layout.aspect_ratios, 6)}`,
    `Spacing and size tokens: ${tokenList(layout.spacing_tokens, 16)}`,
    "",
    "## Motion",
    `Durations: ${ranked(motion.durations, 8)}`,
    `Easings: ${ranked(motion.easings, 8)}`,
    `Easing tokens: ${tokenList(motion.easing_tokens, 10)}`,
    `${motion.transitions} transition rules · ${motion.animations} animation rules · ${motion.keyframes.length} keyframes${motion.keyframes.length ? ` (${motion.keyframes.slice(0, 15).join(", ")})` : ""}`,
    `Reduced-motion rules: ${motion.reduced_motion_rules} · view transitions: ${motion.view_transitions ? "yes" : "no"}`,
    `Effects: ${Object.entries(motion.effects).map(([name, n]) => `${name} ×${n}`).join(" · ") || "none"}`,
    "",
    "## Scroll craft",
    ...scroll.signals.map(signal => `- ${signal}`),
    "",
    "## Libraries and platform",
    ...(report.libraries.length ? report.libraries.map(library => `- ${library.name} (${library.category})${library.unconfirmed ? " — bundled, use unconfirmed" : ""} — ${library.evidence}`) : ["- none detected"]),
    "",
    "## Media",
    `${media.canvas} canvas · ${media.video} video (${media.autoplay_video} autoplay) · ${media.svg_inline} inline SVG · ${media.images} images · ${media.css_background_images} CSS background images${media.lottie_or_rive ? " · Lottie/Rive" : ""}`
  ];
  if (report.rendered) lines.push("", "## Rendered (headless Chromium, 1440x900)", "```json", JSON.stringify(report.rendered, null, 2), "```");
  if (report.notes.length) lines.push("", "## Notes", ...report.notes.map(note => `- ${note}`));
  return lines.join("\n");
}

// ---- Server ----

function createServer(): McpServer {
  const server = new McpServer({ name: "awwwards-mcp-server", version: VERSION });

  server.registerTool(
    "awwwards_list_filters",
    {
      title: "List Awwwards filters",
      description: `List the filters Awwwards offers for its site listings: awards (sites_of_the_day, sites_of_the_month, sites_of_the_year, nominees, honorable, developer), categories, tags, technologies, countries, fonts and colours.

Returns filter slugs to pass to awwwards_list_sites and awwwards_sync_sites, plus the design element categories (group 'Element', e.g. 'menu', 'hero_image') for awwwards_list_elements. Cached for 7 days. Call this first when you do not know the exact slug, e.g. "three-js" for Three.js or "portfolio" for portfolio sites.`,
      inputSchema: z.strictObject({
        group: z.string().max(30).optional().describe("Only this group, e.g. 'Technology', 'Tag', 'Category', 'Font', 'Color', 'Awards', 'Country', 'Element'"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ group, response_format }, ctx) => {
      const wantsElements = !group || group.toLowerCase() === "element";
      const result = await fetcher.get(`${BASE}/websites/`, { ttlMs: TTL.filters, signal: ctx.mcpReq.signal });
      const all = parseFilters(dom(result.body));
      if (wantsElements) for (const category of await loadElementCategories(ctx.mcpReq.signal)) all.push({ group: "Element", name: category.name, slug: category.slug });
      const filters = group ? all.filter(filter => filter.group.toLowerCase() === group.toLowerCase()) : all;
      if (filters.length === 0) {
        const groups = [...new Set(all.map(filter => filter.group))].join(", ");
        return { isError: true, content: [{ type: "text", text: all.length ? `No filter group '${group}'. Groups: ${groups}.` : "No filters could be parsed from /websites/. The page markup may have changed; see parseFilters in src/parse.ts." }] };
      }
      const groups: Record<string, string[]> = {};
      for (const filter of filters) (groups[filter.group] ??= []).push(filter.name === filter.slug ? filter.slug : `${filter.name} = ${filter.slug}`);
      return reply(response_format, { count: filters.length, filters }, () =>
        [`# Awwwards filters (${age(result.fetchedAt)})`, ...Object.entries(groups).map(([name, items]) => `\n## ${name} (${items.length})\n${items.join(" · ")}`)].join("\n")
      );
    }
  );

  server.registerTool(
    "awwwards_list_sites",
    {
      title: "List Awwwards sites",
      description: `List sites from one Awwwards listing, newest first: an award list, a category, a tag, a technology, a country, a font or a colour.

Each site comes with its slug, tags, live URL and date, and is added to the local index. Awwwards filters are one path segment, so only one filter applies per request; narrow further with require_tags (matched against each card's tags) or with awwwards_search_index afterwards. Listing pages are cached for 6 hours.

Examples:
  - "Latest Sites of the Day" -> filter="sites_of_the_day"
  - "Portfolio sites that use GSAP" -> filter="portfolio", require_tags=["GSAP"]
  - "Award winners with a yellow palette" -> filter="#FAD15F" (colour slugs come from awwwards_list_filters)
Use awwwards_get_site for one site's scores, palette and elements.`,
      inputSchema: z.strictObject({
        filter: z.string().min(1).max(60).regex(/^[^/?]+$/, "one path segment, no slashes").default("sites_of_the_day").describe("Filter slug from awwwards_list_filters, e.g. 'sites_of_the_day', 'portfolio', 'three-js', 'France', '#CDDE7E'"),
        page: z.number().int().min(1).max(200).default(1).describe("Awwwards page number (about 30 sites per page)"),
        offset: z.number().int().min(0).default(0).describe("Sites to skip within this page"),
        limit: z.number().int().min(1).max(40).default(20).describe("Maximum sites to return"),
        require_tags: z.array(z.string().min(1).max(40)).max(6).default([]).describe("Keep only sites whose card tags include all of these (case-insensitive), e.g. ['GSAP', 'Typography']"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ filter, page, offset, limit, require_tags, response_format }, ctx) => {
      const { sites, hasNext, result } = await loadListing(filter, page, ctx.mcpReq.signal);
      const wanted = require_tags.map(tag => tag.toLowerCase());
      const matching = sites.filter(site => wanted.every(tag => site.tags.some(candidate => candidate.toLowerCase() === tag)));
      const build = (items: Card[]) => {
        const end = offset + items.length;
        const next = end < matching.length ? { page, offset: end } : hasNext ? { page: page + 1, offset: 0 } : undefined;
        return { filter, page, offset, count: items.length, matching_on_page: matching.length, sites: items, has_more: !!next, ...(next ? { next } : {}) };
      };
      const text = (items: Card[]) => {
        const data = build(items);
        if (response_format === "json") return JSON.stringify(data, null, 2);
        return [
          `# Awwwards sites: ${filter}, page ${page} (${age(result.fetchedAt)}${result.stale ? ", stale copy" : ""})`,
          items.length ? items.map(cardLine).join("\n") : `No sites on this page match${wanted.length ? ` tags ${require_tags.join(", ")}` : ""}.`,
          data.next ? `\nMore: call again with page=${data.next.page}, offset=${data.next.offset}.` : "\nEnd of listing."
        ].join("\n");
      };
      const items = fit(matching.slice(offset, offset + limit), text);
      return reply(response_format, build(items), () => text(items));
    }
  );

  server.registerTool(
    "awwwards_get_site",
    {
      title: "Get Awwwards site",
      description: `Get one awarded site's Awwwards page: awards and dates, jury score with the design, usability, creativity and content breakdown, live URL, author, description, colour palette, tags and technologies, the design elements Awwwards highlighted (each with a category such as Menu, Hero Image or Scroll and a deep link into the live site), and screenshot URLs.

Cached for 30 days and stored in the local index. Awwwards does not list a site's fonts here: use awwwards_inspect_site for typography, motion and scroll craft read from the live site.`,
      inputSchema: z.strictObject({
        slug: z.string().min(1).max(200).describe("Site slug or its Awwwards URL, e.g. 'garcy-studio' or 'https://www.awwwards.com/sites/garcy-studio'"),
        refresh: z.boolean().default(false).describe("Refetch even when a cached copy is fresh"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ slug, refresh, response_format }, ctx) => {
      const { detail, record, result } = await loadSite(slugOf(slug, "/sites/"), ctx.mcpReq.signal, refresh);
      return reply(response_format, { ...detail, cache: age(result.fetchedAt), inspection: record.inspection }, () => `${siteMarkdown(detail, record)}\n\n_${age(result.fetchedAt)}_`);
    }
  );

  server.registerTool(
    "awwwards_get_element",
    {
      title: "Get Awwwards element",
      description: `Get one design element ("inspiration") that Awwwards singled out on an awarded site: its title, the technique tags it was built with, media URL, the site it belongs to and a deep link to it on the live site.

Element slugs come from awwwards_get_site (elements), awwwards_get_collection and awwwards_list_elements.`,
      inputSchema: z.strictObject({
        slug: z.string().min(1).max(300).describe("Element slug or its Awwwards URL, e.g. 'galgo-condensed' or 'https://www.awwwards.com/inspiration/galgo-condensed'"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ slug, response_format }, ctx) => {
      const id = slugOf(slug, "/inspiration/");
      const result = await fetcher.get(`${BASE}/inspiration/${encodeURIComponent(id)}`, { ttlMs: TTL.element, signal: ctx.mcpReq.signal });
      const element = parseElement(dom(result.body), id);
      const data = { ...element, related: element.related.slice(0, 12) };
      return reply(response_format, data, () =>
        [
          `# ${element.title} (\`${element.slug}\`)`,
          element.site ? `From: ${element.site.title} (\`${element.site.slug}\`)` : "",
          `Live: ${element.live_url ?? "unknown"} · Awwwards: ${element.url}`,
          `Built with: ${element.tags.join(", ") || "no tags"}`,
          ...element.media.map(src => `Media: ${src}`),
          data.related.length ? `\n## Related elements\n${data.related.map(cardLine).join("\n")}` : ""
        ].filter(Boolean).join("\n")
      );
    }
  );

  server.registerTool(
    "awwwards_list_elements",
    {
      title: "List Awwwards elements by category",
      description: `List design elements ("inspiration") from one Awwwards element category, newest first: menus, hero images, scroll effects, page transitions, footers, forms and more. Each element comes with its slug for awwwards_get_element, technique tags, a thumbnail and a deep link into the live site.

Needs the operator opt-in AWWWARDS_MCP_IGNORE_ROBOTS=1: awwwards.com's robots.txt disallows /elements/*, so with the default settings this tool answers with a robots.txt error. Category slugs come from awwwards_list_filters with group='Element'. Listing pages are cached for 6 hours.`,
      inputSchema: z.strictObject({
        category: z.string().min(1).max(60).regex(/^[\w-]+$/, "a category slug such as 'menu' or 'hero_image'").describe("Element category slug, e.g. 'menu', 'hero_image', 'scroll', 'transition', 'footer'"),
        page: z.number().int().min(1).max(500).default(1).describe("Awwwards page number"),
        offset: z.number().int().min(0).default(0).describe("Elements to skip within this page"),
        limit: z.number().int().min(1).max(40).default(20).describe("Maximum elements to return"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ category, page, offset, limit, response_format }, ctx) => {
      const { elements, hasNext, result } = await loadElements(category, page, ctx.mcpReq.signal);
      const build = (items: Card[]) => {
        const end = offset + items.length;
        const next = end < elements.length ? { page, offset: end } : hasNext ? { page: page + 1, offset: 0 } : undefined;
        return { category, page, offset, count: items.length, on_page: elements.length, elements: items, has_more: !!next, ...(next ? { next } : {}) };
      };
      const text = (items: Card[]) => {
        const data = build(items);
        if (response_format === "json") return JSON.stringify(data, null, 2);
        return [
          `# Awwwards elements: ${category}, page ${page} (${age(result.fetchedAt)}${result.stale ? ", stale copy" : ""})`,
          items.length ? items.map(cardLine).join("\n") : "No elements on this page.",
          data.next ? `\nMore: call again with page=${data.next.page}, offset=${data.next.offset}.` : "\nEnd of listing."
        ].join("\n");
      };
      const items = fit(elements.slice(offset, offset + limit), text);
      return reply(response_format, build(items), () => text(items));
    }
  );

  server.registerTool(
    "awwwards_list_collections",
    {
      title: "List Awwwards collections",
      description: `List the curated collections featured on awwwards.com/collections (for example free fonts, CSS animations, pastel colours), with their ids for awwwards_get_collection. Cached for 24 hours.`,
      inputSchema: z.strictObject({ response_format: format }),
      annotations: READ_ONLY
    },
    async ({ response_format }, ctx) => {
      const result = await fetcher.get(`${BASE}/collections/`, { ttlMs: TTL.collection, signal: ctx.mcpReq.signal });
      const collections = parseCollectionsIndex(dom(result.body));
      return reply(response_format, { count: collections.length, collections }, () =>
        [`# Awwwards collections (${collections.length}, ${age(result.fetchedAt)})`, ...collections.map(c => `- **${c.title}** (\`${c.id}\`)${c.category ? ` [${c.category}]` : ""}${c.followers ? ` · ${c.followers} followers` : ""}${c.description ? `\n  ${c.description}` : ""}`)].join("\n")
      );
    }
  );

  server.registerTool(
    "awwwards_get_collection",
    {
      title: "Get Awwwards collection",
      description: `Get the sites and elements in one Awwwards collection. Items carry a slug for awwwards_get_site (kind "site") or awwwards_get_element (kind "element"), tags and a live URL. Cached for 24 hours.`,
      inputSchema: z.strictObject({
        id: z.string().regex(/^[^/?#]+\/[^/?#]+$/, "owner/slug").describe("Collection id as 'owner/slug' from awwwards_list_collections, e.g. 'awwwards/free-fonts'"),
        page: z.number().int().min(1).max(50).default(1).describe("Page number. Paging by ?page=N is a guess for collections; page 1 is verified"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ id, page, response_format }, ctx) => {
      const [owner, slug] = id.split("/");
      const url = `${BASE}/${encodeURIComponent(owner)}/collections/${encodeURIComponent(slug)}/${page > 1 ? `?page=${page}` : ""}`;
      const result = await fetcher.get(url, { ttlMs: TTL.collection, signal: ctx.mcpReq.signal });
      const collection = parseCollection(dom(result.body), id);
      store.addCards(collection.items, `collection:${id}`);
      const text = (items: Card[]) =>
        response_format === "json"
          ? JSON.stringify({ ...collection, items }, null, 2)
          : [`# ${collection.title} (\`${id}\`), page ${page}`, collection.description ?? "", `${items.length} shown of ${collection.total ?? "?"} in the collection.`, items.map(cardLine).join("\n")].filter(Boolean).join("\n");
      const items = fit(collection.items, text);
      return reply(response_format, { ...collection, page, items }, () => text(items));
    }
  );

  server.registerTool(
    "awwwards_sync_sites",
    {
      title: "Sync Awwwards sites into the local index",
      description: `Grow the local index incrementally: walk a few pages of one listing and fetch the detail page of each site that is not cached yet, up to max_details. Spaced by the crawl delay, so 10 details take about 30 seconds.

Use this to build a study set before awwwards_search_index, e.g. the last 60 Sites of the Day or recent portfolio winners. It stops early when the hourly request budget runs out and reports what is left; run it again later to continue. This is deliberately not a full-site scrape.`,
      inputSchema: z.strictObject({
        filter: z.string().min(1).max(60).regex(/^[^/?]+$/, "one path segment, no slashes").default("sites_of_the_day").describe("Filter slug, as for awwwards_list_sites"),
        pages: z.number().int().min(1).max(3).default(1).describe("Listing pages to walk, starting at start_page"),
        start_page: z.number().int().min(1).max(200).default(1).describe("First listing page"),
        max_details: z.number().int().min(0).max(15).default(8).describe("Maximum site detail pages to fetch in this call")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async ({ filter, pages, start_page, max_details }, ctx) => {
      const seen: Card[] = [];
      let stopped: string | undefined;
      let more = true;
      for (let page = start_page; page < start_page + pages && more && !stopped; page++) {
        try {
          const listing = await loadListing(filter, page, ctx.mcpReq.signal);
          seen.push(...listing.sites);
          more = listing.hasNext;
        } catch (error) {
          if (seen.length === 0) throw error;
          stopped = error instanceof Error ? error.message : String(error);
        }
      }
      const missing = seen.filter(site => !store.get(site.slug)?.detail);
      const fetched: string[] = [];
      for (const site of missing.slice(0, max_details)) {
        if (stopped) break;
        try {
          await loadSite(site.slug, ctx.mcpReq.signal);
          fetched.push(site.slug);
        } catch (error) {
          if (ctx.mcpReq.signal.aborted) throw error;
          if (error instanceof FetchError && error.status === 429) stopped = error.message;
        }
      }
      const left = missing.length - fetched.length;
      const stats = store.stats();
      const text = [
        `Synced '${filter}' pages ${start_page}-${start_page + pages - 1}: ${seen.length} sites listed, ${seen.length - missing.length} already had details, ${fetched.length} details fetched now.`,
        fetched.length ? `New: ${fetched.join(", ")}` : "",
        left > 0 ? `${left} listed site(s) still lack details; call again to continue.` : "Every listed site now has details.",
        stopped ? `Stopped early: ${stopped}` : "",
        `Index: ${stats.sites} sites, ${stats.with_details} with details, ${stats.inspected} inspected. Budget left this hour: ${fetcher.budgetLeft()} requests.`,
        "Next: awwwards_search_index to query the index."
      ].filter(Boolean).join("\n");
      return { content: [{ type: "text", text }] };
    }
  );

  server.registerTool(
    "awwwards_search_index",
    {
      title: "Search the local Awwwards index",
      description: `Search the sites already fetched into the local index. Makes no network request, so it is free to call as often as needed. Covers titles, descriptions, authors, tags, technologies, highlighted element titles and categories, and the fonts and libraries found by awwwards_inspect_site.

This replaces Awwwards' own site search, which its robots.txt closes to crawlers. Results are only as complete as what awwwards_list_sites, awwwards_sync_sites and awwwards_get_site have fetched so far.

Examples:
  - "Highest-scoring sites with horizontal scroll" -> text="horizontal", sort="score"
  - "Inspected sites that use Lenis" -> tags=["Lenis"]
  - "Sites with a near-black and yellow palette" -> color="#F9FC50"`,
      inputSchema: z.strictObject({
        text: z.string().max(200).optional().describe("Words that must all appear, e.g. 'menu fullscreen' or 'serif editorial'"),
        tags: z.array(z.string().min(1).max(40)).max(8).default([]).describe("Tags, technologies, filter slugs or detected libraries that must all be present, e.g. ['WebGL', 'Portfolio']"),
        seen_in: z.string().max(80).optional().describe("Only sites seen under this listing filter, e.g. 'sites_of_the_day'"),
        min_score: z.number().min(0).max(10).optional().describe("Minimum jury score out of 10 (needs site details)"),
        color: z.string().regex(/^#?[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/).optional().describe("Hex colour; keeps sites whose palette has a close colour (needs site details)"),
        details_only: z.boolean().default(false).describe("Only sites whose detail page has been fetched"),
        award: z.string().max(40).optional().describe("Only sites holding this award: 'Site of the Year', 'Site of the Month', 'Site of the Day', 'Developer Award', 'Honorable Mention', 'Nominee' (or sotd, sotm, soty, developer)"),
        year: z.number().int().min(2009).max(2100).optional().describe("Only sites whose award (or publication) year is this"),
        sort: z.enum(["score", "date", "award"]).default("date").describe("'date' for newest first, 'score' for highest jury score first, 'award' for the highest award tier first (Site of the Year down to Nominee)"),
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum sites to return"),
        offset: z.number().int().min(0).default(0).describe("Matches to skip, for pagination"),
        response_format: format
      }),
      annotations: { ...READ_ONLY, openWorldHint: false }
    },
    async ({ limit, offset, response_format, ...query }) => {
      let matches: SiteRecord[];
      try {
        matches = store.search(query);
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
      }
      const line = (record: SiteRecord) => {
        const detail = record.detail;
        const title = detail?.title ?? record.card?.title ?? record.slug;
        const tags = detail?.tags.map(tag => tag.name) ?? record.card?.tags ?? [];
        const top = awardsOf(record).top_award;
        return `- **${title}** (\`${record.slug}\`)${top ? ` [${top}]` : ""}${detail?.score !== undefined ? ` · ${detail.score}/10` : ""}${record.card?.date ? ` · ${record.card.date}` : ""} · ${detail?.live_url ?? record.card?.live_url ?? ""}${detail ? "" : " · no details yet"}\n  ${tags.join(", ")}${record.inspection ? `\n  Inspected: fonts ${record.inspection.fonts.join(", ") || "?"}; ${record.inspection.libraries.join(", ")}` : ""}`;
      };
      const build = (records: SiteRecord[]) => {
        const nextOffset = offset + records.length;
        const hasMore = matches.length > nextOffset;
        return { total: matches.length, count: records.length, offset, sites: records, has_more: hasMore, ...(hasMore ? { next_offset: nextOffset } : {}) };
      };
      const text = (records: SiteRecord[]) => {
        const data = build(records);
        if (response_format === "json") return JSON.stringify(data, null, 2);
        if (matches.length === 0) return `No indexed site matches. The index holds ${store.stats().sites} site(s); widen the query or add sites with awwwards_sync_sites.`;
        return [`# Index search: ${records.length} of ${matches.length}`, records.map(line).join("\n"), data.has_more ? `\nMore results: call again with offset=${data.next_offset}.` : ""].join("\n");
      };
      const records = fit(matches.slice(offset, offset + limit), text);
      return reply(response_format, build(records), () => text(records));
    }
  );

  server.registerTool(
    "awwwards_browse_awards",
    {
      title: "Browse the index by award",
      description: `Browse the local index organized by award, offline. Without an award it returns how many indexed sites hold each award per year (Site of the Year, Site of the Month, Site of the Day, Developer Award, Honorable Mention, Nominee). With an award (and optionally a year) it lists those sites, newest first, with their scores and top award.

Makes no network request. Counts cover only what has been crawled into the index so far.`,
      inputSchema: z.strictObject({
        award: z.string().max(40).optional().describe("Award name or slug, e.g. 'Site of the Year', 'sotm', 'developer'"),
        year: z.number().int().min(2009).max(2100).optional().describe("Only this year"),
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum sites to return"),
        offset: z.number().int().min(0).default(0).describe("Sites to skip, for pagination"),
        response_format: format
      }),
      annotations: { ...READ_ONLY, openWorldHint: false }
    },
    async ({ award, year, limit, offset, response_format }) => {
      const all = store.all().map(record => ({ record, info: awardsOf(record) }));
      if (!award) {
        const counts: Record<string, Record<string, number>> = {};
        for (const { info } of all) for (const entry of info.awards) {
          const y = String(info.year ?? "unknown");
          if (year && y !== String(year)) continue;
          (counts[entry.award] ??= {})[y] = (counts[entry.award][y] ?? 0) + 1;
        }
        const totals = Object.fromEntries(AWARDS.map(name => [name, Object.values(counts[name] ?? {}).reduce((a, b) => a + b, 0)]));
        return reply(response_format, { sites: all.length, totals, counts }, () =>
          [`# Index by award (${all.length} sites indexed)`, ...AWARDS.filter(name => counts[name]).map(name => `- **${name}**: ${totals[name]} · ${Object.entries(counts[name]).sort(([a], [b]) => b.localeCompare(a)).map(([y, n]) => `${y}: ${n}`).join(", ")}`), "", "Next: call again with award (and year) to list the sites."].join("\n")
        );
      }
      const name = canonicalAward(award);
      if (!name) return { isError: true, content: [{ type: "text" as const, text: `Unknown award '${award}'. Use one of: ${AWARDS.join(", ")}.` }] };
      const matches = all
        .filter(({ info }) => info.awards.some(entry => entry.award === name) && (!year || info.year === year))
        .sort((a, b) => (b.info.awards.find(e => e.award === name)?.date ?? b.record.card?.date ?? "").localeCompare(a.info.awards.find(e => e.award === name)?.date ?? a.record.card?.date ?? "") || awardRank(a.info.top_award) - awardRank(b.info.top_award));
      const page = matches.slice(offset, offset + limit).map(({ record, info }) => ({
        slug: record.slug,
        title: record.detail?.title ?? record.card?.title ?? record.slug,
        date: info.awards.find(entry => entry.award === name)?.date ?? record.card?.date,
        awards: info.awards.map(entry => entry.award),
        top_award: info.top_award,
        score: record.detail?.score,
        dev_score: record.detail?.dev_score,
        live_url: record.detail?.live_url ?? record.card?.live_url
      }));
      const next = offset + page.length < matches.length ? offset + page.length : undefined;
      return reply(response_format, { award: name, year, total: matches.length, offset, sites: page, ...(next !== undefined ? { next_offset: next } : {}) }, () =>
        [
          `# ${name}${year ? ` ${year}` : ""}: ${matches.length} site(s) in the index`,
          ...page.map(site => `- ${site.date ?? "?"} **${site.title}** (\`${site.slug}\`)${site.score !== undefined ? ` · ${site.score}/10` : ""}${site.dev_score !== undefined ? ` · dev ${site.dev_score}` : ""} · ${site.awards.join(", ")} · ${site.live_url ?? ""}`),
          next !== undefined ? `\nMore: call again with offset=${next}.` : ""
        ].join("\n")
      );
    }
  );

  server.registerTool(
    "awwwards_inspect_site",
    {
      title: "Inspect an awarded live site",
      description: `Read an awarded site's own HTML, stylesheets and script bundles and report how it is built:
  - typography: @font-face families, weights and files, font services, sizes, fluid type, line height, tracking
  - colour: most used colours and colour custom properties
  - layout: breakpoints, grid/flex use, spacing tokens
  - motion: durations, easing curves, keyframes, effects such as clip-path and blend modes
  - scroll craft: smooth-scroll libraries (Lenis, Locomotive, ScrollSmoother), ScrollTrigger, CSS scroll timelines, sticky and snap
  - libraries and platform: GSAP, Three.js, Barba, Next.js, Webflow and others

It is static source analysis: strong hints, not proof of what renders. It honours the target site's robots.txt (unless the operator set AWWWARDS_MCP_IGNORE_ROBOTS=1), follows modulepreload links and one level of script imports, reads at most about two dozen assets one second apart, and caches the report for 7 days. Set render=true for computed styles from headless Chromium (needs Playwright installed). Pass an Awwwards slug to have the result saved on that site in the index.`,
      inputSchema: z.strictObject({
        site: z.string().min(1).max(300).describe("Awwwards site slug (e.g. 'garcy-studio') or the live https URL (e.g. 'https://www.garcy.studio/')"),
        render: z.boolean().default(false).describe("Also load the page in headless Chromium for computed styles (slower; needs Playwright)"),
        max_css_files: z.number().int().min(1).max(12).default(8).describe("Stylesheets to read"),
        max_js_files: z.number().int().min(0).max(16).default(10).describe("Script bundles to scan for library signatures; 0 skips scripts"),
        refresh: z.boolean().default(false).describe("Ignore a cached report"),
        response_format: format
      }),
      annotations: READ_ONLY
    },
    async ({ site, render, max_css_files, max_js_files, refresh, response_format }, ctx) => {
      const report = await inspectAndStore(site, { render, maxCssFiles: max_css_files, maxJsFiles: max_js_files, refresh, signal: ctx.mcpReq.signal });
      return reply(response_format, report as unknown as Record<string, unknown>, () => inspectMarkdown(report));
    }
  );

  server.registerTool(
    "awwwards_crawl_status",
    {
      title: "Crawl status",
      description: "Show the crawler's politeness settings, the request budget left this hour, and how many pages and sites are cached locally. Makes no network request.",
      inputSchema: z.strictObject({}),
      annotations: { ...READ_ONLY, openWorldHint: false }
    },
    async () => {
      const data = {
        ...fetcher.status(),
        index: store.stats(),
        rules: [
          IGNORE_ROBOTS
            ? "robots.txt is IGNORED (operator opt-in AWWWARDS_MCP_IGNORE_ROBOTS=1); the limits below still apply"
            : "robots.txt is checked before every request; disallowed on awwwards.com: /elements/*, /search-websites, /inspiration/search, /websites/?… query filters, /tag/, */likes|awards|votes",
          "One request at a time per host; cached pages are reused (listings 6h, sites and elements 30d, filters 7d, inspections 7d)",
          `Honest User-Agent; at least ${fetcher.status().min_interval_ms / 1000}s between requests to awwwards.com; HTTP 429/503 pauses awwwards.com requests (Retry-After honoured); bot challenges are never bypassed`
        ]
      };
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
    }
  );

  return server;
}

serveStdio(createServer);
console.error(`awwwards-mcp-server ${VERSION} running on stdio (data: ${DATA_DIR})`);
