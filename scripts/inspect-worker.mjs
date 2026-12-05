#!/usr/bin/env node
/**
 * Inspect worker: runs the live-site inspector on every indexed site that has details and no inspection,
 * newest award first. It never requests awwwards.com (it only takes sites whose detail page is already
 * stored), so it can run next to the crawl. Up to 3 sites at once, never two on the same host; each host
 * keeps the fetcher's 1 s gap and robots/challenge rules. Failures are recorded with a reason and not
 * retried for 14 days.
 *
 *   node scripts/inspect-worker.mjs [--once] [--concurrency N]
 *
 * --once: inspect what is pending now, then exit (default: keep polling for new details every 5 minutes).
 * A file named STOP in the data dir ends it cleanly.
 */
import fs from "node:fs";
import path from "node:path";

process.env.AWWWARDS_MCP_ROLE = "inspect";
const { DATA_DIR } = await import("../dist/constants.js");
const loaders = await import("../dist/loaders.js");
const { store } = loaders;

const argv = process.argv.slice(2);
const once = argv.includes("--once");
const concurrency = Number(argv[argv.indexOf("--concurrency") + 1]) || 3;
const FAIL_FILE = path.join(DATA_DIR, "inspect-failures.json");
const STOP = path.join(DATA_DIR, "STOP");
const RETRY_AFTER_MS = 14 * 24 * 3_600_000;
const IDLE_MS = Number(process.env.AWWWARDS_MCP_INSPECT_IDLE_MS) || 300_000;

const log = line => console.log(`${new Date().toISOString().slice(0, 19).replace("T", " ")} ${line}`);
const readFailures = () => {
  try {
    return JSON.parse(fs.readFileSync(FAIL_FILE, "utf8"));
  } catch {
    return {};
  }
};
const failures = readFailures();
const saveFailures = () => {
  const tmp = `${FAIL_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(failures, null, 2));
  fs.renameSync(tmp, FAIL_FILE);
};

/** Short failure class for the status report. */
function reasonOf(message) {
  if (/plain http/.test(message)) return "http_only";
  if (/robots\.txt/.test(message)) return "robots";
  if (/challenge|refused the request|HTTP 40[13]/.test(message)) return "bot_check_or_403";
  if (/did not answer/.test(message)) return "timeout";
  if (/Could not reach|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|certificate|SSL|TLS/i.test(message)) return "dead_or_unreachable";
  if (/no live URL/.test(message)) return "no_live_url";
  if (/HTTP 404|Not found/.test(message)) return "not_found";
  return "other";
}

const awardTime = record => {
  const dates = (record.detail?.awards ?? []).map(award => Date.parse(award.date ?? "")).filter(Number.isFinite);
  return dates.length ? Math.max(...dates) : Date.parse(record.card?.date ?? "") || 0;
};
const hostOf = record => {
  try {
    return new URL(record.detail.live_url.replace(/^http:/i, "https:")).host;
  } catch {
    return undefined;
  }
};

function pending() {
  const now = Date.now();
  return store
    .all()
    .filter(record => record.detail && !record.inspection)
    .filter(record => !(failures[record.slug] && now - Date.parse(failures[record.slug].at) < RETRY_AFTER_MS))
    .sort((a, b) => awardTime(b) - awardTime(a));
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (stopping = true));

let done = 0;
let failed = 0;
for (;;) {
  const queue = pending();
  if (queue.length) log(`${queue.length} site(s) to inspect`);
  const busy = new Set();
  const worker = async () => {
    while (!stopping && !fs.existsSync(STOP)) {
      const index = queue.findIndex(record => !busy.has(hostOf(record)));
      if (index < 0) return;
      const [record] = queue.splice(index, 1);
      const host = hostOf(record);
      busy.add(host);
      const started = Date.now();
      try {
        if (!record.detail.live_url) throw new Error("Awwwards lists no live URL");
        const report = await loaders.inspectAndStore(record.slug, { render: false, maxCssFiles: 8, maxJsFiles: 10 });
        done++;
        delete failures[record.slug];
        log(`ok ${record.slug} ${((Date.now() - started) / 1000).toFixed(1)}s: ${report.typography.font_faces.length} font faces; ${report.libraries.filter(l => !l.unconfirmed).map(l => l.name).join(", ") || "no libraries"}`);
      } catch (error) {
        failed++;
        const message = error instanceof Error ? error.message : String(error);
        failures[record.slug] = { reason: reasonOf(message), message: message.slice(0, 200), url: record.detail.live_url, at: new Date().toISOString() };
        saveFailures();
        log(`fail ${record.slug} ${((Date.now() - started) / 1000).toFixed(1)}s: ${failures[record.slug].reason}`);
      } finally {
        busy.delete(host);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (stopping || fs.existsSync(STOP)) {
    log(`Stopping: ${done} inspected, ${failed} failed this run.`);
    break;
  }
  if (once) {
    log(`Done: ${done} inspected, ${failed} failed.`);
    break;
  }
  // Wait for the crawl to add details, then look again.
  for (let waited = 0; waited < IDLE_MS && !stopping && !fs.existsSync(STOP); waited += 5000) await new Promise(resolve => setTimeout(resolve, 5000));
}
