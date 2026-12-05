# awwwards-mcp-server

An MCP server that lets Claude study [awwwards.com](https://www.awwwards.com) and the sites it awards:
what won, how it scored, which design elements Awwwards singled out, and how the live site is built
(typography, colour, layout, motion, scroll craft, libraries). It ships with a companion skill,
`skill/SKILL.md`, that turns those tools into a repeatable design-research workflow.

It is a polite, incremental crawler. By default it honours robots.txt; an explicit operator opt-in
switch turns that check off (see [The robots.txt switch](#the-robotstxt-switch)). See [Limits](#limits-set-by-awwwards).

## Setup for Claude Code

Needs Node.js 20.3 or newer.

```bash
cd ~/code/awwwards-mcp
npm install
npm run build
claude mcp add --scope user awwwards -- node "$HOME/code/awwwards-mcp/dist/index.js"
```

Then start `claude` and run `/mcp`; `awwwards` should show as connected with 12 tools.

Install the skill so Claude knows how to use the tools for design work:

```bash
mkdir -p ~/.claude/skills/awwwards-design-research
cp skill/SKILL.md ~/.claude/skills/awwwards-design-research/SKILL.md
```

Check the server against the real site (about a minute, ~12 spaced requests):

```bash
npm run smoke
```

Optional, for `render=true` (computed styles from headless Chromium):

```bash
npm i playwright && npx playwright install chromium
```

## Tools

| Tool | What it does |
|---|---|
| `awwwards_list_filters` | Awards, categories, tags, technologies, countries, fonts and colours you can filter by, plus element categories (group `Element`) |
| `awwwards_list_sites` | One listing page (e.g. `sites_of_the_day`, `portfolio`, `three-js`, `#CDDE7E`), with optional tag post-filter |
| `awwwards_get_site` | A site's awards, jury scores, Developer Award score and its six sub-scores, palette, tags, highlighted elements, screenshots, live URL |
| `awwwards_get_element` | One highlighted element: technique tags, media, deep link into the live site |
| `awwwards_list_elements` | One page of an element category (`menu`, `hero_image`, `scroll`, ...). **Needs the robots.txt switch** |
| `awwwards_list_collections` / `awwwards_get_collection` | Curated collections (free fonts, CSS animations, ...) |
| `awwwards_sync_sites` | Walk a listing and fetch missing site details into the local index, a few at a time |
| `awwwards_search_index` | Offline search over everything fetched so far (text, tags, score, colour, detected libraries, award, year; sort by date, score or award tier) |
| `awwwards_browse_awards` | Offline: counts per award per year, or the sites holding one award in one year |
| `awwwards_inspect_site` | Read the live site's HTML, CSS and JS for typography, colour, layout, motion, scroll craft, libraries |
| `awwwards_crawl_status` | Budget left, cache size, politeness rules |

## How the crawler behaves

- **robots.txt first.** Every URL is checked against the host's robots.txt (awwwards.com and every awarded site), unless the operator sets the switch below.
- **Slow.** One request at a time per host, 3 seconds apart on awwwards.com, 1 second on other hosts.
- **Budgeted.** At most 120 uncached requests to awwwards.com per rolling hour for the MCP server. The crawl CLI
  has its own separate budget (1100 by default), so a running crawl never uses up the server's. Both share
  `~/.awwwards-mcp/state.json`: the 3 s gap per host and any 429/503 pause apply to both processes.
- **Cached.** Pages are stored gzipped under `~/.awwwards-mcp/http` and reused: listings 6 h, sites and
  elements 30 days, filters 7 days, inspections 7 days. Expired pages are revalidated with ETag / Last-Modified.
- **Incremental.** Parsed sites accumulate in `~/.awwwards-mcp/sites`; `awwwards_search_index` reads only that.
- **https only.** An awarded site that Awwwards lists with `http://` is inspected at the `https://` form of the
  same URL, with a note in the report; if that fails, the error names both URLs. Plain http is never fetched.
- **Backs off.** HTTP 429/503 pauses awwwards.com requests (Retry-After, else 10 minutes). Bot challenges are never bypassed.
- **Honest.** The User-Agent is `awwwards-mcp/<version> (personal design research; honors robots.txt)`, or
  `... robots.txt ignored by operator choice` when the switch is on. It never pretends to be a browser.

Environment variables: `AWWWARDS_MCP_IGNORE_ROBOTS` (see below), `AWWWARDS_MCP_DATA_DIR`, `AWWWARDS_MCP_MIN_INTERVAL_MS` (floor 1000),
`AWWWARDS_MCP_HOURLY_BUDGET`, `AWWWARDS_MCP_CONTACT` (optional contact string appended to the User-Agent).

## The robots.txt switch

`AWWWARDS_MCP_IGNORE_ROBOTS=1` is an explicit opt-in by whoever runs the server. **It is off by default**;
without it every URL is checked against robots.txt as described above. `awwwards_crawl_status` reports which
mode is active, and the User-Agent says so too.

What it unlocks: the `/elements/<category>/` listings (`awwwards_list_elements`, `npm run crawl -- --elements`),
and pages on awarded sites that their own robots.txt disallows. Turning it on is your decision and your
responsibility: it goes against the site's published crawl rules, and the terms below still apply.

What never changes, switch on or off:

- the honest User-Agent: no browser spoofing, no cookie or header tricks, no proxies or IP rotation
- one request at a time per host, 3 s apart on awwwards.com (floor 1 s), 1 s on other hosts
- the pause on HTTP 429/503, honouring Retry-After
- the refusal to go on after a bot challenge or CAPTCHA; a 403/429/challenge from awwwards.com stops the crawl CLI

## Bulk crawl CLI

`scripts/crawl.mjs` fills the local index in one long, resumable run. It imports the built server code from
`dist/`, so run `npm run build` first. State is kept in `~/.awwwards-mcp/crawl-state.json`; run the same
command again to continue where it stopped.

```bash
# Award listings (Sites of the Day/Month/Year, developer, honorable, nominees) into the index
npm run crawl

# ...plus every site's detail page, at most 500 new requests this run
npm run crawl -- --details --max-requests 500

# Only some listings
npm run crawl -- --filters sites_of_the_day,portfolio --details

# Every filter, details, then a static inspection of each live site
npm run crawl -- --all-filters --details --inspect

# Element listings need the opt-in switch
AWWWARDS_MCP_IGNORE_ROBOTS=1 npm run crawl -- --details --elements --max-requests 3000
```

Phases run in order: listings, `--details`, `--elements`, `--inspect`. Flags: `--filters a,b,c`,
`--all-filters`, `--max-requests N` (stop cleanly after N requests that went to the network), `--no-resume`.
Exit codes: 0 finished or cap reached, 2 awwwards.com refused (403/429/challenge; state saved), 130 Ctrl-C (state saved).
At one request per 3 s, 3000 requests take about 2.5 to 3 hours. Element cards are saved to
`~/.awwwards-mcp/elements/<category>.json`.

Running it in the background and checking on it:

```bash
nohup npm run crawl -- --details > ~/.awwwards-mcp/crawl.log 2>&1 &
tail -f ~/.awwwards-mcp/crawl.log
kill <pid>        # stops cleanly and saves state; rerun the same command to resume
```

Note: the nominees and honorable listings are long. With a `--max-requests` cap, listings can use the whole cap
before details start; pass `--filters` to keep a run focused.

## Running it unattended: supervisor, inspect worker, status

```bash
caffeinate -i node scripts/supervise.mjs >> ~/.awwwards-mcp/supervisor.log 2>&1 &   # start once
npm run crawl:status                                                                 # what is running, counts, last push
touch ~/.awwwards-mcp/STOP                                                           # pause: everything ends cleanly
rm ~/.awwwards-mcp/STOP && caffeinate -i node scripts/supervise.mjs >> ~/.awwwards-mcp/supervisor.log 2>&1 &   # resume
```

The **supervisor** (`scripts/supervise.mjs`) runs crawl runs back to back, one awwwards.com crawl at a time and
3000 requests each, and runs `npm run data:push` after every run. Work order: details for the four winner
listings, then every element category, then the `honorable` and `nominees` listings with their details. It
refreshes page 1 of the winner listings once a day, and resumes its phase after a restart. It keeps one
**inspect worker** alive. If a crawl it did not start is running, it waits for that one first.
It stops everything and writes the reason to `~/.awwwards-mcp/supervisor-status.json` when awwwards.com refuses
twice in a row (after waiting out the pause once), when `~/.awwwards-mcp/STOP` exists, when `data/` would pass
500 MB, or when no work is left. One summary line per run goes to `~/.awwwards-mcp/supervisor.log`.

The **inspect worker** (`scripts/inspect-worker.mjs`, `--once` to drain and exit) inspects the live site of every
site that has details and no inspection, newest award first, up to 3 at a time and never two on the same host.
It never requests awwwards.com and has its own request budget. A failure (dead domain, timeout, robots, bot
check or 403, http only) is recorded with a reason in `~/.awwwards-mcp/inspect-failures.json`, and the site is not retried for 14 days.

The politeness rules above apply to every process unchanged.

## Data

`data/` holds the crawled, parsed knowledge so a clone has it without crawling:

- `data/sites/*.json`: one file per site as the server stores it (listing card, parsed detail page with scores,
  developer scores, palette, tags and highlighted elements, the filters it was seen under, inspection summary)
- `data/elements/<category>.json`: element cards per element category
- `data/inspect/*.json`: full `awwwards_inspect_site` reports
- `data/sites.jsonl`: one compact line per site, for reading or grepping without the server
- `data/INDEX.md`: counts per award per year, linking to `data/by-award/<award>/<year>.md` and `.jsonl`
  (date, site, Awwwards and live links, jury and developer scores, palette, tags, fonts, libraries), and
  `data/by-award/all.jsonl` (every site, best award first)
- `data/manifest.json` and `data/README.md`: counts and crawl date range

```bash
npm run data:export   # data dir (~/.awwwards-mcp) -> data/, safe while a crawl is writing
npm run data:import   # data/ -> data dir: adds missing or newer records, never deletes
npm run data:push     # export, commit data/ and push, only when something changed
```

The raw page cache (`http/`, about 150 MB, re-fetchable), `state.json`, `crawl-state.json` and logs are not exported.
This data is derived from awwwards.com and the sites it awards, collected for design research. Awwwards and each site's creators own their content, including scores, descriptions and linked images. This project is not affiliated with or endorsed by Awwwards. Rights holders who want something removed can open an issue.

### Awards

Every site gets one award model: `awards` (canonical names Site of the Year, Site of the Month, Site of the Day,
Developer Award, Honorable Mention, Nominee, each with a date when known), `top_award` in that order, and `year`.
It merges the listings a site was seen in, the awards named on its detail page, and its developer score
(a published dev score means the developer jury awarded it). The year comes from the dated award, which on
the detail page is the Site of the Day date, else the Awwwards publication date.

## Limits set by Awwwards

Checked on 2026-12-04; re-read both before relying on them.

**robots.txt** (`https://www.awwwards.com/robots.txt`) disallows, for all crawlers:

- `/elements/*`: the element category listings (Menu, Hero Image, Scroll, ...). Elements are still
  reachable through each site's page, `/inspiration/<slug>` pages and collections.
- `/search-websites`, `/inspiration/search`, `/directory/search/?`: site search. `awwwards_search_index` searches the local index instead.
- `/websites/?…`: query-string filters on the root listing. Path filters such as `/websites/three-js/?page=2` are allowed, one filter per request.
- `/tag/`, `/gallery/`, `/submission/`, `/preview/`, and `*/likes`, `*/awards`, `*/votes`, `*/favorites`, `*/follow`.

So a literal "scrape everything" is not available while robots.txt is honoured. The opt-in switch above
skips these checks; it is off by default.

**Terms** (`https://www.awwwards.com/terms/`): no clause addresses automated access directly. They do say all
material on the site is Awwwards' property, that "unauthorized use or reproduction is strictly prohibited",
that content "may not be used for commercial purposes unless expressly authorized", and that featured
websites "remain the intellectual property of their creators". In practice:

- Keep the cache for your own research. Do not republish Awwwards' pages, screenshots, text or score data.
- Learn patterns from awarded sites; do not copy their code, assets or fonts.
- This is not legal advice. For anything commercial or public built on this data, ask Awwwards.

Jury members' names and individual votes are on the pages but are deliberately not extracted; only the aggregate scores are.

## What is verified and what is a guess

Verified against live pages on 2026-12-04: listing cards, pagination links, filter groups, site detail
(award, score, palette, tags, elements, screenshots), element pages, the collections index and a collection's first page.
Also verified on three real site pages: the jury bars carry their labels (Design 40%, Usability 30%,
Creativity 20%, Content 10%, in that order) and are now matched by label; the "DEV AWARD → 7.32 / 10"
block with six labelled bars (Semantics / SEO, Animations / Transitions, Accessibility, WPO, Responsive
Design, Markup / Meta-data); and the 44 element categories in the filter dropdown on /collections/. With the switch on, `/elements/menu/`
was read once: 31 element cards per page in the same `figure-rollover` markup as elsewhere, paged by `?page=N`.

Guesses:

- Collections page beyond the first by `?page=N` (the page uses infinite scroll).
- Developer Award and Site of the Month headings are parsed by the same pattern as Site of the Day, untested.
- `awwwards_inspect_site` is frequency analysis over source text. Library detection is by signature strings
  and can miss tree-shaken or lazily loaded code; it follows modulepreload links and one level of imports, notes
  when it read little JavaScript, and marks a smooth-scroll library "bundled, use unconfirmed" when only its name was seen next to a competitor. Fonts are not listed on Awwwards site pages, so typography comes only from inspection.

`awwwards_get_collection` adds the collection's site cards to the index (`seen_in` = `collection:<id>`), so the
index grows by more than the listings you walked.

Not covered in this version: the agency directory, profiles, jury pages, blog, academy, jobs and market.

## Development

```bash
npm run build && npm test   # 11 end-to-end tests against a local mock of awwwards.com; no real host is contacted
```

`src/parse.ts` uses only standard DOM calls, so its functions can also be pasted into a browser console
on awwwards.com to debug a selector.
