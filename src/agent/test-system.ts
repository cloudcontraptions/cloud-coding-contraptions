import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { removeTree } from "../../tests/support/remove-tree";
import { nodeSystem, type RunResult, type System } from "./system";

export type Stub = (
  args: string[],
  options: { cwd?: string; stdin?: string },
) => RunResult | Promise<RunResult>;

export interface TestSystem extends System {
  root: string;
  /** Every stubbed command run, as "cmd arg arg". */
  calls: string[];
  stdin: string;
  cleanup(): void;
}

/**
 * A System over a temp folder (home, /run/ccc and /var/lib/ccc mapped inside it). Real fs and git;
 * commands named in `stubs` (tmux, claude, gh) are answered by the stubs instead.
 */
export function testSystem(stubs: Record<string, Stub> = {}): TestSystem {
  const root = mkdtempSync(join(tmpdir(), "ccc-agent-"));
  const paths = {
    home: join(root, "home", "dev"),
    run: join(root, "run", "ccc"),
    state: join(root, "var", "lib", "ccc"),
    claudeBin: join(root, "home", "dev", ".local", "bin", "claude"),
    agentBin: "/usr/local/bin/ccc-agent",
  };
  mkdirSync(paths.home, { recursive: true });
  mkdirSync(paths.state, { recursive: true });
  // Clones come from bare repos under <root>/github, and git never reads this machine's own config.
  const real = nodeSystem(paths, {
    githubBase: pathToFileURL(join(root, "github")).href,
    env: { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  const calls: string[] = [];
  const sys: TestSystem = {
    ...real,
    root,
    calls,
    stdin: "",
    readStdin: async () => sys.stdin,
    async run(cmd, args, options = {}) {
      const stub = stubs[cmd];
      if (stub) {
        calls.push([cmd, ...args].join(" "));
        return stub(args, options);
      }
      return real.run(cmd, args, options);
    },
    cleanup: () => removeTree(root),
  };
  return sys;
}
