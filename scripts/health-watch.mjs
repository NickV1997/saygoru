#!/usr/bin/env node
// Checks that Saygoru is healthy and tells the owner when that changes. Run every couple of
// minutes by the saygoru-health timer. A problem has to show up twice in a row before it
// alerts, so a normal restart stays quiet. Alerts go to the owner's phone through the app; if
// the app itself is down they go to this computer's desktop and are sent to the phone too once
// the app is back.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "packages/db/package.json"));
const dotenv = require("dotenv");
const env = {
  ...(existsSync(path.join(root, ".env"))
    ? dotenv.parse(readFileSync(path.join(root, ".env")))
    : {}),
  ...process.env,
};
const apiUrl = env.API_URL || `http://127.0.0.1:${env.API_PORT || 3100}`;
const webUrl = `http://127.0.0.1:${env.WEB_PORT || 5173}`;
const stateDir = path.join(env.XDG_STATE_HOME || path.join(homedir(), ".local/state"), "saygoru");
const stateFile = path.join(stateDir, "health.json");
const HOUR = 60 * 60 * 1000;

async function reachable(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return response.ok;
  } catch {
    return false;
  }
}

function workerFresh() {
  try {
    const { heartbeat } = JSON.parse(readFileSync("/tmp/saygoru-worker-health.json", "utf8"));
    return Date.now() - heartbeat < 3 * 60 * 1000;
  } catch {
    return false;
  }
}

function newestBackupAge() {
  const dir = path.join(root, "backups");
  if (!existsSync(dir)) return Number.POSITIVE_INFINITY;
  const times = readdirSync(dir)
    .filter((name) => name.startsWith("nightly-"))
    .map((name) => statSync(path.join(dir, name)).mtimeMs);
  return times.length ? Date.now() - Math.max(...times) : Number.POSITIVE_INFINITY;
}

function freeGigabytes() {
  const { bavail, bsize } = statfsSync(root);
  return (bavail * bsize) / 1024 ** 3;
}

/** Each check is a short, plain sentence the owner sees when it fails. */
async function problems() {
  const found = [];
  if (!(await reachable(`${apiUrl}/ready`))) found.push("The server isn't answering.");
  if (!(await reachable(webUrl))) found.push("The app page isn't loading.");
  if (!workerFresh()) found.push("Agents have stopped picking up work.");
  if (newestBackupAge() > 36 * HOUR) found.push("No backup in the last day and a half.");
  if (freeGigabytes() < 5) found.push("This computer is almost out of disk space.");
  return found;
}

async function notifyPhone(title, body) {
  try {
    const token = createHmac("sha256", env.BETTER_AUTH_SECRET ?? "")
      .update("saygoru operator alert")
      .digest("hex");
    const response = await fetch(`${apiUrl}/internal/alert`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ title, body }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function notifyDesktop(title, body) {
  try {
    if (process.platform === "darwin") {
      // Passed as arguments, never pasted into the script, so any text is safe.
      execFileSync("osascript", [
        "-e",
        "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run",
        title,
        body,
      ]);
    } else {
      execFileSync("notify-send", ["--app-name=Saygoru", "--urgency=critical", title, body]);
    }
  } catch {
    // No desktop session; the service log still has it.
  }
}

function readState() {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return { failing: [], alerted: [], pending: null };
  }
}

const state = readState();
const now = await problems();
// Alert on a problem seen on this check and the previous one, so restarts stay quiet.
const confirmed = now.filter((problem) => state.failing.includes(problem));
const fresh = confirmed.filter((problem) => !state.alerted.includes(problem));
const fixed = state.alerted.filter((problem) => !now.includes(problem));

let message = state.pending;
if (fresh.length) {
  message = { title: "Saygoru needs attention", body: fresh.join(" ") };
} else if (fixed.length && !confirmed.length) {
  message = { title: "Saygoru is back to normal", body: "Everything is working again." };
}
if (message) {
  console.log(`${message.title}: ${message.body}`);
  if (message !== state.pending) notifyDesktop(message.title, message.body);
  // If the app is down, try the phone again on the next check.
  message = (await notifyPhone(message.title, message.body)) ? null : message;
}

mkdirSync(stateDir, { recursive: true });
writeFileSync(
  stateFile,
  JSON.stringify({
    failing: now,
    alerted: [...state.alerted.filter((problem) => now.includes(problem)), ...fresh],
    pending: message,
    checkedAt: new Date().toISOString(),
  }),
);
if (!now.length) console.log("Saygoru is healthy");
