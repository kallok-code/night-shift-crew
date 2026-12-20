/**
 * Night Shift patrol workflow (Omega defineWorkflow).
 *
 * One patrol = one Omega workflow run, checkpointed after every superstep:
 *   scout (tool) -> plan (agent triage) -> fix (tool: Tirion) -> verify+commit (tool)
 *   -> morning note (agent reporter) -> publish (tool) -> final
 *
 * If the process dies mid-patrol, crew/night-shift.mjs resumes from the last checkpoint and
 * Omega skips every step already recorded as completed.
 */
import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";
import { reporterAgent, triageAgent } from "./agents.mjs";

export function patrolWorkflow() {
  return defineWorkflow({
    id: "night-shift-patrol",
    name: "Night Shift patrol",
    description: "Overnight maintenance crew: scout -> triage -> Tirion fix -> verify+commit -> report",
    steps: [
      inputStep(),
      toolStep("scout", "scout_repo", { arguments: { patrol: "{{input.patrol}}" } }),
      agentStep("plan", triageAgent, { input: "{{nodes.scout.content.planInput}}" }),
      toolStep("fix", "tirion_fix", {
        arguments: { patrol: "{{input.patrol}}", plan: "{{nodes.plan.content}}" }
      }),
      toolStep("verify", "verify_and_commit", { arguments: { patrol: "{{input.patrol}}" } }),
      agentStep("morning", reporterAgent, {
        input:
          "Patrol {{input.patrol}}. Scout: {{nodes.scout.content.summary}} " +
          "Tirion: {{nodes.fix.content.summary}} Verify: {{nodes.verify.content.summary}} " +
          "Write the morning report note for this patrol."
      }),
      toolStep("publish", "publish_patrol", {
        arguments: { patrol: "{{input.patrol}}", note: "{{nodes.morning.content}}" }
      }),
      outputStep("final", { inputFrom: "nodes.morning.content" })
    ]
  }).workflow;
}
