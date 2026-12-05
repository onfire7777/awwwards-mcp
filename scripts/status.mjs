#!/usr/bin/env node
/** `npm run crawl:status`: what the supervisor, crawl and inspect worker are doing, and how much data there is. Reads files only. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.AWWWARDS_MCP_DATA_DIR ?? path.join(os.homedir(), ".awwwards-mcp");
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), "utf8"));
  } catch {
    return fallback;
  }
};
const pids = pattern => {
  try {
    return execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).trim().split("\n").filter(Boolean).join(", ");
  } catch {
    return "";
  }
};
const lastLine = file => {
  try {
    return fs.readFileSync(path.join(DATA_DIR, file), "utf8").trim().split("\n").at(-1);
  } catch {
    return "(none)";
  }
};

const supervisor = readJson("supervisor-status.json", {});
const crawl = readJson("crawl-state.json", {});
const failures = readJson("inspect-failures.json", {});
let sites = 0;
let details = 0;
let inspected = 0;
const sitesDir = path.join(DATA_DIR, "sites");
for (const name of fs.existsSync(sitesDir) ? fs.readdirSync(sitesDir).filter(n => n.endsWith(".json")) : []) {
  const record = readJson(path.join("sites", name), undefined);
  if (!record) continue;
  sites++;
  if (record.detail) details++;
  if (record.inspection) inspected++;
}
const elementsDir = path.join(DATA_DIR, "elements");
const categories = fs.existsSync(elementsDir) ? fs.readdirSync(elementsDir).filter(n => n.endsWith(".json")) : [];
const cards = categories.reduce((sum, name) => sum + (readJson(path.join("elements", name), []).length ?? 0), 0);
const byReason = {};
for (const failure of Object.values(failures)) byReason[failure.reason] = (byReason[failure.reason] ?? 0) + 1;
let lastPush = supervisor.last_push ? `${supervisor.last_push.at} ${supervisor.last_push.result}` : "";
try {
  lastPush ||= execFileSync("git", ["log", "-1", "--format=%cI %h %s", "--", "data"], { cwd: ROOT, encoding: "utf8" }).trim();
} catch {
  // not a git checkout
}

const lines = [
  `Supervisor:     ${pids("scripts/supervise\\.mjs") || "not running"}${supervisor.state ? ` (${supervisor.state})` : ""}`,
  `Crawl:          ${pids("scripts/crawl\\.mjs") || "not running"}`,
  `Inspect worker: ${pids("scripts/inspect-worker\\.mjs") || "not running"}`,
  `Phase:          ${supervisor.phase ?? "(no supervisor yet)"}${supervisor.runs ? ` · ${supervisor.runs} run(s) done` : ""}`,
  `Requests:       ${crawl.requests ?? 0} by the crawl in total · current run: ${lastLine("crawl.log")}`,
  `Sites:          ${sites} indexed · ${details} with details · ${inspected} inspected`,
  `Inspect fails:  ${Object.keys(failures).length}${Object.keys(byReason).length ? ` (${Object.entries(byReason).map(([reason, n]) => `${reason} ${n}`).join(", ")})` : ""}`,
  `Elements:       ${categories.length} categories · ${cards} element cards`,
  `Last inspect:   ${lastLine("inspect.log")}`,
  `Last push:      ${lastPush || "never"}`
];
if (supervisor.state === "stopped") lines.push(`Stopped:        ${supervisor.stop_reason} (${supervisor.stopped_at})`);
if (fs.existsSync(path.join(DATA_DIR, "STOP"))) lines.push("STOP file present: runs end before their next request. Remove it to resume.");
console.log(lines.join("\n"));
