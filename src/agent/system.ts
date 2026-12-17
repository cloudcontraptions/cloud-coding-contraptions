import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadavg, uptime } from "node:os";

/** Where things are on a session VM. Tests point these into a temp folder. */
export interface AgentPaths {
  /** The session user's home folder. */
  home: string;
  /** Memory-only storage for secrets (tmpfs). */
  run: string;
  /** The agent's state: the session file, setup status, idle markers. */
  state: string;
  claudeBin: string;
  agentBin: string;
}

export const VM_PATHS: AgentPaths = {
  home: "/home/dev",
  run: "/run/ccc",
  state: "/var/lib/ccc",
  claudeBin: "/home/dev/.local/bin/claude",
  agentBin: "/usr/local/bin/ccc-agent",
};

export interface RunOptions {
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Everything the agent does to the machine goes through this, so tests and the fake VM can run it. */
export interface System {
  paths: AgentPaths;
  /** "https://github.com" on a VM. */
  githubBase: string;
  /** The environment commands start with. */
  env: Record<string, string | undefined>;
  run(cmd: string, args: string[], options?: RunOptions): Promise<RunResult>;
  /** Starts a program on this terminal and waits for it to end. */
  runAttached(
    cmd: string,
    args: string[],
    options: { cwd: string; env: Record<string, string | undefined> },
  ): Promise<number>;
  readStdin(): Promise<string>;
  /** Milliseconds since the epoch. */
  now(): number;
  /** The 1-, 5- and 15-minute load averages. */
  loadAverage(): number[];
  uptimeSeconds(): number;
  /** Established inbound SSH connections. */
  sshConnections(): number;
  fetch: typeof fetch;
}

/** Counts established TCP connections to local port 22 in a /proc/net/tcp or tcp6 table. */
export function parseSshConnections(table: string): number {
  let count = 0;
  for (const line of table.split("\n").slice(1)) {
    const [, local, , state] = line.trim().split(/\s+/);
    if (local?.endsWith(":0016") && state === "01") count++;
  }
  return count;
}

export function countSshConnections(): number {
  let count = 0;
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    try {
      count += parseSshConnections(readFileSync(file, "utf8"));
    } catch {
      // Not on Linux, or no IPv6.
    }
  }
  return count;
}

export function nodeSystem(
  paths: AgentPaths = VM_PATHS,
  options: { githubBase?: string; env?: Record<string, string> } = {},
): System {
  const env = { ...process.env, ...options.env, HOME: paths.home };
  return {
    paths,
    githubBase: options.githubBase ?? "https://github.com",
    env,
    run(cmd, args, runOptions = {}) {
      return new Promise((resolve) => {
        const child = spawn(cmd, args, {
          cwd: runOptions.cwd,
          env: { ...env, ...runOptions.env },
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
        child.on("error", (err) => resolve({ code: 127, stdout, stderr: err.message }));
        child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
        child.stdin.end(runOptions.stdin);
      });
    },
    runAttached(cmd, args, attached) {
      return new Promise((resolve) => {
        const child = spawn(cmd, args, { cwd: attached.cwd, env: attached.env, stdio: "inherit" });
        child.on("error", () => resolve(127));
        child.on("close", (code) => resolve(code ?? 1));
      });
    },
    now: () => Date.now(),
    loadAverage: () => loadavg(),
    uptimeSeconds: () => uptime(),
    sshConnections: countSshConnections,
    fetch: (input, init) => globalThis.fetch(input, init),
    async readStdin() {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}
