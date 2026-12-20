/**
 * Night Shift crew runner — unattended overnight loop on Omega.
 *
 * Each patrol is an Omega workflow run (see crew/workflow.mjs). Checkpoints are written to
 * state/patrols/patrol-<n>.checkpoint.json after every superstep. If the process stops mid-patrol
 * (pull-the-plug test), the next start resumes from the last checkpoint and Omega skips the steps
 * already recorded as completed.
 *
 * Usage:
 *   node crew/night-shift.mjs                       # 6h15 unattended run, 10-minute patrol cadence
 *   NIGHT_HOURS=0.1 NIGHT_PATROL_INTERVAL_MIN=1 node crew/night-shift.mjs   # short dry run
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  createProviderFromModel
} from "@future-agi/omega-core";
import { MODEL_ID, reporterAgent, triageAgent } from "./agents.mjs";
import { ROOT, REPORT_FILE, STATE, crewTools, ensureDirs, log, readBacklog } from "./tools.mjs";
import { patrolWorkflow } from "./workflow.mjs";

const HOURS = Number(process.env.NIGHT_HOURS || 6.25);
const PATROL_INTERVAL_MS = Number(process.env.NIGHT_PATROL_INTERVAL_MIN || 10) * 60 * 1000;
const HEARTBEAT_MS = Number(process.env.NIGHT_HEARTBEAT_SEC || 60) * 1000;
const MAX_PATROLS = Number(process.env.NIGHT_MAX_PATROLS || 100000);
const STATE_FILE = join(STATE, "night-shift-state.json");

function saveState(state) {
  ensureDirs();
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_FILE);
}

function loadState(now) {
  if (existsSync(STATE_FILE)) {
    try {
      const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
      if (s && s.runId && s.patrol >= 0) return { ...s, resumedAt: now };
    } catch {
      /* fall through: a corrupt state file starts a fresh run */
    }
  }
  const runId = `night-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
  return {
    runId,
    startedAt: new Date(now).toISOString(),
    plannedEndAt: new Date(now + HOURS * 3600 * 1000).toISOString(),
    patrol: 0,
    completedPatrols: [],
    heartbeats: 0,
    model: MODEL_ID,
    omegaCore: "1.8.1"
  };
}

function checkpointPaths(patrol) {
  const dir = join(STATE, "patrols");
  mkdirSync(dir, { recursive: true });
  return {
    file: join(dir, `patrol-${patrol}.checkpoint.json`),
    history: join(dir, `patrol-${patrol}.checkpoints.jsonl`)
  };
}

function makeRunner(patrol) {
  const provider = createProviderFromModel(MODEL_ID);
  const tools = new ToolRegistry();
  for (const t of crewTools) tools.register(t);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(provider) });
  const paths = checkpointPaths(patrol);
  const onEvent = (event) => {
    if (event.kind === "workflow.checkpointed") {
      const payload = { workflowRunId: event.workflowRunId, patrol, savedAt: new Date().toISOString(), checkpoint: event.checkpoint };
      writeFileSync(`${paths.file}.tmp`, JSON.stringify(payload));
      renameSync(`${paths.file}.tmp`, paths.file);
      appendFileSync(
        paths.history,
        JSON.stringify({
          at: payload.savedAt,
          superstep: event.checkpoint.superstep,
          completed: event.checkpoint.completedNodeIds,
          next: event.checkpoint.nextNodeIds
        }) + "\n"
      );
      log("omega", `checkpoint patrol=${patrol} superstep=${event.checkpoint.superstep} completed=[${(event.checkpoint.completedNodeIds || []).join(",")}] next=[${(event.checkpoint.nextNodeIds || []).join(",")}]`);
    }
  };
  return new AgentWorkflowRunner({ runtime, agents: [triageAgent, reporterAgent], onEvent });
}

function loadCheckpoint(patrol) {
  const { file } = checkpointPaths(patrol);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function runPatrol(workflow, patrol) {
  const saved = loadCheckpoint(patrol);
  const runner = makeRunner(patrol);
  const input = { patrol, startedAt: new Date().toISOString() };
  if (saved && Array.isArray(saved.checkpoint?.nextNodeIds) && saved.checkpoint.nextNodeIds.length > 0) {
    log("omega", `resume patrol=${patrol} runId=${saved.workflowRunId} from superstep=${saved.checkpoint.superstep} next=[${saved.checkpoint.nextNodeIds.join(",")}]`);
    return runner.resume(workflow, { input: saved.checkpoint.state?.input || input }, { checkpoint: saved.checkpoint });
  }
  if (saved && Array.isArray(saved.checkpoint?.nextNodeIds) && saved.checkpoint.nextNodeIds.length === 0) {
    log("omega", `patrol=${patrol} already finished in a saved checkpoint (superstep=${saved.checkpoint.superstep}); skipping re-run`);
    return { status: "succeeded", output: "from-checkpoint", steps: [] };
  }
  log("omega", `start patrol=${patrol} workflow=${workflow.id} model=${MODEL_ID}`);
  return runner.run(workflow, { input });
}

function sleepWithHeartbeat(state, ms, patrol, startedAt) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const left = until - Date.now();
    const wait = Math.min(HEARTBEAT_MS, left);
    if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    const now = Date.now();
    if (now >= until) break;
    state.heartbeats = (state.heartbeats || 0) + 1;
    saveState(state);
    const elapsedMin = ((now - Date.parse(startedAt)) / 60000).toFixed(1);
    const nextIn = ((until - now) / 1000).toFixed(0);
    log("heartbeat", `patrol=${patrol} elapsed=${elapsedMin}min next_patrol_in=${nextIn}s alive=yes`);
  }
}

function finalSummary(state) {
  const backlog = readBacklog();
  const lines = [
    `\n---\n\n## Run summary — ${state.runId}\n`,
    `- Started: ${state.startedAt}`,
    `- Planned end: ${state.plannedEndAt}`,
    `- Finished: ${new Date().toISOString()}`,
    `- Patrols completed: ${state.completedPatrols.length}`,
    `- Backlog items done: ${backlog.done.length} / ${backlog.done.length + backlog.open.length}`,
    `- Backlog items still open: ${backlog.open.length}`,
    `- Heartbeats logged: ${state.heartbeats || 0}`,
    `- Model: ${state.model} (local Ollama, $0) — Omega core ${state.omegaCore}`,
    ""
  ];
  appendFileSync(REPORT_FILE, lines.join("\n"), "utf8");
  log("run", `complete runId=${state.runId} patrols=${state.completedPatrols.length} done=${backlog.done.length} open=${backlog.open.length}`);
}

