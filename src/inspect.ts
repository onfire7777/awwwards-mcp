/**
 * Static inspection of an awarded live site: reads its HTML, stylesheets and (capped) script bundles
 * and reports typography, colour, layout, motion and scroll-craft signals.
 *
 * This is frequency analysis over source text, not a rendering engine. It tells you what a site
 * declares and ships, which is a strong hint about how it is built, not proof of what a visitor sees.
 * Library detection is by signature strings and can miss renamed or tree-shaken code.
 */
import { createRequire } from "node:module";
import { parseHTML } from "linkedom";
import { USER_AGENT } from "./constants.js";
import type { PoliteFetcher } from "./http.js";

export interface InspectOptions {
  maxCssFiles: number;
  maxJsFiles: number;
  render: boolean;
  signal?: AbortSignal;
}

type Ranked = { value: string; count: number }[];

export interface InspectReport {
  url: string;
  inspected_at: string;
  title?: string;
  generator?: string;
  sources: { css_files: number; css_bytes: number; inline_css_bytes: number; js_files: number; js_bytes: number; skipped: string[] };
  typography: {
    font_faces: { family: string; weights: string[]; styles: string[]; display?: string; files: string[] }[];
    font_services: string[];
    families_used: Ranked;
    font_sizes: Ranked;
    fluid_type: { clamp: number; viewport_units: number };
    line_heights: Ranked;
    letter_spacing: Ranked;
    font_weights: Ranked;
    uppercase_rules: number;
    variable_font_axes: Ranked;
    opentype_features: Ranked;
  };
  color: { top_colors: Ranked; color_tokens: Record<string, string>; color_scheme_dark: boolean; blend_modes: Ranked };
  layout: { breakpoints: Ranked; grid_rules: number; flex_rules: number; container_queries: number; aspect_ratios: Ranked; spacing_tokens: Record<string, string> };
  motion: {
    durations: Ranked;
    easings: Ranked;
    easing_tokens: Record<string, string>;
    keyframes: string[];
    transitions: number;
    animations: number;
    reduced_motion_rules: number;
    view_transitions: boolean;
    effects: Record<string, number>;
  };
  scroll: { signals: string[]; sticky: number; scroll_snap: number; css_scroll_timelines: number; smooth_scroll_css: boolean; parallax_attributes: number };
  /** unconfirmed: only a bare name was found in a bundle while a competing library also matched. */
  libraries: { name: string; category: string; evidence: string; unconfirmed?: boolean }[];
  media: { canvas: number; video: number; autoplay_video: number; svg_inline: number; lottie_or_rive: boolean; images: number; css_background_images: number };
  rendered?: Record<string, unknown>;
  notes: string[];
}

const MAX_CSS_BYTES = 2_000_000;
const MAX_JS_BYTES = 1_500_000;

