/**
 * Parsers for awwwards.com pages. They use only standard DOM calls, so the same code runs on
 * linkedom in Node and in a real browser. awwwards.com is server-rendered (Symfony + Stimulus):
 * every card carries its data as JSON in `data-collectable-model-value`.
 *
 * Selectors were read off the live site on 2026-12-04. Anything marked GUESS was inferred from
 * one sample page and should be re-checked if a field comes back empty.
 */
import { ASSETS, BASE } from "./constants.js";

export interface Card {
  kind: "site" | "element" | "other";
  slug: string;
  title: string;
  url: string;
  tags: string[];
  thumbnail?: string;
  live_url?: string;
  /** Publication date on Awwwards (ISO date). */
  date?: string;
  /** Element category, e.g. "Menu", "Hero Image". */
  category?: string;
}

export interface Filter {
  group: string;
  name: string;
  /** Path segment to pass as `filter`, e.g. "three-js", "sites_of_the_day", "#CDDE7E". */
  slug: string;
}

export interface SiteDetail {
  slug: string;
  title: string;
  url: string;
  live_url?: string;
  awards: { award: string; date?: string }[];
  /** Jury score out of 10. Awwwards publishes scores for Sites of the Day only. */
  score?: number;
  scores?: { design?: number; usability?: number; creativity?: number; content?: number };
  /** Developer Award score out of 10, on sites that were also judged by the developer jury. */
  dev_score?: number;
  dev_scores?: { semantics?: number; animations?: number; accessibility?: number; wpo?: number; responsive?: number; markup?: number };
  author?: { name: string; profile_url: string };
  description?: string;
  /** Palette as shown on the page, plus the Awwwards colour filter each swatch links to. */
  colors: { hex: string; filter?: string }[];
  tags: { name: string; slug: string }[];
  elements: Card[];
  screenshots: string[];
}

export interface ElementDetail {
  slug: string;
  title: string;
  url: string;
  live_url?: string;
  media: string[];
  tags: string[];
  site?: { slug: string; title: string };
  related: Card[];
}

export interface CollectionRef {
  title: string;
  url: string;
  description?: string;
  category?: string;
  followers?: number;
  /** "<owner>/<slug>", the id awwwards_get_collection takes. */
  id: string;
}