async function main() {
  ensureDirs();
  const now = Date.now();
  const state = loadState(now);
  if (state.resumedAt) {
    log("run", `resume runId=${state.runId} patrol=${state.patrol} elapsed_since_start=${((now - Date.parse(state.startedAt)) / 1000).toFixed(0)}s`);
  } else {
    log("run", `start runId=${state.runId} hours=${HOURS} patrol_interval_min=${PATROL_INTERVAL_MS / 60000} model=${MODEL_ID} omega_core=1.8.1 node=${process.version}`);
  }
  saveState(state);
  const workflow = patrolWorkflow();
  const plannedEnd = Date.parse(state.plannedEndAt);

  while (Date.now() < plannedEnd && state.completedPatrols.length < MAX_PATROLS) {
    const patrol = state.patrol;
    const patrolStart = Date.now();
    try {
      const result = await runPatrol(workflow, patrol);
      log("omega", `patrol=${patrol} finished status=${result.status}`);
      if (result.status === "succeeded") {
        if (!state.completedPatrols.includes(patrol)) state.completedPatrols.push(patrol);
        state.patrol = patrol + 1;
        saveState(state);
        log("run", `patrol=${patrol} completed total_completed=${state.completedPatrols.length} next_patrol=${state.patrol}`);
      } else {
        log("run", `patrol=${patrol} status=${result.status}; checkpoint kept for resume next cycle`);
      }
    } catch (error) {
      log("run", `patrol=${patrol} ERROR ${String(error?.message || error).slice(0, 300)}; checkpoint kept for resume`);
    }
    if (Date.now() >= plannedEnd) break;
    const elapsed = Date.now() - patrolStart;
    const wait = PATROL_INTERVAL_MS - elapsed;
    if (wait > 5000) {
      sleepWithHeartbeat(state, wait, state.patrol, state.startedAt);
    } else {
      log("heartbeat", `patrol=${state.patrol} elapsed=${((Date.now() - Date.parse(state.startedAt)) / 60000).toFixed(1)}min patrol_overran_interval=yes`);
    }
  }
  finalSummary(state);
  process.exit(0);
}

main().catch((error) => {
  log("run", `FATAL ${String(error?.stack || error).slice(0, 500)}`);
  process.exit(1);
});