const SIGNATURES: { name: string; category: string; re: RegExp }[] = [
  { name: "GSAP", category: "animation", re: /gsap(?:\.min)?\.js|gsap\.registerPlugin|GreenSock|_gsScope|gsap\.(?:to|from|timeline)\(/ },
  { name: "GSAP ScrollTrigger", category: "scroll", re: /ScrollTrigger/ },
  { name: "GSAP ScrollSmoother", category: "scroll", re: /ScrollSmoother/ },
  { name: "GSAP SplitText", category: "typography", re: /SplitText/ },
  { name: "GSAP Flip", category: "animation", re: /Flip\.(?:getState|from)\(/ },
  { name: "Lenis", category: "scroll", re: /lenis(?:\.min)?\.(?:js|mjs|css)|lenis-smooth|data-lenis-prevent|\blenis\b[^"']{0,40}(?:raf|scrollTo)\(|class="[^"]*\blenis\b/ },
  { name: "Locomotive Scroll", category: "scroll", re: /locomotive-scroll|data-scroll-container|has-scroll-smooth|data-scroll-section/ },
  { name: "Three.js", category: "webgl", re: /three(?:\.module)?(?:\.min)?\.js|THREE\.WebGLRenderer|__THREE__|WebGLRenderer\b/ },
  { name: "React Three Fiber", category: "webgl", re: /@react-three\/fiber|react-three-fiber|__r3f/ },
  { name: "OGL", category: "webgl", re: /\bogl(?:\.min)?\.(?:js|mjs)\b|from"ogl"/ },
  { name: "PixiJS", category: "webgl", re: /pixi(?:\.min)?\.js|PIXI\.Application|pixi\.js/i },
  { name: "Curtains.js", category: "webgl", re: /curtainsjs|new Curtains\(/ },
  { name: "Custom GLSL shaders", category: "webgl", re: /gl_FragColor|precision\s+(?:highp|mediump)\s+float|gl_Position/ },
  { name: "Spline", category: "webgl", re: /splinetool|spline-viewer|prod\.spline\.design/ },
  { name: "Barba.js", category: "page-transitions", re: /@barba\/|barba(?:\.umd|\.min)?\.js|data-barba/ },
  { name: "Swup", category: "page-transitions", re: /\bswup(?:\.min)?\.js|new Swup\(|id="swup"/ },
  { name: "Taxi.js", category: "page-transitions", re: /data-taxi(?:-view)?\b|@unseenco\/taxi/ },
  { name: "View Transitions API", category: "page-transitions", re: /startViewTransition|view-transition-name/ },
  { name: "Motion / Framer Motion", category: "animation", re: /framer-motion|motion-dom|motion\.dev|data-projection-id/ },
  { name: "Anime.js", category: "animation", re: /animejs|anime(?:\.min)?\.js|anime\.timeline\(/ },
  { name: "Lottie", category: "animation", re: /lottie(?:-web|-player)?(?:\.min)?\.js|bodymovin|lottie\.loadAnimation|dotlottie/ },
  { name: "Rive", category: "animation", re: /@rive-app|rive\.app|\.riv\b/ },
  { name: "Theatre.js", category: "animation", re: /@theatre\/|theatre\.js/ },
  { name: "Matter.js", category: "physics", re: /matter(?:\.min)?\.js|Matter\.Engine/ },
  { name: "Swiper", category: "carousel", re: /swiper(?:-bundle)?(?:\.min)?\.(?:js|css)|swiper-wrapper/ },
  { name: "Embla Carousel", category: "carousel", re: /embla-carousel|embla__/ },
  { name: "Splitting.js", category: "typography", re: /splitting(?:\.min)?\.js|data-splitting/ },
  { name: "SplitType", category: "typography", re: /split-type|new SplitType\(/ },
  { name: "Howler.js", category: "audio", re: /howler(?:\.min)?\.js|new Howl\(/ },
  { name: "Tailwind CSS", category: "css", re: /--tw-[a-z-]+\s*:/ },
  { name: "Next.js", category: "framework", re: /\/_next\/static|__NEXT_DATA__|self\.__next_f/ },
  { name: "Nuxt", category: "framework", re: /\/_nuxt\/|__NUXT__/ },
  { name: "Astro", category: "framework", re: /astro-island|\/_astro\// },
  { name: "SvelteKit", category: "framework", re: /__sveltekit|\/_app\/immutable\// },
  { name: "Gatsby", category: "framework", re: /___gatsby/ },
  { name: "Vue", category: "framework", re: /data-v-app|__VUE__|data-v-[0-9a-f]{8}/ },
  { name: "React", category: "framework", re: /data-reactroot|react-dom|__reactFiber|createRoot\(/ },
  { name: "Webflow", category: "platform", re: /data-wf-site|webflow\.js|assets\.website-files\.com|cdn\.prod\.website-files\.com/ },
  { name: "Framer", category: "platform", re: /framerusercontent\.com|data-framer-/ },
  { name: "WordPress", category: "platform", re: /\/wp-content\/|\/wp-includes\// },
  { name: "Shopify", category: "platform", re: /cdn\.shopify\.com|Shopify\.theme/ },
  { name: "Wix", category: "platform", re: /static\.wixstatic\.com|wix-code/ },
  { name: "Readymag", category: "platform", re: /readymag\.com|rmcdn/ },
  { name: "Sanity", category: "cms", re: /cdn\.sanity\.io/ },
  { name: "Prismic", category: "cms", re: /prismic\.io/ },
  { name: "Contentful", category: "cms", re: /ctfassets\.net/ },
  { name: "DatoCMS", category: "cms", re: /datocms-assets\.com/ },
  { name: "Storyblok", category: "cms", re: /storyblok\.com/ }
];

const EFFECTS: Record<string, RegExp> = {
  clip_path: /clip-path\s*:/g,
  mask: /(?:^|[;{\s])(?:-webkit-)?mask(?:-image)?\s*:/g,
  backdrop_filter: /backdrop-filter\s*:/g,
  filter: /(?:^|[;{\s])filter\s*:/g,
  transform_3d: /(?:rotate[XY]|translate3d|perspective)\s*\(|transform-style\s*:\s*preserve-3d/g,
  will_change: /will-change\s*:/g,
  custom_cursor: /cursor\s*:\s*none/g,
  text_stroke: /-webkit-text-stroke/g,
  gradient_text: /background-clip\s*:\s*text/g,
  css_has_selector: /:has\(/g,
  css_nesting_or_layers: /@layer\b/g
};

function rank(values: Iterable<string>, limit: number): Ranked {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const value = raw.trim().replace(/\s+/g, " ").replace(/\s*!important/, "");
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }));
}

/** Values of every declaration of `property` (a regex source, e.g. "font-size"). */
function values(css: string, property: string): string[] {
  const re = new RegExp(`(?:^|[;{\\s])(?:${property})\\s*:\\s*([^;{}]+)`, "gi");
  return [...css.matchAll(re)].map(match => match[1]);
}

const count = (source: string, re: RegExp) => source.match(re)?.length ?? 0;
const COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)/gi;
const KEYWORD = /^(normal|inherit|initial|unset|revert|revert-layer)$/i;
const GENERIC = /^(inherit|initial|unset|revert|var\(.*|sans-serif|serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace|-apple-system|blinkmacsystemfont|cursive|fantasy)$/i;

export function analyzeCss(css: string) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");

  const fontFaces = new Map<string, InspectReport["typography"]["font_faces"][number]>();
  for (const [, block] of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const prop = (name: string) => new RegExp(`${name}\\s*:\\s*([^;]+)`, "i").exec(block)?.[1].trim();
    const family = prop("font-family")?.replace(/["']/g, "");
    if (!family) continue;
    const face = fontFaces.get(family) ?? { family, weights: [], styles: [], display: prop("font-display"), files: [] };
    const weight = prop("font-weight");
    const style = prop("font-style");
    if (weight && !face.weights.includes(weight)) face.weights.push(weight);
    if (style && !face.styles.includes(style)) face.styles.push(style);
    for (const [, src] of (prop("src") ?? "").matchAll(/url\(\s*["']?([^"')]+)/g)) {
      const name = src.startsWith("data:") ? "(inlined)" : src.split(/[?#]/)[0].split("/").pop()!;
      if (face.files.length < 6 && !face.files.includes(name)) face.files.push(name);
    }
    fontFaces.set(family, face);
  }

  const families = values(css, "font-family").flatMap(value => value.split(",").map(name => name.trim().replace(/["']/g, "")).slice(0, 1));
  const tokens = [...css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)].map(([, name, value]) => [name, value.trim()] as const);
  const tokenMap = new Map<string, string>();
  for (const [name, value] of tokens) if (!tokenMap.has(name)) tokenMap.set(name, value);
  // Resolve var(--x, fallback) through the custom properties, two levels deep.
  const resolve = (value: string) => {
    let out = value;
    for (let depth = 0; depth < 2 && out.includes("var("); depth++) {
      out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (whole, name: string, fallback?: string) => tokenMap.get(name) ?? fallback?.trim() ?? whole);
    }
    return out;
  };
  // For ranked lists: "8.2rem (--text-82)" when the value is a single token, the resolved text otherwise.
  const resolved = (list: string[]) =>
    list.map(value => {
      const single = /^\s*var\(\s*(--[\w-]+)[^()]*\)\s*$/.exec(value);
      const out = resolve(value).trim();
      return single && out !== value.trim() && !out.includes("var(") ? `${out} (${single[1]})` : out;
    });
  const pick = (test: (name: string, value: string) => boolean, limit: number) => Object.fromEntries(tokens.filter(([name, value]) => test(name, value)).slice(0, limit));
  const isColor = (value: string) => new RegExp(`^(?:${COLOR.source})$`, "i").test(value);
  const motionValues = [...values(css, "transition(?:-duration|-timing-function)?"), ...values(css, "animation(?:-duration|-timing-function)?")].map(resolve);
  const fontSizes = resolved(values(css, "font-size"));
  const fontSizeValues = fontSizes.map(value => value.replace(/ \(--[\w-]+\)$/, ""));

  return {
    typography: {
      font_faces: [...fontFaces.values()].slice(0, 20),
      families_used: rank(families.filter(name => !GENERIC.test(name)), 10),
      font_sizes: rank(fontSizes, 24),
      fluid_type: { clamp: fontSizeValues.filter(v => /clamp\(|min\(|max\(/.test(v)).length, viewport_units: fontSizeValues.filter(v => /\d(?:vw|vh|vmin|vmax|cqw|svh|dvh)\b/.test(v)).length },
      line_heights: rank(resolved(values(css, "line-height")), 10),
      letter_spacing: rank(resolved(values(css, "letter-spacing")), 10),
      font_weights: rank(resolved(values(css, "font-weight")), 8),
      uppercase_rules: count(css, /text-transform\s*:\s*uppercase/gi),
      variable_font_axes: rank(values(css, "font-variation-settings").filter(v => !KEYWORD.test(v.trim())), 8),
      opentype_features: rank(values(css, "font-feature-settings").filter(v => !KEYWORD.test(v.trim())), 8)
    },
    color: {
      top_colors: rank((css.match(COLOR) ?? []).map(color => color.toLowerCase().replace(/\s+/g, " ")).filter(color => !/\(\s*from\b/.test(color) && !isTransparent(color)), 16),
      color_tokens: pick((_, value) => isColor(value), 40),
      color_scheme_dark: /prefers-color-scheme\s*:\s*dark/i.test(css),
      blend_modes: rank(values(css, "mix-blend-mode"), 6)
    },
    layout: {
      breakpoints: rank([...css.matchAll(/\((?:min|max)-width\s*:\s*([\d.]+(?:px|em|rem))\)/gi)].map(match => match[0].slice(1, -1).replace(/\s+/g, "")), 12),
      grid_rules: count(css, /display\s*:\s*(?:inline-)?grid/gi),
      flex_rules: count(css, /display\s*:\s*(?:inline-)?flex/gi),
      container_queries: count(css, /@container\b/gi),
      aspect_ratios: rank(values(css, "aspect-ratio"), 8),
      spacing_tokens: pick((name, value) => /space|spacing|gap|gutter|margin|padding|size|radius|grid|col/i.test(name) && /^[\d.]|^clamp\(|^calc\(|^min\(|^max\(/.test(value), 30)
    },
    motion: {
      durations: rank(motionValues.flatMap(value => value.match(/(?<![\w.])\d*\.?\d+m?s\b/g) ?? []).filter(v => !/^0m?s$/.test(v)), 10),
      easings: rank(motionValues.flatMap(value => value.match(/cubic-bezier\([^)]*\)|linear\([^)]*\)|steps\([^)]*\)|\bease(?:-in-out|-in|-out)?\b|\blinear\b/g) ?? []), 12),
      easing_tokens: pick((_, value) => /^(?:cubic-bezier|linear|steps)\(/.test(value), 20),
      keyframes: [...new Set([...css.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)/g)].map(match => match[1]))].slice(0, 40),
      transitions: count(css, /(?:^|[;{\s])transition(?:-property)?\s*:/gi),
      animations: count(css, /(?:^|[;{\s])animation(?:-name)?\s*:/gi),
      reduced_motion_rules: count(css, /prefers-reduced-motion/gi),
      view_transitions: /view-transition-name|@view-transition/i.test(css),
      effects: Object.fromEntries(Object.entries(EFFECTS).map(([name, re]) => [name, count(css, re)]).filter(([, n]) => (n as number) > 0)) as Record<string, number>
    },
    scroll: {
      sticky: count(css, /position\s*:\s*(?:-webkit-)?sticky/gi),
      scroll_snap: count(css, /scroll-snap-type\s*:/gi),
      css_scroll_timelines: count(css, /animation-timeline\s*:|scroll-timeline|view-timeline|animation-range/gi),
      smooth_scroll_css: /scroll-behavior\s*:\s*smooth/i.test(css),
      overscroll: count(css, /overscroll-behavior/gi)
    },
    css_background_images: count(css, /background(?:-image)?\s*:[^;{}]*url\(/gi)
  };
}

/** Fully transparent colours (#0000, #ffffff00, rgba(…, 0), hsl(… / 0)) say nothing about a palette. */
function isTransparent(color: string): boolean {
  if (/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(color)) return true;
  const alpha = /(?:,|\/)\s*(0?\.?0*%?)\s*\)$/.exec(color)?.[1];
  return alpha !== undefined && Number.parseFloat(alpha) === 0;
}

/** Smooth-scroll libraries often ship together in one bundle; these patterns show one is actually started. */
const IN_USE: Record<string, RegExp> = {
  Lenis: /new Lenis\(|<html[^>]*class="[^"]*\blenis\b/,
  "GSAP ScrollSmoother": /ScrollSmoother\.create\(/,
  "Locomotive Scroll": /new LocomotiveScroll\(|data-scroll-container/
};

export function detectLibraries(sources: { label: string; text: string }[]): InspectReport["libraries"] {
  const found: InspectReport["libraries"] = [];
  for (const signature of SIGNATURES) {
    for (const source of sources) {
      const match = signature.re.exec(source.text);
      if (!match) continue;
      found.push({ name: signature.name, category: signature.category, evidence: `"${match[0].slice(0, 40)}" in ${source.label}` });
      break;
    }
  }
  const smooth = found.filter(library => library.name in IN_USE);
  for (const library of smooth) {
    const use = sources.map(source => ({ source, match: IN_USE[library.name].exec(source.text) })).find(hit => hit.match);
    if (use) library.evidence = `"${use.match![0].slice(0, 40)}" in ${use.source.label}`;
    else if (smooth.length > 1) library.unconfirmed = true;
  }
  return found;
}

export async function inspectSite(rawUrl: string, fetcher: PoliteFetcher, options: InspectOptions): Promise<InspectReport> {
  const notes: string[] = [];
  const skipped: string[] = [];
  const page = await fetcher.get(rawUrl, { ttlMs: 0, signal: options.signal, maxBytes: MAX_CSS_BYTES });
  const { document } = parseHTML(page.body);
  const resolve = (href: string | null) => {
    try {
      return href ? new URL(href, page.url).href : undefined;
    } catch {
      return undefined;
    }
  };

  const stylesheetUrls = [...document.querySelectorAll('link[rel~="stylesheet"][href]')].map(link => resolve(link.getAttribute("href"))).filter((u): u is string => !!u);
  const scriptUrls = [...document.querySelectorAll("script[src]")].map(script => resolve(script.getAttribute("src"))).filter((u): u is string => !!u);
  const preloaded = [...document.querySelectorAll('link[rel="modulepreload"][href]')].map(link => resolve(link.getAttribute("href"))).filter((u): u is string => !!u);
  const inlineCss = [...document.querySelectorAll("style")].map(style => style.textContent ?? "").join("\n");
  const inlineJs = [...document.querySelectorAll("script:not([src])")].map(script => script.textContent ?? "").join("\n");

  let capped = 0;
  const fetchAll = async (urls: string[], limit: number, maxBytes: number, accept: string) => {
    const texts: { label: string; text: string; url: string }[] = [];
    for (const url of [...new Set(urls)]) {
      if (texts.length >= limit) {
        skipped.push(url);
        capped++;
        continue;
      }
      try {
        const { body } = await fetcher.get(url, { ttlMs: 0, signal: options.signal, maxBytes, accept });
        texts.push({ label: new URL(url).pathname.split("/").pop() || url, text: body, url });
      } catch (error) {
        if (options.signal?.aborted) throw error;
        skipped.push(`${url} (${error instanceof Error ? error.message.slice(0, 80) : "failed"})`);
      }
    }
    return texts;
  };

  const cssFiles = await fetchAll(stylesheetUrls, options.maxCssFiles, MAX_CSS_BYTES, "text/css,*/*;q=0.5");
  // Same-origin bundles first: they hold the site's own code; third-party tags are identified by URL alone.
  const origin = new URL(page.url).origin;
  const ownScripts = [...scriptUrls, ...preloaded].filter(url => url.startsWith(origin) || /cdn|assets|static/.test(new URL(url).hostname));
  const cssCapped = capped;
  const jsFiles = await fetchAll(ownScripts, options.maxJsFiles, MAX_JS_BYTES, "*/*");
  // One level of static and dynamic imports: lazy chunks often hold the animation and WebGL code.
  const read = new Set(jsFiles.map(file => file.url));
  const imports = [{ url: page.url, text: inlineJs }, ...jsFiles].flatMap(file =>
    [...file.text.matchAll(/(?:\bimport\s*\(\s*|\bfrom\s*|\bimport\s*)["'`]((?:\.{1,2}\/|\/|https:\/\/)[^"'`\s]+\.m?js)["'`]/g)].map(match => {
      try {
        return new URL(match[1], file.url).href;
      } catch {
        return undefined;
      }
    })
  ).filter((url): url is string => !!url && !read.has(url) && (url.startsWith(origin) || /cdn|assets|static/.test(new URL(url).hostname)));
  if (options.maxJsFiles > jsFiles.length) jsFiles.push(...(await fetchAll(imports, options.maxJsFiles - jsFiles.length, MAX_JS_BYTES, "*/*")));
  else capped += new Set(imports).size;
  const jsCapped = capped - cssCapped;
  const jsBytes = jsFiles.reduce((sum, file) => sum + file.text.length, 0);

  const fileCss = cssFiles.map(file => file.text).join("\n");
  const css = [inlineCss, fileCss].join("\n");
  const analysis = analyzeCss(css);
  const libraries = detectLibraries([
    { label: "script URLs", text: [...scriptUrls, ...preloaded, ...stylesheetUrls].join("\n") },
    { label: "page HTML", text: page.body },
    { label: "CSS", text: css },
    ...jsFiles
  ]);

  const generator = document.querySelector('meta[name="generator"]')?.getAttribute("content") ?? undefined;
  const platform = /^(Astro|Hugo|Gatsby|WordPress|Webflow|Wix|Framer|Next\.js|Nuxt|Eleventy|Jekyll|Shopify|Squarespace|Drupal|Craft CMS|Ghost|Readymag)/i.exec(generator ?? "")?.[1];
  if (platform && !libraries.some(library => library.name.toLowerCase() === platform.toLowerCase())) {
    libraries.push({ name: platform, category: "platform", evidence: `generator meta "${generator}"` });
  }

  const fontServices = [
    /fonts\.googleapis\.com|fonts\.gstatic\.com/.test(page.body + css) && "Google Fonts",
    /use\.typekit\.net|p\.typekit\.net/.test(page.body + css) && "Adobe Fonts (Typekit)",
    /fonts\.bunny\.net/.test(page.body + css) && "Bunny Fonts",
    /cloud\.typography\.com/.test(page.body + css) && "Hoefler&Co Cloud.typography",
    /fast\.fonts\.net/.test(page.body + css) && "Monotype Fonts"
  ].filter((name): name is string => !!name);
  const googleFamilies = [...(page.body + css).matchAll(/fonts\.googleapis\.com\/css2?\?[^"')\s]+/g)].flatMap(([href]) =>
    [...href.matchAll(/family=([^&:]+)/g)].map(match => decodeURIComponent(match[1]).replace(/\+/g, " "))
  );
  for (const family of new Set(googleFamilies)) {
    if (!analysis.typography.font_faces.some(face => face.family === family)) {
      analysis.typography.font_faces.push({ family, weights: [], styles: [], files: ["(Google Fonts)"] });
    }
  }

  const has = (name: string) => libraries.some(library => library.name === name && !library.unconfirmed);
  const parallax = count(page.body, /data-(?:scroll-)?speed=|data-parallax|data-lag=|data-rellax/gi);
  const signals: string[] = [];
  if (has("Lenis")) signals.push("Smooth scrolling with Lenis (native scroll position, eased)");
  if (has("Locomotive Scroll")) signals.push("Smooth scrolling with Locomotive Scroll");
  if (has("GSAP ScrollSmoother")) signals.push("Smooth scrolling with GSAP ScrollSmoother");
  for (const library of libraries.filter(library => library.unconfirmed)) signals.push(`${library.name} is bundled, but nothing shows it is started`);
  if (has("GSAP ScrollTrigger")) signals.push("Scroll-linked animation with GSAP ScrollTrigger (pinning, scrubbing or reveal triggers)");
  if (analysis.scroll.css_scroll_timelines) signals.push(`CSS scroll-driven animations (${analysis.scroll.css_scroll_timelines} animation-timeline / view-timeline uses)`);
  if (analysis.scroll.sticky) signals.push(`${analysis.scroll.sticky} position: sticky rules (pinned sections or headers)`);
  if (analysis.scroll.scroll_snap) signals.push(`${analysis.scroll.scroll_snap} scroll-snap containers`);
  if (parallax) signals.push(`${parallax} parallax or speed data attributes in the HTML`);
  if (analysis.scroll.smooth_scroll_css) signals.push("scroll-behavior: smooth in CSS");
  if (/IntersectionObserver/.test(inlineJs + jsFiles.map(file => file.text).join(""))) signals.push("IntersectionObserver in use (reveal-on-enter is likely)");
  if (signals.length === 0) signals.push("No scroll technique detected in the sources read; the page may scroll natively or load its code lazily.");

  if (jsFiles.length === 0 && scriptUrls.length > 0) notes.push("No script bundle could be read, so library detection rests on URLs and HTML only.");
  else if (options.maxJsFiles > 0 && (jsBytes < 100_000 || jsCapped > 0)) {
    notes.push(`Library detection is likely incomplete: ${Math.round(jsBytes / 1024)} KB of JavaScript read${jsCapped ? `, ${jsCapped} script(s) or import(s) left unread because of max_js_files` : ""}. The site may load its code lazily; raise max_js_files or try render=true.`);
  }
  if (libraries.some(library => library.unconfirmed)) notes.push("Libraries marked 'bundled, use unconfirmed' were found only by name in a bundle next to a competing library; treat them as possibly unused.");
  if (css.length < 2000) notes.push("Very little CSS was found. The site may inject styles from JavaScript (CSS-in-JS); try render=true for computed styles.");
  if (skipped.length) notes.push(`${skipped.length} asset(s) were skipped (file cap, robots.txt or fetch error).`);

  const report: InspectReport = {
    url: page.url,
    inspected_at: new Date().toISOString(),
    title: document.querySelector("title")?.textContent?.trim() || undefined,
    generator,
    sources: {
      css_files: cssFiles.length,
      css_bytes: fileCss.length,
      inline_css_bytes: inlineCss.length,
      js_files: jsFiles.length,
      js_bytes: jsBytes,
      skipped: skipped.slice(0, 10)
    },
    typography: { ...analysis.typography, font_services: fontServices },
    color: analysis.color,
    layout: analysis.layout,
    motion: analysis.motion,
    scroll: {
      signals,
      sticky: analysis.scroll.sticky,
      scroll_snap: analysis.scroll.scroll_snap,
      css_scroll_timelines: analysis.scroll.css_scroll_timelines,
      smooth_scroll_css: analysis.scroll.smooth_scroll_css,
      parallax_attributes: parallax
    },
    libraries,
    media: {
      canvas: document.querySelectorAll("canvas").length,
      video: document.querySelectorAll("video").length,
      autoplay_video: document.querySelectorAll("video[autoplay]").length,
      svg_inline: document.querySelectorAll("svg").length,
      lottie_or_rive: has("Lottie") || has("Rive"),
      images: document.querySelectorAll("img, picture").length,
      css_background_images: analysis.css_background_images + count(page.body, /style="[^"]*background(?:-image)?\s*:[^"]*url\(/gi)
    },
    notes
  };

  if (options.render) {
    try {
      report.rendered = await renderProbe(page.url);
    } catch (error) {
      notes.push(`render=true failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
  }
  return report;
}

/**
 * Optional: load the page in headless Chromium and read computed styles. Needs Playwright, which is
 * not a dependency of this package: `npm i playwright && npx playwright install chromium`.
 */
async function renderProbe(url: string): Promise<Record<string, unknown>> {
  type Page = { goto(u: string, o: object): Promise<unknown>; waitForTimeout(ms: number): Promise<void>; evaluate<T>(fn: () => T): Promise<T> };
  type Browser = { newPage(o: object): Promise<Page>; close(): Promise<void> };
  let chromium: { launch(o?: object): Promise<Browser> };
  try {
    chromium = (createRequire(import.meta.url)("playwright") as { chromium: typeof chromium }).chromium;
  } catch {
    throw new Error("Playwright is not installed. Run `npm i playwright && npx playwright install chromium` in the server folder, or call again with render=false.");
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, userAgent: USER_AGENT });
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForTimeout(2500);
    return await page.evaluate(() => {
      const style = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return undefined;
        const cs = getComputedStyle(el);
        return {
          font_family: cs.fontFamily,
          font_size: cs.fontSize,
          font_weight: cs.fontWeight,
          line_height: cs.lineHeight,
          letter_spacing: cs.letterSpacing,
          text_transform: cs.textTransform,
          color: cs.color
        };
      };
      const w = window as unknown as Record<string, unknown>;
      const root = document.documentElement;
      return {
        viewport: "1440x900",
        computed: { body: style("body"), h1: style("h1"), h2: style("h2"), p: style("p"), nav_link: style("nav a, header a"), button: style("button, .button, [class*=btn]") },
        background: getComputedStyle(document.body).backgroundColor,
        page_height_in_viewports: Math.round((root.scrollHeight / window.innerHeight) * 10) / 10,
        horizontal_overflow: root.scrollWidth > window.innerWidth + 4,
        fonts_loaded: [...new Set([...document.fonts].filter(font => font.status === "loaded").map(font => `${font.family.replace(/["']/g, "")} ${font.weight}`))].slice(0, 20),
        running_animations: document.getAnimations().length,
        canvases: document.querySelectorAll("canvas").length,
        html_classes: root.className.slice(0, 200),
        globals: ["gsap", "ScrollTrigger", "lenis", "Lenis", "LocomotiveScroll", "THREE", "barba", "Webflow", "__NEXT_DATA__", "__NUXT__"].filter(name => name in w)
      };
    });
  } finally {
    await browser.close();
  }
}
