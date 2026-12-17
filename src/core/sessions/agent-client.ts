import { z } from "zod";
import { parseSetupStatus, type SetupStatus } from "../../agent/status";
import type { SshConnection } from "../ssh/connection";
import type { ClaudeAuth } from "../settings/claude-auth";

/** What the app asks the VM's agent to do, and the answers, which are checked: the VM is untrusted. */

const ok = z.object({ ok: z.literal(true) });
const failure = z.object({ ok: z.literal(false), error: z.string() });

const statusSchema = z.object({
  ok: z.literal(true),
  setup: z.object({
    steps: z.array(
      z.object({ name: z.string().max(100), state: z.enum(["running", "ok", "failed"]) }),
    ),
    done: z.boolean(),
    failed: z.string().max(100).optional(),
  }),
  configured: z.boolean(),
  cloned: z.boolean(),
  claudeRunning: z.boolean(),
});
export type AgentStatus = z.infer<typeof statusSchema>;

const cloneSchema = z.object({ ok: z.literal(true), cloned: z.boolean() });
const startSchema = z.object({ ok: z.literal(true), started: z.boolean() });

const line = (max: number) => z.string().max(max);
const workSchema = z.object({
  ok: z.literal(true),
  branch: line(255).nullable(),
  clean: z.boolean(),
  changed: z.array(z.object({ path: line(4096), status: line(4) })).max(200),
  changedTotal: z.number().int().nonnegative(),
  unpushed: z.array(
    z.object({
      branch: line(255),
      count: z.number().int().nonnegative(),
      commits: z.array(z.object({ sha: line(64), subject: line(1000) })).max(20),
    }),
  ),
  stashes: z.array(z.object({ index: z.number().int().nonnegative(), subject: line(1000) })),
});
/** Everything closing a session would lose (AC-9). */
export type UnsavedWork = Omit<z.infer<typeof workSchema>, "ok">;

const pushSchema = z.object({
  ok: z.literal(true),
  pushed: z.array(z.object({ from: line(300), to: line(300), commit: line(64) })),
});
export type WipPushResult = z.infer<typeof pushSchema>["pushed"];

/** What `write-secrets` takes on stdin. */
export interface VmSecrets {
  /** None for a session that signs in with a Claude subscription (spec 0002 AC-3). */
  anthropicApiKey?: string;
  githubToken: string;
  env: Record<string, string>;
}

/** What `configure-claude` takes on stdin. No secrets. */
export interface VmSessionInfo {
  repo: string;
  sessionName: string;
  gitName: string;
  gitEmail: string;
  idleMinutes: number;
  /** How Claude Code signs in: no apiKeyHelper for "subscription" (spec 0002). */
  claudeAuth: ClaudeAuth;
}

/** An agent command that failed, with the agent's own message. */
export class AgentError extends Error {
  constructor(
    readonly command: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentError";
  }
}

const SETUP_STATUS_FILE = "/var/lib/ccc/setup-status";
const SETUP_LOG_FILE = "/var/log/ccc-setup.log";

export class AgentClient {
  constructor(readonly connection: SshConnection) {}

  private async call<T>(schema: z.ZodType<T>, command: string, stdin?: string): Promise<T> {
    const result = await this.connection.exec(`ccc-agent ${command}`, stdin, 1024 * 1024);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      parsed = undefined;
    }
    if (result.code !== 0) {
      const message =
        failure.safeParse(parsed).data?.error ??
        (result.stderr.trim() || result.stdout.trim() || `it ended with code ${result.code}`);
      throw new AgentError(command, message.slice(0, 2000));
    }
    const valid = schema.safeParse(parsed);
    if (!valid.success)
      throw new AgentError(command, `The VM's answer to ${command} wasn't what the app expected`);
    return valid.data;
  }

  /** Setup's progress, read straight from its file: the agent needs Node, which setup installs. */
  async setupStatus(): Promise<SetupStatus | undefined> {
    const result = await this.connection.exec(`cat ${SETUP_STATUS_FILE}`, undefined, 64 * 1024);
    return result.code === 0 ? parseSetupStatus(result.stdout) : undefined;
  }

  /** The end of setup's log, for a failure message. */
  async setupLogTail(lines = 20): Promise<string> {
    const result = await this.connection.exec(
      `tail -n ${lines} ${SETUP_LOG_FILE}`,
      undefined,
      64 * 1024,
    );
    return result.code === 0 ? result.stdout.trim() : "";
  }

  status(): Promise<AgentStatus> {
    return this.call(statusSchema, "status");
  }

  /** The secrets go on stdin, into the VM's memory-only storage. */
  async writeSecrets(secrets: VmSecrets): Promise<void> {
    await this.call(ok, "write-secrets", JSON.stringify(secrets));
  }

  async configureClaude(info: VmSessionInfo): Promise<void> {
    await this.call(ok, "configure-claude", JSON.stringify(info));
  }

  clone(): Promise<{ cloned: boolean }> {
    return this.call(cloneSchema, "clone");
  }

  startClaude(resume: boolean): Promise<{ started: boolean }> {
    return this.call(startSchema, resume ? "start-claude --continue" : "start-claude");
  }

  async work(): Promise<UnsavedWork> {
    const { changed, changedTotal, branch, clean, unpushed, stashes } = await this.call(
      workSchema,
      "work",
    );
    return { branch, clean, changed, changedTotal, unpushed, stashes };
  }

  async pushWip(): Promise<WipPushResult> {
    return (await this.call(pushSchema, "push-wip")).pushed;
  }
}
