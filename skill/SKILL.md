---
name: awwwards-design-research
description: Use when improving or designing a website's frontend and you want evidence from award-winning sites. Extracts typography, colour, layout, motion and scroll-craft patterns with the awwwards MCP tools and turns them into concrete changes.
---

# Awwwards design research

Study what the best current sites actually do, name the patterns, and translate them into changes for the
project in front of you. The `awwwards_*` MCP tools supply the evidence; this skill is the method.

Prefer the `awwwards_*` MCP tools, and `awwwards_search_index` above all, when they are available. If they are not,
the awwwards-mcp repository's `data/sites.jsonl` (one site per line: scores, developer scores, palette, tags,
highlighted elements, inspection summary) and `data/inspect/*.json` can be read or grepped directly; say that you
are working from that snapshot and give its date from `data/manifest.json`. With neither available, say so and stop.

## Ground rules

- **Learn patterns, never copy.** Do not lift code, assets, copy or licensed fonts from an awarded site, and do
  not reproduce Awwwards' screenshots or page text in deliverables. Describe the technique, link the source.
- **Stay polite.** Call `awwwards_search_index` before fetching anything; it is free. Do not loop
  `awwwards_sync_sites` to hoard data. A study set of 15 to 30 sites and 5 to 8 inspections answers almost any brief.
  When the hourly budget runs out, work from the index instead of waiting in a loop.
- **A pattern needs more than one witness.** Report something as a pattern only when at least three studied sites
  show it. One site doing it is an example, and say so.
- **Inspection is a hint.** `awwwards_inspect_site` reads source text. Say "the CSS declares" or "ships GSAP
  ScrollTrigger", not "the site does". Use `render=true` when a claim rests on computed values.
- **Scores are Awwwards' jury opinion**, published for Sites of the Day only. Use them to rank, not as proof of quality.

## Workflow

### 1. Frame the brief

Before any tool call, write down in two or three lines: what is being built or improved, who it is for, and the
constraints (stack, existing design tokens, performance budget, whether new libraries are acceptable). In an
existing project, read its tokens and CSS first so the research is aimed at real gaps.

### 2. Build a study set

1. `awwwards_search_index` to see what is already indexed for this topic.
2. `awwwards_list_filters` if you need slugs. Useful groups: Category (`portfolio`, `design-agencies`),
   Tag (`typography`, `scrolling`, `transitions`, `microinteractions`, `minimal`), Technology (`gsap`, `three-js`,
   `webgl`), Font, Color, Awards.
3. `awwwards_sync_sites` on two or three filters that match the brief, plus `sites_of_the_day` for scored work.
   One page each is usually enough.

### 3. Shortlist

When the brief asks for "the best", go down the award tiers: start from Site of the Year and Site of the Month
(`awwwards_browse_awards` with `award` and `year`, or `awwwards_search_index` with `sort="award"`), then Sites of
the Day, then Developer Award for build quality. Say which award tier each site you cite holds.

`awwwards_search_index` with `sort="score"` and tags or text from the brief. Pick 5 to 8 sites that are close to
the project's type and ambition, not just the highest scores. Call `awwwards_get_site` on each and note:

- the highlighted **elements** and their categories (Menu, Hero Image, Scroll, Gallery, Footer, ...): this is
  Awwwards telling you where the craft is, with a deep link to the exact place on the live site
- the palette, tags and criteria scores (a high creativity score with low usability is a warning, not a model)

For a specific component ("how do winners do menus?"), follow element slugs with `awwwards_get_element` and
browse `awwwards_list_collections`. `awwwards_list_elements` lists a whole element category (`menu`, `hero_image`,
`scroll`, `transition`; slugs from `awwwards_list_filters` group `Element`), but only when the server was started
with the operator opt-in `AWWWARDS_MCP_IGNORE_ROBOTS=1`. Otherwise it returns a robots.txt error: fall back to
site pages and collections, and do not ask the user to turn the switch on unless they raise it.

`awwwards_get_site` also returns the Developer Award score and its six sub-scores (semantics, animations,
accessibility, WPO, responsive, markup) when the site has one: useful when the brief cares about build quality.

### 4. Inspect the live sites

`awwwards_inspect_site` for each shortlisted site (pass the Awwwards slug so the result is saved to the index).
Record per site:

| Area | What to pull from the report |
|---|---|
| Typography | families and pairing (display vs text), how many weights, self-hosted or service, size scale, fluid sizing (`clamp`, viewport units), line height for display vs body, tracking, uppercase use, variable axes, OpenType features |
| Colour | palette size, the dominant neutral pair, how sparingly the accent is used, colour tokens, dark scheme, blend modes |
| Layout | breakpoints, grid vs flex, gutter and spacing tokens, aspect ratios, container queries |
| Motion | the two or three durations that recur, the easing curves by value, keyframe names, clip-path / mask / blend effects, view transitions, reduced-motion handling |
| Scroll craft | smooth-scroll library, scroll-linked animation (ScrollTrigger, CSS scroll timelines), sticky and pinned sections, snap, parallax attributes, horizontal sections |
| Build | framework, platform, WebGL, page-transition library, CMS |

### 5. Synthesise

Group findings across sites and write each pattern as: **name**, **what it is** in one sentence, **seen on**
(site slugs with live URLs), **values** (the actual numbers: curve, duration, scale ratio, clamp range),
**when it fits and when it does not**. Separate three levels of confidence: pattern (3+ sites), example (1 to 2
sites), and your own inference.

If the project already keeps a pattern library with stable IDs (for example `TYPE-03`, `SCROLL-02`, with prefixes
such as COLOR, TYPE, LAYOUT, HERO, WORK, SCROLL, TRANS, CURSOR, GL, DETAIL), tag each finding with the matching ID
and add evidence to that entry. Propose a new ID only when nothing fits.

Look in particular for:

- type: the display/text pairing logic, the ratio between the largest heading and body, tight display tracking
  with normal body tracking, where uppercase and mono appear
- motion: a single house easing reused everywhere, long durations (0.8 s and up) on large moves and short ones on
  hovers, reveal by clip or mask rather than fade
- scroll: smooth scroll plus scrubbed sections versus native scroll with reveal-on-enter, how pinning is used to
  pace a story, what happens on mobile
- restraint: how few fonts, colours and effects the best-scoring sites use

### 6. Translate to the project

Turn patterns into a short, ordered list of changes against the project's own stack and tokens:

- express type, colour, spacing and easing decisions as tokens (CSS custom properties) before touching components
- prefer the platform (CSS `clamp`, `position: sticky`, scroll-driven animations, View Transitions) and add a
  library only when a pattern needs it; name its cost
- every motion change ships with a `prefers-reduced-motion` path; every font change states `font-display` and weight count
- keep what already works: say what you are deliberately not changing

Then implement, or hand the list over, depending on what was asked.

## Deliverable shape

1. **Brief** (2 to 3 lines) and the study set (slugs, scores, why each was chosen)
2. **Patterns** by area: typography, colour, layout, motion, scroll craft, interaction
3. **Recommendations** for this project, ordered by impact, each tied to the pattern and sites behind it
4. **Limits**: what was inferred from source text, what was not checked, what to look at by eye

Keep it short. A reader should be able to act on it without opening the tool output.
