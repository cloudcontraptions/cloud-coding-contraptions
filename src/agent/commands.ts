import { configureClaude, runClaude, startClaude } from "./claude";
import { cloneRepo } from "./clone";
import { idleCheck, recordHook } from "./idle";
import { apiKey, writeSecrets } from "./secrets";
import { status } from "./status";
import type { System } from "./system";
import { pushWip } from "./wip";
import { listWork } from "./work";

export interface CommandResult {
  /** What to print: JSON for the app, or the bare key for apiKeyHelper. */
  output: string;
  code: number;
}

const json = (value: unknown, code = 0): CommandResult => ({
  output: `${JSON.stringify(value)}\n`,
  code,
});

/**
 * Runs one agent command. The app reads the JSON it prints. Errors never include secret values:
 * every message is written here or comes from git, gh or tmux.
 */
export async function runCommand(sys: System, argv: string[]): Promise<CommandResult> {
  const [command, ...rest] = argv;
  const resume = rest.includes("--continue");
  if (command === "hook") {
    // A hook prints nothing (its output would join the prompt) and never fails: exit code 2 would
    // block the Developer's prompt.
    try {
      recordHook(sys, rest[0]);
    } catch {
      // The idle check then sees an older state, which only delays a stop.
    }
    return { output: "", code: 0 };
  }
  try {
    switch (command) {
      case "status":
        return json(await status(sys));
      case "write-secrets":
        return json(await writeSecrets(sys));
      case "configure-claude":
        return json(await configureClaude(sys));
      case "clone":
        return json(await cloneRepo(sys));
      case "start-claude":
        return json(await startClaude(sys, { resume }));
      case "run-claude":
        return { output: "", code: await runClaude(sys, resume) };
      case "work":
        return json(await listWork(sys));
      case "push-wip":
        return json(await pushWip(sys));
      case "idle-check":
        return json(await idleCheck(sys));
      case "api-key":
        return { output: apiKey(sys), code: 0 };
      default:
        return json({ ok: false, error: `unknown command: ${command ?? ""}` }, 2);
    }
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 1);
  }
}
