import os from "node:os";
import path from "node:path";

export const VERSION = "0.1.0";
export const ALLOW_LOCAL = process.env.AWWWARDS_MCP_ALLOW_LOCAL === "1"; // tests only: allows http and local hosts
/** Tests point this at a local mock; it is ignored unless AWWWARDS_MCP_ALLOW_LOCAL=1. */
export const BASE = (ALLOW_LOCAL && process.env.AWWWARDS_MCP_BASE_URL) || "https://www.awwwards.com";
export const ASSETS = "https://assets.awwwards.com/awards/";
export const AWWWARDS_HOSTS = new Set(["www.awwwards.com", "awwwards.com", new URL(BASE).hostname]);

/** Token matched against robots.txt groups; awwwards.com only has `*` and a few named bots. */
export const ROBOTS_TOKEN = "awwwards-mcp";
const contact = process.env.AWWWARDS_MCP_CONTACT; // optional, e.g. a URL or email you choose to disclose
/** Opt-in, off by default: skip robots.txt checks. Politeness limits (gap, budget, 429 pause, challenge refusal) still apply. */
export const IGNORE_ROBOTS = process.env.AWWWARDS_MCP_IGNORE_ROBOTS === "1";
// Honest either way: the agent string says whether robots.txt is being honoured.
export const USER_AGENT = `awwwards-mcp/${VERSION} (personal design research; ${IGNORE_ROBOTS ? "robots.txt ignored by operator choice" : "honors robots.txt"}${contact ? `; ${contact}` : ""})`;

const num = (name: string, fallback: number, min: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.max(min, value) : fallback;
};

export const DATA_DIR = process.env.AWWWARDS_MCP_DATA_DIR ?? path.join(os.homedir(), ".awwwards-mcp");
/** Gap between two requests to awwwards.com. Floor of 1s so a config typo cannot make the crawler rude. */
export const AWWWARDS_INTERVAL_MS = num("AWWWARDS_MCP_MIN_INTERVAL_MS", 3000, 1000);
/** Gap between two requests to the same awarded (third-party) host. */
export const OTHER_INTERVAL_MS = 1000;
/** Whose hourly budget this process spends: the crawl CLI sets "crawl"; the MCP server is "server". */
export const ROLE: "server" | "crawl" | "inspect" =
  process.env.AWWWARDS_MCP_ROLE === "crawl" ? "crawl" : process.env.AWWWARDS_MCP_ROLE === "inspect" ? "inspect" : "server";
/** Rolling-hour cap on uncached requests to awwwards.com, counted per ROLE. */
export const AWWWARDS_HOURLY_BUDGET = num("AWWWARDS_MCP_HOURLY_BUDGET", 120, 1);
const HOUR = 3_600_000;
export const TTL = {
  robots: 24 * HOUR,
  filters: 7 * 24 * HOUR,
  listing: 6 * HOUR,
  site: 30 * 24 * HOUR,
  element: 30 * 24 * HOUR,
  collection: 24 * HOUR,
  inspect: 7 * 24 * HOUR
};

export const CHARACTER_LIMIT = 25_000;
export const REQUEST_TIMEOUT_MS = 30_000;
