/**
 * Synthetic pages that mirror the awwwards.com markup observed on 2026-12-04 (class names, data
 * attributes and nesting), cut down to what the parsers read. They are not copies of real pages.
 */
const attr = (value: unknown) => JSON.stringify(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

const siteCard = (slug: string, title: string, live: string, tags: string[], createdAt: number) => `
<li class="col-3 js-collectable" data-controller="collectable" data-collectable-model-value="${attr({ collectableIdentifier: slug, collectableImage: `submissions/2026/10/${slug}.png`, collectableTitle: title, id: 1, slug, title, createdAt, tags, type: "submission" })}">
  <div class="card-site"><figure class="figure-rollover">
    <a aria-label="${title}" class="figure-rollover__link" href="/sites/${slug}"><img class="lazy figure-rollover__file" alt="${title}"></a>
    <div class="figure-rollover__hover"><a class="figure-rollover__bt" href="${live}" target="_blank"></a></div>
  </figure></div>
</li>`;

const elementCard = (slug: string, title: string, category: [string, string], tags: string[], live: string) => `
<li><div class="card-slide"><div class="box-figure">
  <figure class="figure-rollover js-collectable is-large" data-controller="collectable" data-collectable-model-value="${attr({ collectableIdentifier: "uuid-" + slug, collectableImage: `element/2026/10/${slug}.png`, collectableTitle: title, tags, type: "element" })}">
    <a class="figure-rollover__link" href="/inspiration/${slug}"><img class="figure-rollover__file lazy" data-src="https://assets.awwwards.com/awards/element/2026/10/${slug}.png"></a>
    <div class="figure-rollover__hover"><small>ELEMENT</small><h3>${title}</h3><a class="figure-rollover__bt" href="${live}"></a></div>
  </figure></div>
  <div class="card-slide__info"><div class="card-slide__row"><a href="/inspiration/${slug}">${title || "Great element"}</a>
    <div class="card-slide__data"><small>from</small> <a class="link-underlined" href="/elements/${category[0]}/">${category[1]}</a></div></div></div>
</div></li>`;

const filters = `
<nav class="nav-filters"><div class="nav-filters__container"><div class="nav-filters__left"><ul class="nav-filters__list">
  <li><span class="nav-filters__item js-nav-filters-item">Awards</span><div class="nav-filters__dropdown"><ul class="nav-filters__sublist">
    <li class="js-filter-item"><a class="nav-filters__subitem" href="/websites/sites_of_the_day/"><span class="js-filter-item-name">Sites of the Day</span></a></li>
    <li class="js-filter-item"><a class="nav-filters__subitem" href="/websites/honorable/"><span class="js-filter-item-name">Honorable Mention</span></a></li></ul></div></li>
  <li><span class="nav-filters__item js-nav-filters-item">Technology</span><div class="nav-filters__dropdown"><ul class="nav-filters__sublist">
    <li class="js-filter-item"><a class="nav-filters__subitem" href="/websites/three-js/"><span class="js-filter-item-name">Three.js</span></a></li>
    <li class="js-filter-item"><a class="nav-filters__subitem" href="/websites/gsap/"><span class="js-filter-item-name">GSAP</span></a></li></ul></div></li>
  <li><span class="nav-filters__item js-nav-filters-item">Country</span><div class="nav-filters__dropdown"><ul><li><a class="nav-filters__subitem" href="/websites/United%20States/"><span>United States</span></a></li></ul></div></li>
  <li><span class="nav-filters__item js-nav-filters-item">Color</span><div class="nav-filters__dropdown"><ul><li><a href="/websites/%23CDDE7E/"></a></li><li><a href="/websites/%23404040/"></a></li></ul></div></li>
</ul></div></div></nav>`;

export const listingPage = (page: number) => `<!doctype html><html><head><title>Sites Of The Day - Awwwards</title></head><body>
${filters}
<ul class="grid-cards">
${page === 1
  ? siteCard("garcy-studio", "Garcy Studio", "LIVE_ORIGIN/", ["Design Agencies", "Animation", "3D", "Microinteractions"], 1796342400) +
    siteCard("casa-momo", "Casa Momo", "https://www.casamomo.example/", ["Hotel / Restaurant", "Typography", "Parallax", "Framer"], 1796169600)
  : siteCard("third-site", "Third Site", "https://third.example/", ["Portfolio", "GSAP"], 1796083200)}
</ul>
<div class="pagination">${page === 1 ? '<a href="/websites/sites_of_the_day/?page=2">2</a>' : '<a href="/websites/sites_of_the_day/">1</a>'}</div>
</body></html>`;

export const sitePage = `<!doctype html><html><head>
<title>Garcy Studio - Awwwards SOTD</title>
<meta property="og:title" content="Garcy Studio - Awwwards SOTD">
<meta property="og:description" content="An independent design studio brought to life...">
<meta property="og:image" content="https://assets.awwwards.com/awards/submissions/2026/10/garcy-studio.png">
</head><body><section>
<header class="header-floating" data-controller="collectable floating-header"><strong>Garcy Studio</strong>
  <a class="avatar-name__link" href="/garcystudio/"><img class="avatar-name__img"><strong class="link-underlined">garcy studio</strong><sup>PRO</sup></a>
  <a class="toolbar-bts__item" href="LIVE_ORIGIN/"></a></header>
<div class="head-toolbar" data-controller="collectable"><div><strong>SOTD</strong><div><strong>7.31</strong><sub class="hidden-sm">/10</sub></div></div></div>
<h2 class="text-default">Site of the Day - Dec 4, 2026</h2>
<h2 class="text-default">Elements</h2>
<ul class="gallery-site gallery-site--two-cols">
${elementCard("k-studio-search", "⌘K – Studio search meets the floppy disk", ["menu", "Menu"], ["navigation", "search", "3d"], "LIVE_ORIGIN/?open=search")}
${elementCard("client-stories", "Client stories behind frosted glass", ["scroll", "Scroll"], ["scroll", "blur"], "LIVE_ORIGIN/#/clients")}
</ul>
<h2 class="heading-section__title">Color Palette</h2><strong>2</strong>
<ul class="list-palette list-palette--h js-palette" data-controller="palette">
  <div class="list-palette__item js-palette-item" style="background: #F9FC50; "><strong>HEX</strong><a href="/websites/%23CDDE7E/"></a><span class="list-palette__aa">Aa</span></div>
  <div class="list-palette__item js-palette-item" style="background: #000000;  --color-card: white "><strong>HEX</strong><a href="/websites/%23404040/"></a></div>
</ul>
<h2 class="heading-section__title">Technologies &amp; Tools</h2>
<a class="button button--tag" href="/websites/design-agencies/">Design Agencies</a>
<a class="button button--tag" href="/websites/3d/">3D</a>
<a class="button button--tag" href="/websites/css3/">CSS</a>
<h2 class="text-default">Description</h2>
<h3 class="heading-6">An independent design studio brought to life through playful interactions, analog textures and an infinite portfolio.</h3>
<h2 class="text-default">Inside look</h2>
<ul>${elementCard("mobile-garcy-studio", "", ["mobile_thumbnail", "Mobile thumbnail"], [], "LIVE_ORIGIN/")}</ul>
<div><strong>7.31</strong><sup>/ 10</sup> <a class="link-underlined" href="/about-evaluation/">Evaluation System</a></div>
<div class="layout-overall" data-controller="chartbar">
  <div class="layout-overall__type">Design<strong>40%</strong></div><div class="layout-overall__type">Usability<strong>30%</strong></div>
  <div class="layout-overall__type">Creativity<strong>20%</strong></div><div class="layout-overall__type">Content<strong>10%</strong></div>
  <div class="layout-overall__chart"><div class="layout-overall__progressbar js-chart-bar" data-note="7.34"></div></div><div class="layout-overall__chart"><div class="layout-overall__progressbar js-chart-bar" data-note="6.86"></div></div>
  <div class="layout-overall__chart"><div class="layout-overall__progressbar js-chart-bar" data-note="7.84"></div></div><div class="layout-overall__chart"><div class="layout-overall__progressbar js-chart-bar" data-note="7.42"></div></div>
  <div class="layout-overall__score"><strong>7.34 / 10</strong></div>
</div>
<h2 class="heading-section__title">Votes</h2>
<div class="c-heading-score"><h2 class="heading-2">
  DEV AWARD                    <span class="c-heading-score__note">→ 7.32<sup>/ 10</sup></span></h2></div>
<div class="layout-overall layout-overall--dev" style="--score-cols: 6" data-controller="chartbar">
  ${["Semantics / SEO", "Animations / Transitions", "Accessibility", "WPO", "Responsive Design", "Markup / Meta-data"].map(label => `<div class="layout-overall__type">${label}</div>`).join("\n  ")}
  ${["7.40", "7.60", "6.80", "7.20", "7.25", "7.60"].map(note => `<div class="layout-overall__chart"><div class="layout-overall__progressbar js-chart-bar" data-note="${note}"></div></div>`).join("\n  ")}
</div>
<h2 class="heading-section__title">Votes</h2>
</section></body></html>`;

export const elementPage = `<!doctype html><html><head><title>⌘K – Studio search meets the floppy disk - Awwwards</title></head><body>
<div class="head-toolbar is-sm-center" data-controller="collectable floating-header" data-collectable-model-value="${attr({ collectableTitle: "⌘K" })}">
  <a class="toolbar-bts__item" href="LIVE_ORIGIN/?open=search"></a></div>
<small>from</small> <a class="link-underlined" href="/sites/garcy-studio" data-controller="preview">Garcy Studio</a>
<div class="gallery-element__content"><img class="gallery-element__media" src="https://assets.awwwards.com/awards/element/2026/10/k.png"></div>
<p class="subtitle-center">This element was built with...</p>
<strong class="button button--tag no-pointer">navigation</strong><strong class="button button--tag no-pointer">search</strong>
<ul>${elementCard("client-stories", "Client stories behind frosted glass", ["scroll", "Scroll"], [], "LIVE_ORIGIN/#/clients")}</ul>
</body></html>`;

/** The "Elements" filter dropdown, as on /collections/ and site pages (observed 2026-12-04). */
const elementDropdown = `<nav class="nav-filters"><ul class="nav-filters__list"><li><span class="nav-filters__item">Elements</span>
<div class="nav-filters__dropdown" data-controller="searchable-filter"><ul class="nav-filters__sublist js-filter-section">
  <li class="js-filter-item"><a class="nav-filters__subitem" href="/elements/404_page/"><span class="js-filter-item-name">404 pages</span></a></li>
  <li class="js-filter-item"><a class="nav-filters__subitem" href="/elements/hero_image/"><span class="js-filter-item-name">Hero Image</span></a></li>
  <li class="js-filter-item"><a class="nav-filters__subitem" href="/elements/menu/"><span class="js-filter-item-name">Menu</span></a></li>
</ul></div></li></ul></nav>`;

/**
 * An /elements/<category>/ listing: element cards in the figure-rollover markup and ?page=N links,
 * as on the live /elements/menu/ page read on 2026-12-04 (31 cards per page there).
 */
export const elementsPage = (page: number) => `<!doctype html><html><head><title>Menu - Awwwards</title></head><body>
${elementDropdown}
<ul class="grid-cards">
${page === 1
  ? elementCard("k-studio-search", "⌘K – Studio search meets the floppy disk", ["menu", "Menu"], ["navigation", "search"], "LIVE_ORIGIN/?open=search") +
    elementCard("fullscreen-menu", "Fullscreen menu", ["menu", "Menu"], ["menu", "fullscreen"], "https://menu.example/")
  : elementCard("side-menu", "Side menu", ["menu", "Menu"], ["sidebar"], "https://side.example/")}
</ul>
<div class="pagination">${page === 1 ? '<a href="/elements/menu/?page=2">2</a>' : '<a href="/elements/menu/">1</a>'}</div>
</body></html>`;

export const collectionsPage = `<!doctype html><html><head><title>Collections</title></head><body>${elementDropdown}<ul class="grid-cards js-ajax-entries">
<li><div class="card-slide"><figure class="figure-rollover" data-model="${attr({ id: "x", name: "Free Fonts", description: "Best free fonts for designers.", slug: "free-fonts", category: { name: "Typography", slug: "typography" }, followers_count: 4116, type: "collection" })}">
  <a aria-label="View Collection" class="figure-rollover__link" href="/awwwards/collections/free-fonts/"><img alt="Free Fonts"></a></figure>
  <div class="card-slide__info"><h3 class="card-slide__title"><a href="/awwwards/collections/free-fonts/"><span class="js-title-collection">Free Fonts</span></a></h3></div></div></li>
</ul></body></html>`;

export const collectionPage = `<!doctype html><html><head><title>Free Fonts - Awwwards</title></head><body>
<div class="block js-single-element" data-controller="collectable" data-collectable-model-value="${attr({ id: "x", name: "Free Fonts", description: "Best free fonts for designers." })}"><h1 class="js-collection-name">FREE FONTS</h1></div>
<div class="block" data-controller="infinite-scroll"><strong>288</strong><ul>
<li class="col-3 js-collectable" data-controller="collectable" data-collectable-model-value="${attr({ collectableIdentifier: "u1", collectableImage: "element/2024/06/galgo.jpg", collectableTitle: "Galgo Condensed by Giulia Boggio", tags: ["condensed", "font"], createdAt: 1718236800 })}">
  <figure class="figure-rollover"><a class="figure-rollover__link" href="/inspiration/galgo-condensed"><img></a><a class="figure-rollover__bt" href="https://fonts.example/galgo"></a></figure></li>
</ul></div></body></html>`;

/** A small "awarded live site" for the inspector. */
export const livePage = `<!doctype html><html class="lenis lenis-smooth"><head><title>Garcy Studio</title>
<meta name="generator" content="Astro v5.0.0">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap">
<link rel="stylesheet" href="/assets/main.css">
<link rel="modulepreload" href="/assets/chunk.js">
<style>:root{--ease-out-expo:cubic-bezier(0.16,1,0.3,1);--color-ink:#0a0a0a}</style>
</head><body><nav><a href="/work">Work</a></nav><h1 data-scroll-speed="0.5">Unmistakable</h1><p>Design studio</p>
<canvas></canvas><video autoplay muted loop></video>
<script type="module" src="/assets/app.js"></script></body></html>`;

export const liveCss = `
@font-face{font-family:"Neue Montreal";src:url(/fonts/NeueMontreal-Regular.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Neue Montreal";src:url(/fonts/NeueMontreal-Medium.woff2) format("woff2");font-weight:500;font-display:swap}
:root{--color-paper:#f9fc50;--space-gutter:clamp(20px,5vw,96px);--radius-card:12px;--text-82:8.2rem;--text-big:var(--text-82)}
.hero{font-size:var(--text-big);font-variation-settings:normal;font-feature-settings:"ss01" 1;background-image:url(/img/hero.jpg)}
.glass{color:#0000;background:rgba(0,0,0,0);border-color:rgb(from red r g b / 50%)}
.big{font-size:var(--text-82)}
body{font-family:"Neue Montreal",Helvetica,sans-serif;font-size:16px;line-height:1.4;color:var(--color-ink);background:#f9fc50}
h1{font-family:"Instrument Serif",serif;font-size:clamp(3rem,12vw,14rem);line-height:.9;letter-spacing:-.04em;text-transform:uppercase}
h2{font-size:4vw;letter-spacing:-.02em}
.nav{position:sticky;top:0;mix-blend-mode:difference;transition:transform .6s cubic-bezier(0.16,1,0.3,1)}
.card{display:grid;aspect-ratio:4/5;clip-path:inset(0 0 100% 0);transition:clip-path 1.2s var(--ease-out-expo),opacity .3s ease-out}
.row{display:flex;gap:var(--space-gutter)}
.reveal{animation:fade-up .8s cubic-bezier(0.16,1,0.3,1) both;animation-timeline:view()}
@keyframes fade-up{from{opacity:0;transform:translate3d(0,40px,0)}to{opacity:1}}
@media (min-width:768px){.row{gap:40px}}
@media (min-width:1280px){h2{font-size:3vw}}
@media (prefers-reduced-motion:reduce){.reveal{animation:none}}
html.lenis{height:auto}.cursor{cursor:none}
`;

export const liveJs = `import{gsap}from"./gsap.js";const lazy=()=>import("./lazy.js");gsap.registerPlugin(ScrollTrigger);const l=new Lenis({lerp:.1});
ScrollTrigger.create({trigger:".hero",pin:true,scrub:1});const r=new THREE.WebGLRenderer({antialias:true});
new IntersectionObserver(()=>{});`;

/** Reached only by following imports: modulepreload, a static import and a dynamic import. */
export const chunkJs = `export const ready=true;`;
export const gsapJs = `/* GreenSock */export const gsap={registerPlugin(){}};`;
export const lazyJs = `export{ScrollSmoother}from"./vendor.js";`;
