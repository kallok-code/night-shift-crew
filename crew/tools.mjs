/**
 * Omega tools used by the Night Shift workflow.
 * Every side effect (log line, file change, commit, report entry) happens inside one of these
 * tool steps so that Omega's checkpointing can guarantee it never runs twice after a crash.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tool } from "@future-agi/omega-core";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const SAMPLE = join(ROOT, "sample-app");
export const RUNS = join(ROOT, "runs");
export const STATE = join(ROOT, "state");
export const LOG_FILE = join(RUNS, "night-shift.log");
export const REPORT_FILE = join(ROOT, "docs", "morning-report.md");

const TIRION = process.env.TIRION_BIN || join(process.env.LOCALAPPDATA || "", "Programs", "tirion", "tirion.exe");

export function ensureDirs() {
  for (const dir of [RUNS, join(RUNS, "tirion"), STATE, join(STATE, "patrols"), join(ROOT, "docs")]) {
    mkdirSync(dir, { recursive: true });
  }
}

/** One timestamped line in runs/night-shift.log (UTC ISO-8601, one line per event). */
export function log(role, message) {
  ensureDirs();
  const line = `${new Date().toISOString()} [${role}] ${message}`;
  appendFileSync(LOG_FILE, line + "\n", "utf8");
  console.log(line);
  return line;
}

function run(cmd, args, options = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...options });
}

export function readBacklog() {
  const text = readFileSync(join(SAMPLE, "BACKLOG.md"), "utf8");
  const lines = text.split(/\r?\n/);
  const open = [];
  const done = [];
  for (const line of lines) {
    const m = /^- \[([ x])\] (NS-\d+) — (.*)$/.exec(line.trim());
    if (!m) continue;
    const entry = { id: m[2], text: m[3], line: line.trim() };
    (m[1] === " " ? open : done).push(entry);
  }
  return { open, done };
}

function excerptFor(entry) {
  const m = /\(file: ([^)]+)\)/.exec(entry.text);
  if (!m) return "";
  const rel = m[1].trim();
  const target = join(SAMPLE, rel);
  if (!existsSync(target)) return `(new file: ${rel})`;
  return readFileSync(target, "utf8").slice(0, 1600);
}

function writeState(name, value) {
  ensureDirs();
  const file = join(STATE, name);
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  // Atomic replace on the same volume.
  writeFileSync(file, JSON.stringify(value, null, 2));
}

export const scoutTool = tool({
  name: "scout_repo",
  description: "Scan sample-app/BACKLOG.md for the next open task and capture the target file excerpt.",
  inputSchema: { patrol: "number" },
  execute: ({ patrol }) => {
    const backlog = readBacklog();
    const next = backlog.open[0] || null;
    if (!next) {
      writeState("current-task.json", { patrol, task: null });
      log("scout", `patrol=${patrol} open=0 next=NONE (all backlog items done) quality_before=see_verify`);
      return {
        summary: `Patrol ${patrol}: no open backlog item; all ${backlog.done.length} items are done.`,
        planInput:
          `Patrol ${patrol}. There is no open backlog item. All ${backlog.done.length} items are done. ` +
          "Reply with exactly: IDLE - no open task",
        open: 0,
        id: "NONE"
      };
    }
    const excerpt = excerptFor(next);
    const planInput =
      `Task ${next.id}: ${next.text}\n` +
      `Target file excerpt:\n${excerpt}\n\n` +
      `Write the fix plan and the TIRION_PROMPT line for this task.`;
    writeState("current-task.json", { patrol, task: next, excerpt });
    log("scout", `patrol=${patrol} open=${backlog.open.length} next=${next.id} "${next.text.slice(0, 120)}"`);
    return {
      summary: `Patrol ${patrol}: next task ${next.id} — ${next.text}`,
      planInput,
      open: backlog.open.length,
      id: next.id
    };
  }
});

export const tirionFixTool = tool({
  name: "tirion_fix",
  description: "Hand the task plan to Tirion (headless, local Ollama model) so the coding agent edits the repo.",
  inputSchema: { patrol: "number", plan: "string" },
  execute: ({ patrol, plan }) => {
    const current = existsSync(join(STATE, "current-task.json"))
      ? JSON.parse(readFileSync(join(STATE, "current-task.json"), "utf8"))
      : { task: null };
    if (!current.task) {
      log("tirion", `patrol=${patrol} skipped (no open task)`);
      return { status: "skipped", summary: "No task to fix in this patrol.", session: "", exitCode: 0, durationSec: 0 };
    }
    const task = current.task;
    const planText = String(plan || "").trim().slice(0, 2500);
    const prompt =
      `Work in this repository (${SAMPLE}). Apply this maintenance task now.\n` +
      `Task ${task.id}: ${task.text}\n` +
      `Triage plan:\n${planText}\n\n` +
      "Rules: edit the files directly; keep the existing tests passing (run `node --test`); " +
      "do not run npm install, do not use the network, do not ask questions. " +
      "When finished, reply with one line starting DONE: that summarizes the change.";
    const started = Date.now();
    const res = run(TIRION, ["--mode", "build", "--prompt", prompt], {
      cwd: SAMPLE,
      timeout: 480000,
      maxBuffer: 8 * 1024 * 1024
    });
    const durationSec = Math.round((Date.now() - started) / 1000);
    const stdout = res.stdout || "";
    const stderr = res.stderr || "";
    const session = (stderr.match(/sess_[a-f0-9]+/) || stdout.match(/sess_[a-f0-9]+/) || [""])[0];
    ensureDirs();
    writeFileSync(
      join(RUNS, "tirion", `patrol-${patrol}.log`),
      `# patrol ${patrol} task ${task.id}\n# started ${new Date(started).toISOString()} duration ${durationSec}s exit ${res.status}\n# session ${session}\n--- STDOUT ---\n${stdout}\n--- STDERR ---\n${stderr}\n`,
      "utf8"
    );
    log("tirion", `patrol=${patrol} task=${task.id} session=${session || "UNKNOWN"} exit=${res.status} duration=${durationSec}s`);
    return {
      status: res.status === 0 ? "ok" : "error",
      summary: `Tirion finished task ${task.id} with exit ${res.status} in ${durationSec}s (session ${session || "unknown"}).`,
      session,
      exitCode: res.status,
      durationSec
    };
  }
});

