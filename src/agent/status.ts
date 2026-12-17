import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeRunning } from "./claude";
import { loadSession, repoDir } from "./session";
import type { System } from "./system";

export type StepState = "running" | "ok" | "failed";

export interface SetupStatus {
  steps: { name: string; state: StepState }[];
  done: boolean;
  /** The step that failed, when setup ended with a failure. */
  failed?: string;
}

/**
 * Parses the status file setup.sh writes as it goes: "step <name> running|ok|failed" lines, then
 * "done ok" or "done failed <name>". Unknown lines are ignored.
 */
export function parseSetupStatus(text: string): SetupStatus {
  const steps: SetupStatus["steps"] = [];
  const status: SetupStatus = { steps, done: false };
  for (const line of text.split("\n")) {
    const [kind, a, b] = line.trim().split(/\s+/);
    if (kind === "step" && a && (b === "running" || b === "ok" || b === "failed")) {
      const step = steps.find((s) => s.name === a);
      if (step) step.state = b;
      else steps.push({ name: a, state: b });
    } else if (kind === "done" && (a === "ok" || a === "failed")) {
      status.done = true;
      if (a === "failed") status.failed = b ?? "unknown";
    }
  }
  return status;
}

export interface AgentStatus {
  ok: true;
  setup: SetupStatus;
  configured: boolean;
  cloned: boolean;
  claudeRunning: boolean;
}

/** `status`: how far the VM has got. */
export async function status(sys: System): Promise<AgentStatus> {
  const file = join(sys.paths.state, "setup-status");
  const setup = parseSetupStatus(existsSync(file) ? readFileSync(file, "utf8") : "");
  const info = loadSession(sys);
  return {
    ok: true,
    setup,
    configured: info !== undefined,
    cloned: info !== undefined && existsSync(join(repoDir(sys, info.repo), ".git")),
    claudeRunning: await claudeRunning(sys),
  };
}
