#!/usr/bin/env node
/**
 * Supervisor: runs crawl runs back to back (one awwwards.com crawl process at a time, 3000 requests each),
 * pushes data/ after every run, and keeps one inspect worker alive. Start it once, in the background:
 *
 *   caffeinate -i node scripts/supervise.mjs >> ~/.awwwards-mcp/supervisor.log 2>&1 &
 *
 * Work order: (a) details for the four winner listings, (b) every element category, (c) the honorable and
 * nominees listings with their details. Page 1 of each winner listing is refreshed once a day.
 *
 * It stops everything and records why in <data dir>/supervisor-status.json when: awwwards.com refuses
 * (403/429/challenge) twice in a row, after waiting out the pause once; a file <data dir>/STOP exists;
 * data/ would exceed 500 MB; or no work is left.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.AWWWARDS_MCP_DATA_DIR ?? path.join(os.homedir(), ".awwwards-mcp");
const STATUS = path.join(DATA_DIR, "supervisor-status.json");
const STOP = path.join(DATA_DIR, "STOP");
const CRAWL_LOG = path.join(DATA_DIR, "crawl.log");
const INSPECT_LOG = path.join(DATA_DIR, "inspect.log");
const MAX_REQUESTS = process.env.AWWWARDS_MCP_RUN_REQUESTS ?? "3000";
const LIMIT_MB = Number(process.env.AWWWARDS_MCP_DATA_LIMIT_MB ?? 500);
const BLOCK_WAIT_MS = Number(process.env.AWWWARDS_MCP_BLOCK_WAIT_MS ?? 1_800_000); // when a refusal gives no Retry-After
const PUSH = process.env.AWWWARDS_MCP_SUPERVISOR_PUSH !== "0"; // tests turn pushing off
const INSPECT = process.env.AWWWARDS_MCP_SUPERVISOR_INSPECT !== "0";
const EXPORT_DIR = process.env.AWWWARDS_MCP_EXPORT_DIR ?? path.join(ROOT, "data");
const DAY = 86_400_000;

const WINNERS = "sites_of_the_day,sites_of_the_month,sites_of_the_year,developer";
const PHASES = [
  { name: "winner details", args: ["--filters", WINNERS, "--details"] },
  { name: "element categories", args: ["--filters", WINNERS, "--elements"] },
  { name: "honorable and nominees", args: ["--filters", "honorable,nominees", "--details"] }
];

const log = line => console.log(`${new Date().toISOString().slice(0, 19).replace("T", " ")} ${line}`);
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
const status = readJson(STATUS, {});
const save = change => {
  Object.assign(status, change, { pid: process.pid, updated_at: new Date().toISOString() });
  fs.writeFileSync(STATUS, JSON.stringify(status, null, 2));
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const crawlRunning = () => {
  try {
    return execFileSync("pgrep", ["-f", "scripts/crawl\\.mjs"], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
};

let worker;
let crawl;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (crawl?.kill("SIGTERM"), stopAll(`supervisor got ${signal}`)));
function startWorker() {
  if (!INSPECT || stopping) return;
  const out = fs.openSync(INSPECT_LOG, "a");
  worker = spawn(process.execPath, [path.join(ROOT, "scripts/inspect-worker.mjs")], { cwd: ROOT, stdio: ["ignore", out, out], env: { ...process.env, AWWWARDS_MCP_IGNORE_ROBOTS: process.env.AWWWARDS_MCP_IGNORE_ROBOTS ?? "1" } });
  save({ inspect_worker_pid: worker.pid });
  worker.on("exit", () => {
    worker = undefined;
    if (!stopping && !fs.existsSync(STOP)) setTimeout(startWorker, 10_000);
  });
}

function stopAll(reason) {
  stopping = true;
  crawl?.kill("SIGTERM");
  worker?.kill("SIGTERM");
  save({ state: "stopped", stop_reason: reason, stopped_at: new Date().toISOString() });
  log(`Stopped: ${reason}`);
  process.exit(0);
}

function exportSizeMb() {
  execFileSync(process.execPath, [path.join(ROOT, "scripts/sync-data.mjs"), "export"], { cwd: ROOT, env: { ...process.env, AWWWARDS_MCP_EXPORT_DIR: EXPORT_DIR }, stdio: "ignore" });
  return Number(execFileSync("du", ["-sk", EXPORT_DIR], { encoding: "utf8" }).split("\t")[0]) / 1024;
}

function afterRun(summary) {
  const mb = exportSizeMb();
  if (mb > LIMIT_MB) stopAll(`data/ is ${Math.round(mb)} MB, over the ${LIMIT_MB} MB limit; not pushed`);
  if (PUSH) {
    try {
      const out = execFileSync(process.execPath, [path.join(ROOT, "scripts/sync-data.mjs"), "push"], { cwd: ROOT, encoding: "utf8" });
      save({ last_push: { at: new Date().toISOString(), result: out.trim().split("\n").at(-1) } });
    } catch (error) {
      save({ last_push: { at: new Date().toISOString(), result: `failed: ${String(error.message).slice(0, 200)}` } });
    }
  }
  log(`${summary} · data/ ${Math.round(mb)} MB${PUSH ? ` · push: ${status.last_push?.result}` : ""}`);
}

/** One crawl run; resolves with its exit code and last log line. */
function runCrawl(args) {
  return new Promise(resolve => {
    const out = fs.openSync(CRAWL_LOG, "w");
    const child = spawn(process.execPath, [path.join(ROOT, "scripts/crawl.mjs"), ...args, "--max-requests", MAX_REQUESTS], {
      cwd: ROOT,
      stdio: ["ignore", out, out],
      env: { ...process.env, AWWWARDS_MCP_IGNORE_ROBOTS: process.env.AWWWARDS_MCP_IGNORE_ROBOTS ?? "1" }
    });
    crawl = child;
    save({ crawl_pid: child.pid, crawl_args: args.join(" ") });
    child.on("exit", code => {
      crawl = undefined;
      const last = fs.readFileSync(CRAWL_LOG, "utf8").trim().split("\n").at(-1) ?? "";
      resolve({ code, last });
    });
  });
}

