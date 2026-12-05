/**
 * Polite HTTP client: robots.txt check, one request at a time per host with a minimum gap,
 * a rolling-hour budget for awwwards.com, an on-disk cache with conditional revalidation,
 * and Retry-After aware errors. It never retries a block or a bot challenge.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import robotsParserModule from "robots-parser";
import {
  ALLOW_LOCAL,
  AWWWARDS_HOSTS,
  AWWWARDS_HOURLY_BUDGET,
  AWWWARDS_INTERVAL_MS,
  DATA_DIR,
  IGNORE_ROBOTS,
  OTHER_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  ROBOTS_TOKEN,
  ROLE,
  TTL,
  USER_AGENT
} from "./constants.js";

type Robots = { isAllowed(url: string, ua?: string): boolean | undefined };
const robotsParser = robotsParserModule as unknown as (url: string, body: string) => Robots;

export class FetchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Set when the request never left this machine: our own robots, budget or pause rules stopped it. */
    readonly reason?: "robots" | "budget" | "paused" | "challenge"
  ) {
    super(message);
  }
}

export interface FetchOptions {
  /** Serve a cached copy younger than this. 0 disables the cache for this request. */
  ttlMs: number;
  signal?: AbortSignal;
  /** Stop reading the body after this many bytes (used for large JS bundles). */
  maxBytes?: number;
  /** Ignore a fresh cached copy and revalidate with the origin. */
  force?: boolean;
  accept?: string;
}

export interface FetchResult {
  url: string;
  body: string;
  fetchedAt: number;
  fromCache: boolean;
  /** True when the origin failed and an expired cached copy was served instead. */
  stale: boolean;
}

interface CacheMeta {
  url: string;
  fetchedAt: number;
  etag?: string;
  lastModified?: string;
}

const HTTP_DIR = path.join(DATA_DIR, "http");
const STATE_FILE = path.join(DATA_DIR, "state.json");

/**
 * state.json is shared by the MCP server and the crawl CLI: each role owns its own budget key, the
 * 429/503 pause and the last request time per host apply to both. Writes re-read the file, change only
 * this process's parts and replace the file atomically, so the two processes do not erase each other.
 */
interface SharedState {
  budgets?: Partial<Record<"server" | "crawl" | "inspect", number[]>>;
  pausedUntil?: number;
  lastRequest?: Record<string, number>;
}
function readState(): SharedState {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as SharedState;
  } catch {
    return {};
  }
}
function updateState(change: (state: SharedState) => void) {
  const state = readState();
  change(state);
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ budgets: state.budgets, pausedUntil: state.pausedUntil, lastRequest: state.lastRequest }));
  fs.renameSync(tmp, STATE_FILE);
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (/^(127|10|0)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return host.includes(":") && (host === "::1" || /^(fc|fd|fe80)/.test(host));
}

export class PoliteFetcher {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly lastRequest = new Map<string, number>();
  private readonly robots = new Map<string, { rules: Robots | "allow-all" | "deny-all"; at: number }>();
  private awwwardsRequests: number[] = [];
  private pausedUntil = 0;
  /** Last refusal from awwwards.com (403/429/503 or a challenge), even when a stale copy was served instead. */
  lastBlock?: string;

  constructor() {
    fs.mkdirSync(HTTP_DIR, { recursive: true });
    const state = readState();
    this.awwwardsRequests = state.budgets?.[ROLE] ?? [];
    this.pausedUntil = state.pausedUntil ?? 0;
  }

  status() {
    this.trimBudget();
    return {
      user_agent: USER_AGENT,
      budget_role: ROLE,
      robots_txt: IGNORE_ROBOTS ? "ignored (AWWWARDS_MCP_IGNORE_ROBOTS=1)" : "honoured",
      data_dir: DATA_DIR,
      min_interval_ms: AWWWARDS_INTERVAL_MS,
      hourly_budget: AWWWARDS_HOURLY_BUDGET,
      requests_last_hour: this.awwwardsRequests.length,
      requests_left_this_hour: Math.max(0, AWWWARDS_HOURLY_BUDGET - this.awwwardsRequests.length),
      paused_until: this.pausedUntil > Date.now() ? new Date(this.pausedUntil).toISOString() : null,
      cached_pages: fs.readdirSync(HTTP_DIR).filter(name => name.endsWith(".json")).length
    };
  }

  /** Requests to awwwards.com still allowed in the current rolling hour. */
  budgetLeft(): number {
    this.trimBudget();
    return Math.max(0, AWWWARDS_HOURLY_BUDGET - this.awwwardsRequests.length);
  }

  isCachedFresh(url: string, ttlMs: number): boolean {
    const meta = this.readMeta(url);
    return !!meta && Date.now() - meta.fetchedAt < ttlMs;
  }