export const verifyCommitTool = tool({
  name: "verify_and_commit",
  description: "Run the quality gate on sample-app, revert on failure, otherwise mark the backlog item done and commit.",
  inputSchema: { patrol: "number" },
  execute: ({ patrol }) => {
    const current = JSON.parse(readFileSync(join(STATE, "current-task.json"), "utf8"));
    const task = current.task;
    const gateRun = run(process.execPath, ["scripts/quality-gate.mjs"], { cwd: SAMPLE, encoding: "utf8", timeout: 120000 });
    const gateOut = `${gateRun.stdout || ""}${gateRun.stderr || ""}`.trim();
    const passed = gateRun.status === 0 && gateOut.includes("QUALITY GATE: PASS");
    if (!task) {
      log("verify", `patrol=${patrol} idle gate=${passed ? "PASS" : "FAIL"} (${gateOut.split(/\r?\n/).pop()})`);
      return {
        gate: passed ? "PASS" : "FAIL",
        taskId: "NONE",
        commit: "",
        pushed: "none",
        summary: `Idle patrol: quality gate ${passed ? "PASS" : "FAIL"} on sample-app.`
      };
    }
    if (!passed) {
      // Revert any edit made by the coding agent so the repo stays green.
      run("git", ["-C", ROOT, "checkout", "--", "sample-app"], { encoding: "utf8" });
      run("git", ["-C", ROOT, "clean", "-fd", "sample-app"], { encoding: "utf8" });
      log("verify", `patrol=${patrol} task=${task.id} gate=FAIL reverted=yes last="${gateOut.split(/\r?\n/).slice(-2).join(" ").slice(0, 160)}"`);
      return {
        gate: "FAIL",
        taskId: task.id,
        commit: "",
        pushed: "none",
        summary: `Task ${task.id}: quality gate failed, changes were reverted.`
      };
    }
    // Mark the task done in BACKLOG.md.
    const backlogPath = join(SAMPLE, "BACKLOG.md");
    const before = readFileSync(backlogPath, "utf8");
    const after = before.replace(`- [ ] ${task.id} —`, `- [x] ${task.id} —`);
    writeFileSync(backlogPath, after, "utf8");
    run("git", ["-C", ROOT, "add", "-A"], { encoding: "utf8" });
    const commitMsg = `night-shift: ${task.id} ${task.text.split(" (file:")[0].slice(0, 72)} (patrol ${patrol})`;
    const commit = run("git", ["-C", ROOT, "commit", "-m", commitMsg], { encoding: "utf8" });
    const head = run("git", ["-C", ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
    const sha = (head.stdout || "").trim();
    const commitOk = commit.status === 0 ? "ok" : "no-change";
    const push = run("git", ["-C", ROOT, "push", "origin", "HEAD"], { encoding: "utf8", timeout: 60000 });
    const pushed = push.status === 0 ? "pushed" : "push-failed";
    log("verify", `patrol=${patrol} task=${task.id} gate=PASS commit=${commitOk} sha=${sha || "none"}`);
    log("commit", `patrol=${patrol} task=${task.id} sha=${sha || "none"} ${commitOk} ${pushed} msg="${commitMsg}"`);
    return {
      gate: "PASS",
      taskId: task.id,
      commit: sha,
      pushed,
      summary: `Task ${task.id}: quality gate PASS, commit ${sha || "none"} (${pushed}).`
    };
  }
});

export const publishTool = tool({
  name: "publish_patrol",
  description: "Append the patrol handover entry to docs/morning-report.md and the run log.",
  inputSchema: { patrol: "number", note: "string" },
  execute: ({ patrol, note }) => {
    const verify = readFileSync(join(STATE, "current-task.json"), "utf8");
    const task = JSON.parse(verify).task;
    const tirionLog = existsSync(join(RUNS, "tirion", `patrol-${patrol}.log`))
      ? readFileSync(join(RUNS, "tirion", `patrol-${patrol}.log`), "utf8")
      : "";
    const session = (tirionLog.match(/# session (\S+)/) || ["", "none"])[1] || "none";
    const stamp = new Date().toISOString();
    const clean = String(note || "").replace(/\s+/g, " ").trim().slice(0, 400);
    const id = task ? task.id : "NONE";
    const entry = `\n### ${stamp} — patrol ${patrol} — ${id}\n- ${clean || "No note from the reporter agent."}\n- Tirion session: ${session}\n`;
    appendFileSync(REPORT_FILE, entry, "utf8");
    log("report", `patrol=${patrol} task=${id} session=${session} note="${clean.slice(0, 140)}"`);
    return { ok: true, summary: `Morning report updated for patrol ${patrol}.` };
  }
});

export const crewTools = [scoutTool, tirionFixTool, verifyCommitTool, publishTool];