// ---- main ----
if (fs.existsSync(STOP)) stopAll("stop file present at start (remove ~/.awwwards-mcp/STOP to resume)");
save({ state: "running", started_at: new Date().toISOString(), stop_reason: null });
log("Supervisor started.");
startWorker();

// Hand over from a crawl that was started outside the supervisor: wait for it, then push.
const outside = process.env.AWWWARDS_MCP_SUPERVISOR_HANDOVER === "0" ? [] : crawlRunning(); // tests: ignore crawls of other data dirs
if (outside.length) {
  save({ phase: `waiting for crawl ${outside.join(",")} started earlier` });
  log(`Waiting for crawl process ${outside.join(",")} to finish.`);
  while (crawlRunning().length) {
    if (fs.existsSync(STOP)) stopAll("stop file");
    await sleep(15_000);
  }
  afterRun("earlier crawl run finished");
}

let phase = status.phase_index ?? 0;
let refusals = 0;
let run = status.runs ?? 0;
while (phase < PHASES.length) {
  if (fs.existsSync(STOP)) stopAll("stop file");
  const current = PHASES[phase];
  const refresh = phase === 0 && Date.now() - Date.parse(status.last_refresh ?? 0) > DAY;
  save({ phase: current.name, phase_index: phase });
  const { code, last } = await runCrawl([...current.args, ...(refresh ? ["--refresh"] : [])]);
  run++;
  save({ runs: run, last_run: { at: new Date().toISOString(), phase: current.name, exit: code, last } });
  if (refresh && code === 0) save({ last_refresh: new Date().toISOString() });

  if (code === 3) stopAll("stop file");
  if (code === 2) {
    refusals++;
    afterRun(`run ${run} (${current.name}) refused by awwwards.com: ${last}`);
    if (refusals >= 2) stopAll(`awwwards.com refused twice in a row: ${last}`);
    const pausedUntil = readJson(path.join(DATA_DIR, "state.json"), {}).pausedUntil ?? 0;
    const wait = Math.max(pausedUntil - Date.now(), BLOCK_WAIT_MS);
    save({ phase: `paused after a refusal until ${new Date(Date.now() + wait).toISOString()}` });
    log(`Refused once; waiting ${Math.round(wait / 60000)} min before one more try.`);
    await sleep(wait);
    continue;
  }
  refusals = 0;
  afterRun(`run ${run} (${current.name}) exit ${code}: ${last}`);
  if (/Crawl finished/.test(last)) phase++; // the phase has no work left; a run that hit its cap continues the same phase
  else if (code !== 0) await sleep(60_000); // crashed: short pause, then the same phase again
}

// Crawling is done; let the inspect worker finish what is pending before stopping.
save({ phase: "crawl phases done; waiting for the inspect worker" });
if (worker) {
  stopping = true; // no restart
  worker.kill("SIGTERM");
  await sleep(2000);
}
if (INSPECT) {
  execFileSync(process.execPath, [path.join(ROOT, "scripts/inspect-worker.mjs"), "--once"], { cwd: ROOT, stdio: "ignore" });
  afterRun("inspections finished");
}
stopAll("no work left");