  async get(rawUrl: string, options: FetchOptions): Promise<FetchResult> {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && !(ALLOW_LOCAL && url.protocol === "http:")) {
      throw new FetchError(`Only https URLs are fetched, got ${url.protocol}//`);
    }
    if (!ALLOW_LOCAL && isPrivateHost(url.hostname)) throw new FetchError(`Refusing to fetch a private or local host: ${url.hostname}`);
    url.hash = "";
    const href = url.href;

    const meta = options.ttlMs > 0 ? this.readMeta(href) : undefined;
    if (meta && !options.force && Date.now() - meta.fetchedAt < options.ttlMs) {
      return { url: href, body: this.readBody(href), fetchedAt: meta.fetchedAt, fromCache: true, stale: false };
    }

    if (!IGNORE_ROBOTS && !href.endsWith("/robots.txt") && !(await this.allowedByRobots(url, options.signal))) {
      throw new FetchError(
        `robots.txt for ${url.hostname} disallows ${url.pathname}${url.search} for crawlers, so this server will not fetch it. ` +
          (AWWWARDS_HOSTS.has(url.hostname)
            ? "On awwwards.com that covers /elements/*, site search, and query-string filters on /websites/. Use path filters (awwwards_list_filters), collections, or the elements listed on a site's detail page instead. "
            : "Try awwwards_get_site for the Awwwards data on this site instead. ") +
          "The operator can opt out of robots.txt checks by starting the server with AWWWARDS_MCP_IGNORE_ROBOTS=1 (off by default).",
        undefined,
        "robots"
      );
    }