export interface CollectionDetail {
  id: string;
  title: string;
  description?: string;
  total?: number;
  items: Card[];
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const abs = (href: string | null | undefined) => (href ? new URL(href, BASE).href : undefined);
const number = (value: string | null | undefined) => {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : undefined;
};
const lastSegment = (href: string) => decodeURIComponent(href.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "");
const meta = (doc: Document, key: string) =>
  doc.querySelector(`meta[property="${key}"], meta[name="${key}"]`)?.getAttribute("content")?.trim() || undefined;

function model(el: Element): Record<string, unknown> {
  try {
    return JSON.parse(el.getAttribute("data-collectable-model-value") ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

function toCard(el: Element): Card | undefined {
  const link = el.querySelector("a.figure-rollover__link")?.getAttribute("href");
  if (!link) return undefined;
  const data = model(el);
  const kind = link.startsWith("/sites/") ? "site" : link.startsWith("/inspiration/") ? "element" : "other";
  const image = typeof data.collectableImage === "string" ? ASSETS + data.collectableImage : undefined;
  const lazy = el.querySelector("img[data-src]")?.getAttribute("data-src");
  const category = text((el.closest(".card-slide, li") ?? el).querySelector('a[href^="/elements/"]'));
  const title =
    (typeof data.title === "string" && data.title) ||
    (typeof data.collectableTitle === "string" && data.collectableTitle) ||
    text(el.querySelector("h3")) ||
    el.querySelector("img[alt]")?.getAttribute("alt") ||
    lastSegment(link);
  return {
    kind,
    slug: lastSegment(link),
    title,
    url: abs(link)!,
    tags: Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === "string") : [],
    thumbnail: image ?? lazy ?? undefined,
    live_url: el.querySelector('a.figure-rollover__bt[href^="http"]')?.getAttribute("href") ?? undefined,
    date: typeof data.createdAt === "number" ? new Date(data.createdAt * 1000).toISOString().slice(0, 10) : undefined,
    category: category || undefined
  };
}

/** Every site/element card under `root`, in page order, without duplicates. */
export function parseCards(root: Document | Element): Card[] {
  const seen = new Set<string>();
  const cards: Card[] = [];
  for (const el of root.querySelectorAll("li[data-collectable-model-value], figure[data-collectable-model-value]")) {
    const card = toCard(el);
    if (!card || seen.has(card.kind + card.slug)) continue;
    seen.add(card.kind + card.slug);
    cards.push(card);
  }
  return cards;
}

/** Highest page number linked from the pagination, or undefined when the page has none. */
export function parseLastPage(doc: Document): number | undefined {
  let last: number | undefined;
  for (const a of doc.querySelectorAll('a[href*="page="]')) {
    const page = Number(/[?&]page=(\d+)/.exec(a.getAttribute("href") ?? "")?.[1]);
    if (page > (last ?? 0)) last = page;
  }
  return last;
}

/** Filter taxonomy from the dropdowns on /websites/ (awards, categories, tags, technologies, countries). */
export function parseFilters(doc: Document): Filter[] {
  const filters: Filter[] = [];
  const seen = new Set<string>();
  const add = (group: string, a: Element) => {
    const href = a.getAttribute("href") ?? "";
    const slug = lastSegment(href);
    if (!/^\/websites\/[^/]+\/?$/.test(href.replace(BASE, "")) || !slug || seen.has(slug)) return;
    seen.add(slug);
    filters.push({ group, name: text(a) || slug, slug });
  };
  // Each dropdown (Awards, Category, Tag, Technology, Country, Font, Color) follows a <span> holding its label.
  for (const dropdown of doc.querySelectorAll(".nav-filters__dropdown")) {
    const group = text(dropdown.previousElementSibling) || "Other";
    for (const a of dropdown.querySelectorAll('a[href*="/websites/"]')) add(group, a);
  }
  // Award listings live in the main navigation, not in the dropdowns.
  for (const a of doc.querySelectorAll('a.search-inspiration__item[href*="/websites/"]')) {
    if (/sites_of_the_|nominees|honorable|developer/.test(a.getAttribute("href") ?? "")) add("Awards", a);
  }
  if (filters.every(filter => filter.group !== "Awards")) {
    for (const a of doc.querySelectorAll('a[href*="/websites/sites_of_the_"], a[href*="/websites/nominees/"]')) add("Awards", a);
  }
  return filters;
}

export interface ElementCategory {
  /** Path segment for awwwards_list_elements, e.g. "menu", "hero_image". */
  slug: string;
  name: string;
}

/** Element categories from the filter dropdown on /collections/ and /elements/ pages (links to /elements/<slug>/). */
export function parseElementCategories(doc: Document): ElementCategory[] {
  const categories = new Map<string, ElementCategory>();
  for (const a of doc.querySelectorAll('a.nav-filters__subitem[href*="/elements/"]')) {
    const match = /\/elements\/([^/?#]+)\/?$/.exec(new URL(a.getAttribute("href") ?? "", BASE).pathname);
    if (match && !categories.has(match[1])) categories.set(match[1], { slug: match[1], name: text(a) || match[1] });
  }
  return [...categories.values()];
}

/** Elements matching `selector` that sit between the <h2> whose text matches and the next <h2>. */
function underHeading(doc: Document, heading: RegExp, selector: string): Element[] {
  const found: Element[] = [];
  let inside = false;
  for (const el of doc.querySelectorAll(`h2, ${selector}`)) {
    if (el.tagName === "H2") {
      if (inside) break;
      inside = heading.test(text(el));
      continue;
    }
    if (inside) found.push(el);
  }
  return found;
}

const AWARD = /^(Site of the (?:Day|Month|Year)|Developer Award|Honorable Mention|Mobile Excellence|Nominee)\b\s*(?:-\s*(.+))?$/i;

export function parseSite(doc: Document, slug: string): SiteDetail {
  const awards: SiteDetail["awards"] = [];
  for (const h2 of doc.querySelectorAll("h2")) {
    const match = AWARD.exec(text(h2));
    if (match && !awards.some(award => award.award === match[1])) awards.push({ award: match[1], date: match[2] || undefined });
  }
  const ogTitle = meta(doc, "og:title") ?? text(doc.querySelector("title"));
  const badge = / - Awwwards\s+(.+)$/.exec(ogTitle)?.[1]; // e.g. "SOTD", "Honorable Mention", "Nominee"
  if (awards.length === 0 && badge) awards.push({ award: badge });

  // Overall score: "<strong>7.31</strong><sub>/10</sub>" in the page toolbar.
  const sub = [...doc.querySelectorAll("sub")].find(el => /\/\s*10/.test(text(el)));
  const score = number(text(sub?.previousElementSibling));
  // Each score block lists its labels (.layout-overall__type, e.g. "Design40%") in the same order as its bars.
  const bars = (block: Element | null) => {
    if (!block) return undefined;
    const labels = [...block.querySelectorAll(".layout-overall__type")].map(el => text(el).toLowerCase());
    const notes = [...block.querySelectorAll(".js-chart-bar[data-note]")].map(bar => number(bar.getAttribute("data-note")));
    const by = (re: RegExp) => notes[labels.findIndex(label => re.test(label))];
    return { labels, notes, by };
  };
  const jury = bars(doc.querySelector(".layout-overall:not(.layout-overall--dev)"));
  const scores = jury && jury.notes.length >= 4
    ? jury.labels.length >= 4
      ? { design: jury.by(/^design/), usability: jury.by(/^usability/), creativity: jury.by(/^creativity/), content: jury.by(/^content/) }
      : { design: jury.notes[0], usability: jury.notes[1], creativity: jury.notes[2], content: jury.notes[3] } // Awwwards' fixed order, verified 2026-12-04
    : undefined;
  const devBlock = doc.querySelector(".layout-overall--dev");
  const dev = bars(devBlock);
  const devHeading = [...doc.querySelectorAll("h2")].find(h2 => /^DEV AWARD/i.test(text(h2)));
  const dev_score = number(/→\s*([\d.]+)/.exec(text(devHeading))?.[1]);
  const dev_scores = dev && dev.notes.length
    ? { semantics: dev.by(/semantic|seo/), animations: dev.by(/animation|transition/), accessibility: dev.by(/accessib/), wpo: dev.by(/^wpo|performance/), responsive: dev.by(/responsive/), markup: dev.by(/markup|meta/) }
    : undefined;

  const authorLink = doc.querySelector("a.avatar-name__link");
  const colors: SiteDetail["colors"] = [];
  for (const swatch of doc.querySelectorAll(".list-palette__item")) {
    const hex = /#[0-9a-f]{3,8}\b/i.exec(swatch.getAttribute("style") ?? "")?.[0].toUpperCase();
    const filter = swatch.querySelector('a[href*="/websites/"]')?.getAttribute("href");
    if (hex && !colors.some(color => color.hex === hex)) colors.push({ hex, filter: filter ? lastSegment(filter) : undefined });
  }

  const tags: SiteDetail["tags"] = [];
  for (const a of doc.querySelectorAll('a.button--tag[href*="/websites/"]')) {
    const tagSlug = lastSegment(a.getAttribute("href") ?? "");
    if (tagSlug && !tags.some(tag => tag.slug === tagSlug)) tags.push({ name: text(a), slug: tagSlug });
  }

  const figures = (heading: RegExp) => underHeading(doc, heading, "figure[data-collectable-model-value]").map(toCard).filter(card => !!card);
  const description = text(underHeading(doc, /^Description$/i, "h3, p")[0]) || meta(doc, "og:description");
  const screenshots = [meta(doc, "og:image"), ...figures(/^Inside look$/i).map(card => card.thumbnail)].filter((src): src is string => !!src);

  return {
    slug,
    title: ogTitle.replace(/ - Awwwards.*$/, "").trim() || slug,
    url: `${BASE}/sites/${slug}`,
    live_url: doc.querySelector('a.toolbar-bts__item[href^="http"]')?.getAttribute("href") ?? undefined,
    awards,
    score,
    scores,
    dev_score,
    dev_scores,
    author: authorLink ? { name: text(authorLink.querySelector("strong")) || lastSegment(authorLink.getAttribute("href") ?? ""), profile_url: abs(authorLink.getAttribute("href"))! } : undefined,
    description: description || undefined,
    colors,
    tags,
    elements: figures(/^Elements$/i),
    screenshots: [...new Set(screenshots)]
  };
}

export function parseElement(doc: Document, slug: string): ElementDetail {
  const siteLink = doc.querySelector('a.link-underlined[href^="/sites/"]');
  const media = [...doc.querySelectorAll(".gallery-element__media, .gallery-element__content video source, .gallery-element__content video")]
    .map(el => el.getAttribute("src") ?? el.getAttribute("data-src"))
    .filter((src): src is string => !!src);
  return {
    slug,
    title: (meta(doc, "og:title") ?? text(doc.querySelector("title"))).replace(/ - Awwwards.*$/, "").trim() || slug,
    url: `${BASE}/inspiration/${slug}`,
    live_url: doc.querySelector('a.toolbar-bts__item[href^="http"]')?.getAttribute("href") ?? undefined,
    media: [...new Set(media)],
    // "This element was built with..." chips
    tags: [...new Set([...doc.querySelectorAll("strong.button--tag")].map(text).filter(Boolean))],
    site: siteLink ? { slug: lastSegment(siteLink.getAttribute("href") ?? ""), title: text(siteLink) } : undefined,
    related: parseCards(doc).filter(card => card.slug !== slug)
  };
}

const COLLECTION_PATH = /^\/([^/]+)\/collections\/([^/]+)\/?$/;

/** Collection cards on /collections/. Each <figure data-model> carries the collection as JSON. */
export function parseCollectionsIndex(doc: Document): CollectionRef[] {
  const refs = new Map<string, CollectionRef>();
  for (const figure of doc.querySelectorAll("figure[data-model]")) {
    const path = new URL(figure.querySelector("a[href]")?.getAttribute("href") ?? "", BASE).pathname;
    const match = COLLECTION_PATH.exec(path);
    if (!match) continue;
    let data: { name?: string; description?: string; category?: { name?: string }; followers_count?: number } = {};
    try {
      data = JSON.parse(figure.getAttribute("data-model") ?? "{}") as typeof data;
    } catch {
      // keep the link even when the JSON is unreadable
    }
    const id = `${match[1]}/${match[2]}`;
    refs.set(id, {
      id,
      title: data.name || figure.querySelector("img[alt]")?.getAttribute("alt") || match[2],
      url: BASE + path,
      description: data.description || undefined,
      category: data.category?.name || undefined,
      followers: data.followers_count
    });
  }
  return [...refs.values()];
}

export function parseCollection(doc: Document, id: string): CollectionDetail {
  const header = doc.querySelector(".js-single-element[data-collectable-model-value]");
  const data = header ? model(header) : {};
  const count = doc.querySelector('[data-controller="infinite-scroll"] strong');
  return {
    id,
    title: (typeof data.name === "string" && data.name) || text(doc.querySelector(".js-collection-name")) || id,
    description: (typeof data.description === "string" && data.description) || text(doc.querySelector(".js-collection-description")) || undefined,
    total: number(text(count)),
    items: parseCards(doc)
  };
}