    return this.enqueue(url.host, async () => {
      const isAwwwards = AWWWARDS_HOSTS.has(url.hostname);
      const gap = isAwwwards ? AWWWARDS_INTERVAL_MS : OTHER_INTERVAL_MS;

      try {
        if (isAwwwards) this.spendBudget(href);
        const last = Math.max(this.lastRequest.get(url.host) ?? 0, readState().lastRequest?.[url.host] ?? 0);
        const wait = last + gap - Date.now();
        if (wait > 0) await sleep(wait, options.signal);
        const headers: Record<string, string> = {
          "User-Agent": USER_AGENT,
          Accept: options.accept ?? "text/html,application/xhtml+xml,text/css,*/*;q=0.5",
          "Accept-Language": "en"
        };
        if (meta?.etag) headers["If-None-Match"] = meta.etag;
        if (meta?.lastModified) headers["If-Modified-Since"] = meta.lastModified;

        const signals = [AbortSignal.timeout(REQUEST_TIMEOUT_MS)];
        if (options.signal) signals.push(options.signal);
        const response = await fetch(href, { headers, redirect: "follow", signal: AbortSignal.any(signals) });
        this.lastRequest.set(url.host, Date.now());
        updateState(state => {
          const all = { ...state.lastRequest, [url.host]: Date.now() };
          state.lastRequest = Object.fromEntries(Object.entries(all).filter(([, at]) => at > Date.now() - 3_600_000));
        });

        if (response.status === 304 && meta) {
          this.writeMeta({ ...meta, fetchedAt: Date.now() });
          return { url: href, body: this.readBody(href), fetchedAt: Date.now(), fromCache: true, stale: false };
        }
        if (!response.ok) throw this.httpError(response, url, isAwwwards);

        const body = await readText(response, options.maxBytes);
        if (/<title>\s*(Just a moment|Attention Required)/i.test(body.slice(0, 2000))) {
          throw new FetchError(`${url.hostname} answered with a bot-protection challenge. This server does not bypass challenges; open the page in a browser instead.`, 403, "challenge");
        }
        if (options.ttlMs > 0) {
          fs.writeFileSync(this.file(href, "gz"), gzipSync(body));
          this.writeMeta({
            url: href,
            fetchedAt: Date.now(),
            etag: response.headers.get("etag") ?? undefined,
            lastModified: response.headers.get("last-modified") ?? undefined
          });
        }
        return { url: href, body, fetchedAt: Date.now(), fromCache: false, stale: false };
      } catch (error) {
        if (options.signal?.aborted) throw error;
        if (isAwwwards && error instanceof FetchError && error.reason !== "budget" && (error.reason === "challenge" || error.reason === "paused" || [401, 403, 429, 503].includes(error.status ?? 0))) {
          this.lastBlock = error.message;
        }
        // A page we already hold beats an error: serve the expired copy and say so.
        if (meta && !(error instanceof FetchError && error.status === 404)) {
          return { url: href, body: this.readBody(href), fetchedAt: meta.fetchedAt, fromCache: true, stale: true };
        }
        if (error instanceof FetchError) throw error;
        if (error instanceof DOMException && error.name === "TimeoutError") {
          throw new FetchError(`${url.hostname} did not answer within ${REQUEST_TIMEOUT_MS / 1000}s. Try again later.`);
        }
        throw new FetchError(`Could not reach ${url.hostname}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  private httpError(response: Response, url: URL, isAwwwards: boolean): FetchError {
    const { status } = response;
    if (status === 429 || status === 503) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const pauseMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 600) * 1000;
      if (isAwwwards) {
        this.pausedUntil = Date.now() + pauseMs;
        updateState(state => {
          state.pausedUntil = Math.max(state.pausedUntil ?? 0, this.pausedUntil);
        });
      }
      return new FetchError(
        `${url.hostname} asked us to slow down (HTTP ${status}). ${isAwwwards ? `Requests to awwwards.com are paused for ${Math.round(pauseMs / 60000)} min; ` : ""}use awwwards_search_index on cached data meanwhile.`,
        status
      );
    }
    if (status === 404) return new FetchError(`Not found: ${url.pathname}. Check the slug; awwwards_list_sites and awwwards_search_index return valid slugs.`, 404);
    if (status === 401 || status === 403) return new FetchError(`${url.hostname} refused the request (HTTP ${status}). It may block automated clients; this server does not work around that.`, status);
    return new FetchError(`${url.hostname} returned HTTP ${status} for ${url.pathname}.`, status);
  }

  private async allowedByRobots(url: URL, signal?: AbortSignal): Promise<boolean> {
    const known = this.robots.get(url.host);
    let rules = known && Date.now() - known.at < TTL.robots ? known.rules : undefined;
    if (!rules) {
      const robotsUrl = `${url.protocol}//${url.host}/robots.txt`;
      try {
        const { body } = await this.get(robotsUrl, { ttlMs: TTL.robots, signal, accept: "text/plain" });
        rules = /^\s*</.test(body) ? "allow-all" : robotsParser(robotsUrl, body); // an HTML answer is not a robots file
      } catch (error) {
        // RFC 9309: a missing robots.txt (4xx) means no restrictions; anything else means stay out.
        const status = error instanceof FetchError ? error.status : undefined;
        rules = status !== undefined && status >= 400 && status < 500 && status !== 429 ? "allow-all" : "deny-all";
      }
      this.robots.set(url.host, { rules, at: Date.now() });
    }
    if (rules === "allow-all") return true;
    if (rules === "deny-all") return false;
    return rules.isAllowed(url.href, ROBOTS_TOKEN) !== false;
  }

  private enqueue<T>(host: string, task: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(host) ?? Promise.resolve()).then(task, task);
    this.queues.set(host, run.catch(() => undefined));
    return run;
  }

  private trimBudget() {
    const cutoff = Date.now() - 3_600_000;
    this.awwwardsRequests = this.awwwardsRequests.filter(at => at > cutoff);
  }

  private spendBudget(href: string) {
    this.pausedUntil = Math.max(this.pausedUntil, readState().pausedUntil ?? 0); // a pause set by the other process counts too
    if (Date.now() < this.pausedUntil) {
      throw new FetchError(`Requests to awwwards.com are paused until ${new Date(this.pausedUntil).toISOString()} because the site asked us to slow down. Use awwwards_search_index on cached data meanwhile.`, 429, "paused");
    }
    this.trimBudget();
    if (this.awwwardsRequests.length >= AWWWARDS_HOURLY_BUDGET) {
      const minutes = Math.ceil((this.awwwardsRequests[0] + 3_600_000 - Date.now()) / 60000);
      throw new FetchError(
        `Hourly request budget for awwwards.com is spent (${AWWWARDS_HOURLY_BUDGET}/hour), so ${new URL(href).pathname} was not fetched. More budget frees up in about ${minutes} min. Cached pages and awwwards_search_index still work.`,
        429,
        "budget"
      );
    }
    this.awwwardsRequests.push(Date.now());
    updateState(state => {
      state.budgets = { ...state.budgets, [ROLE]: this.awwwardsRequests };
    });
  }

  private file(href: string, ext: "json" | "gz") {
    return path.join(HTTP_DIR, `${createHash("sha1").update(href).digest("hex")}.${ext}`);
  }

  private readMeta(href: string): CacheMeta | undefined {
    try {
      if (!fs.existsSync(this.file(href, "gz"))) return undefined;
      return JSON.parse(fs.readFileSync(this.file(href, "json"), "utf8")) as CacheMeta;
    } catch {
      return undefined;
    }
  }

  private writeMeta(meta: CacheMeta) {
    fs.writeFileSync(this.file(meta.url, "json"), JSON.stringify(meta));
  }

  private readBody(href: string): string {
    return gunzipSync(fs.readFileSync(this.file(href, "gz"))).toString("utf8");
  }
}

async function readText(response: Response, maxBytes?: number): Promise<string> {
  if (!maxBytes || !response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).toString("utf8");
}
