import { setTimeout as delay } from "node:timers/promises";
import type { GhTokenResult, GitHubIdentity } from "../github/github";
import { redactSecrets, type Log } from "../log";
import type {
  AccountSettings,
  CloudProvider,
  PrepareResult,
  SessionVm,
} from "../providers/provider";
import { sessionKeySecret, type Secrets } from "../secrets/secret-store";
import type { Settings } from "../settings/settings";
import { connectSsh } from "../ssh/connection";
import type { Terminal, TerminalSize } from "../ssh/terminal";
import type { Db } from "../store/db";
import {
  deleteSession,
  getSession,
  insertSession,
  listSessions,
  updateSession,
  type SessionPatch,
} from "../store/sessions";
import { getInstallationId, loadSettings } from "../store/settings";
import { VM_USER } from "../vm/custom-data";
import { AgentClient, type UnsavedWork } from "./agent-client";
import { beginClose, chooseClose, type CloseChoice, type CloseResult } from "./close";
import { createSessionRecord, planOpen, runOpen } from "./open";
import { reconcile, type Orphan } from "./reattach";
import { ensureClaude, isStopped, resume } from "./resume";
import { transition } from "./state-machine";
import type { SessionRecord, SessionStep, SessionSummary } from "./types";

export type { SessionSummary } from "./types";

export interface Timing {
  /** How long to keep trying SSH while a VM boots. */
  bootTimeoutMs: number;
  /** How long first-boot setup may take. */
  setupTimeoutMs: number;
  /** How often to read setup's progress. */
  pollMs: number;
  /** How long to keep trying to reach a running VM, after an IP change for example (AC-16). */
  reconnectMs: number;
  /** The pause between SSH attempts. */
  retryMs: number;
}

export const DEFAULT_TIMING: Timing = {
  bootTimeoutMs: 5 * 60_000,
  setupTimeoutMs: 20 * 60_000,
  reconnectMs: 60_000,
  pollMs: 3_000,
  retryMs: 3_000,
};

/** GitHub as the session manager needs it: who the token is, and gh's token. */
export interface GitHubAccess {
  identity(token: string): Promise<GitHubIdentity>;
  cliToken(): Promise<GhTokenResult>;
}

export interface SessionManagerDeps {
  db: Db;
  secrets: Secrets;
  provider: CloudProvider;
  log: Log;
  publicIp: { get(options?: { fresh?: boolean }): Promise<string> };
  github: GitHubAccess;
  /** The agent bundle (out/agent/ccc-agent.mjs) that goes in each VM's custom data. */
  agent: string;
  /** Where closed sessions' transcripts go: <userData>/transcripts. */
  transcriptsDir: string;
  timing?: Partial<Timing>;
}

/** Whether a subscription and region are ready for sessions, after Settings is saved (AC-1). */
export type AccountSetup =
  | { state: "ready" }
  | { state: "needs-admin"; adminCommand: string }
  | { state: "failed"; error: string };

export type SessionErrorReason =
  "not-signed-in" | "settings" | "credentials" | "github" | "not-found" | "not-running";

/** Why the app can't do what was asked, in words for the Developer. */
export class SessionError extends Error {
  constructor(
    message: string,
    readonly reason: SessionErrorReason,
  ) {
    super(message);
    this.name = "SessionError";
  }
}

/** What the steps (open, close, resume) use from the manager. */
export interface SessionContext {
  readonly deps: SessionManagerDeps;
  readonly timing: Timing;
  record(id: string): SessionRecord;
  insert(record: SessionRecord): void;
  /** Saves a change, checking any state change against the lifecycle, and tells the listeners. */
  update(id: string, patch: SessionPatch): SessionRecord;
  /** Checks the cloud CLI's sign-in now, and remembers who it is. */
  signIn(): Promise<string>;
  account(where: { subscriptionId: string; region: string }): Promise<AccountSettings>;
  /** The region's network, the SSH rule for this computer's IP and the self-stop role. */
  prepare(account: AccountSettings): Promise<void>;
  /** Points the SSH rule at this computer's current IP, if it isn't already (AC-16). */
  allowCurrentIp(account: AccountSettings, fresh: boolean): Promise<void>;
  setEndpoint(id: string, vm: SessionVm): void;
  /** The session's SSH connection, opened if needed, trying for up to `waitMs`. */
  connect(id: string, signal: AbortSignal, waitMs: number): Promise<AgentClient>;
  disconnect(id: string): void;
  /** Marks a start failed at `step`, then deletes what was created for it (AC-15). */
  fail(id: string, step: SessionStep, error: unknown): Promise<void>;
  /** Runs work for the session in the background; a failure is logged. */
  background(id: string, task: () => Promise<void>): void;
  /** Stops the session's background work and waits for it to end. */
  stopRun(id: string): Promise<void>;
  /** Ends when the app shuts down. */
  signal(id: string): AbortSignal;
  /** What closing found unsaved, kept while the dialog is open. */
  work(id: string): UnsavedWork | null;
  /** Clearing the work also ends `pushing`. */
  setWork(id: string, work: UnsavedWork | null): void;
  /** Whether the wip push runs: the dialog stays open, showing it, until the work is cleared. */
  pushing(id: string): boolean;
  setPushing(id: string): void;
  /** Whether the last close couldn't reach the VM, so "Delete without saving" is allowed. */
  unreachable(id: string): boolean;
  setUnreachable(id: string, unreachable: boolean): void;
  /** Whether the last close couldn't save the transcript, so "Delete without saving" is allowed. */
  saveFailed(id: string): boolean;
  setSaveFailed(id: string, failed: boolean): void;
  /** A stopped session's VM is shut down but still allocated, so Azure still bills it (T41). */
  setStillBilled(id: string, billed: boolean): void;
  /** The last close couldn't check the work on a VM it reached (T44). */
  checkFailed(id: string): boolean;
  setCheckFailed(id: string, failed: boolean): void;
  /** Forgets the session: its record and key. Its tab closes. */
  remove(id: string): void;
  /** Values that must never reach SQLite, the log or the screen. */
  addSecrets(values: string[]): void;
  redact(text: string): string;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

/** What the manager holds for a session while the app runs. */
interface Live {
  abort: AbortController;
  /** The latest background work. */
  run?: Promise<void>;
  endpoint?: { host: string; port: number };
  agent?: AgentClient;
  terminal?: Terminal;
  /** The attached window's output and size, so a dropped connection reattaches by itself. */
  onData?: (data: string) => void;
  size?: TerminalSize;
  work?: UnsavedWork;
  /** The wip push the close dialog chose is running (AC-10). */
  pushing?: true;
  unreachable?: boolean;
  saveFailed?: true;
  stillBilled?: true;
  checkFailed?: true;
  /** How many errors were set on the session while the app runs (T45). */
  errorSeq?: number;
}

function orphanSummary({ vm, error }: Orphan): SessionSummary {
  return {
    id: vm.sessionId,
    name: vm.name,
    repo: "",
    state: isStopped(vm.powerState) ? "stopped" : "running",
    step: null,
    error:
      error ??
      "This computer has no record of this session, so its work can't be checked. Closing the tab deletes its VM.",
    errorSeq: 0,
    work: null,
    pushing: false,
    leftover: false,
    saveFailed: false,
    stillBilled: vm.powerState === "off",
    checkFailed: false,
    orphan: true,
    claudeAuth: null,
  };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs each session through the lifecycle in docs/design.md: open, attach, close, reattach and
 * resume. It holds no secrets beyond what a step needs while it runs.
 */
export class SessionManager {
  readonly timing: Timing;
  private readonly ctx: SessionContext;
  private readonly listeners = new Set<(session: SessionSummary) => void>();
  private readonly live = new Map<string, Live>();
  private readonly runs = new Set<Promise<void>>();
  /** The IP each account's SSH rule allows, as this run of the app last set it. */
  private readonly allowedIp = new Map<string, string>();
  /** Accounts prepareAccount has run for in this run of the app. */
  private readonly prepared = new Set<string>();
  private orphans = new Map<string, Orphan>();
  private readonly secretValues = new Set<string>();
  private ownerId: string | undefined;

  constructor(private readonly deps: SessionManagerDeps) {
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.ctx = this.makeContext();
  }

  settings(): Settings {
    return loadSettings(this.deps.db);
  }

  list(): SessionSummary[] {
    const sessions = listSessions(this.deps.db).map((r) => this.summarize(r));
    return [...sessions, ...[...this.orphans.values()].map(orphanSummary)];
  }

  get(id: string): SessionSummary | undefined {
    const record = getSession(this.deps.db, id);
    if (record) return this.summarize(record);
    const orphan = this.orphans.get(id);
    return orphan && orphanSummary(orphan);
  }

  /**
   * At startup: finishes sessions an earlier run left half done, marks stopped VMs, and finds this
   * installation's VMs with no record here (AC-12, AC-13, AC-15).
   */
  async start(): Promise<void> {
    const orphans = await reconcile(this.ctx);
    this.orphans = new Map(orphans.map((o) => [o.vm.sessionId, o]));
    for (const orphan of orphans) {
      for (const listener of this.listeners) listener(orphanSummary(orphan));
    }
  }

  /**
   * Settings was saved: makes the region's network, points the SSH rule at this computer and
   * creates the self-stop role, or gives the command an admin runs to create it (AC-1).
   */
  async prepare(where: { subscriptionId: string; region: string }): Promise<AccountSetup> {
    try {
      await this.ctx.signIn();
      const result = await this.runPrepare(await this.ctx.account(where));
      return result.ok
        ? { state: "ready" }
        : { state: "needs-admin", adminCommand: result.adminCommand };
    } catch (err) {
      return { state: "failed", error: this.ctx.redact(messageOf(err)) };
    }
  }

  private async runPrepare(account: AccountSettings): Promise<PrepareResult> {
    const ip = await this.deps.publicIp.get();
    const result = await this.deps.provider.prepareAccount(account, ip);
    if (result.ok) {
      const key = `${account.subscriptionId}/${account.region}`;
      this.prepared.add(key);
      this.allowedIp.set(key, ip);
    }
    return result;
  }

  /** Starts a stopped session again (AC-14). */
  resume(id: string): Promise<{ ok: true }> {
    return resume(this.ctx, id);
  }

  /** Called on every change to any session. Returns the function that stops listening. */
  onChanged(listener: (session: SessionSummary) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Starts a session on a new VM. What it needs (sign-in, settings, credentials) is checked first,
   * and a SessionError says what's missing. The rest runs in the background and reports each step
   * through onChanged (AC-4).
   */
  async open(repo: string): Promise<{ sessionId: string }> {
    const plan = await planOpen(this.ctx, repo);
    const session = createSessionRecord(this.ctx, plan);
    const signal = this.ctx.signal(session.id);
    this.ctx.background(session.id, () => runOpen(this.ctx, session, plan, signal));
    return { sessionId: session.id };
  }

  /**
   * Closes a session: unsaved work comes back for the dialog, and nothing is deleted. Otherwise
   * the transcript is saved and everything is deleted, in the background (AC-9, AC-11).
   */
  async close(id: string): Promise<CloseResult> {
    const orphan = this.orphans.get(id);
    if (orphan) {
      this.ctx.background(id, () => this.deleteOrphan(orphan));
      return { closing: true };
    }
    return beginClose(this.ctx, id);
  }

  /** Deleting is all an orphan's tab can do; the renderer confirms first. */
  private async deleteOrphan(orphan: Orphan): Promise<void> {
    const id = orphan.vm.sessionId;
    try {
      await this.deps.provider.deleteSessionVm(orphan.account, id);
    } catch (err) {
      const why = this.ctx.redact(messageOf(err));
      this.deps.log.error(`Orphan VM ${id}: delete failed`, why);
      // The tab says why, and closing it again tries again.
      orphan.error = `The app couldn't delete this VM: ${why}. Close the tab to try again.`;
      for (const listener of this.listeners) listener(orphanSummary(orphan));
      return;
    }
    this.orphans.delete(id);
    this.live.delete(id);
    const gone = { ...orphanSummary(orphan), state: "deleted" as const };
    for (const listener of this.listeners) listener(gone);
  }

  /** "Push to a wip branch", "Discard changes" or "Keep running" (AC-10). */
  closeChoice(id: string, choice: CloseChoice): Promise<{ ok: true } | { error: string }> {
    return chooseClose(this.ctx, id, choice);
  }

  /**
   * Shows Claude Code's terminal: tmux's current screen, then everything new. Claude Code is
   * started again with --continue if it stopped (AC-12). If the connection drops, it reattaches
   * by itself (AC-16).
   */
  async attach(id: string, size: TerminalSize, onData: (data: string) => void): Promise<void> {
    if (this.orphans.has(id)) {
      throw new SessionError(
        "This computer has no record of this session, so it can't connect to it.",
        "not-running",
      );
    }
    const record = this.ctx.record(id);
    if (record.state !== "running") {
      throw new SessionError(`The session is ${record.state}, not running.`, "not-running");
    }
    this.detach(id);
    const live = this.liveFor(id);
    live.onData = onData;
    live.size = size;
    await this.openTerminal(id, live);
  }

  private async openTerminal(id: string, live: Live): Promise<void> {
    const { onData, size } = live;
    if (!onData || !size) return;
    let agent: AgentClient;
    try {
      agent = await this.ctx.connect(id, live.abort.signal, this.timing.reconnectMs);
    } catch (err) {
      await this.checkStopped(id);
      throw err;
    }
    await ensureClaude(this.ctx, id, agent);
    const terminal = await agent.connection.openTerminal("tmux attach-session -t claude", size);
    // Detached or attached again meanwhile.
    if (live.onData !== onData) {
      terminal.close();
      return;
    }
    live.terminal?.close();
    live.terminal = terminal;
    terminal.onData(onData);
    terminal.onExit(() => {
      // Detaching or attaching again replaced it first: nothing ended.
      if (live.terminal !== terminal) return;
      live.terminal = undefined;
      void this.terminalEnded(id, live);
    });
  }

  /** Marks the session stopped if its VM is, and says so with a "not-running" SessionError. */
  private async checkStopped(id: string): Promise<void> {
    const record = this.ctx.record(id);
    const vm = await this.deps.provider.getSessionVm(await this.ctx.account(record), id);
    if (vm && !isStopped(vm.powerState)) return;
    if (vm) this.ctx.setStillBilled(id, vm.powerState === "off");
    this.ctx.disconnect(id);
    const live = this.live.get(id);
    if (live) delete live.endpoint;
    if (!vm) {
      this.deps.log.warn(`Session ${record.name} (${id}): its VM no longer exists`);
      throw new SessionError("The session's VM no longer exists.", "not-found");
    }
    if (record.state === "running") this.ctx.update(id, { state: "stopped" });
    throw new SessionError("The session's VM is stopped.", "not-running");
  }

  /**
   * The terminal ended. If Claude Code exited, that's a close (AC-9). A dropped connection, or a
   * VM shutting down (which ends Claude Code too), isn't.
   */
  private async terminalEnded(id: string, live: Live): Promise<void> {
    const agent = live.agent;
    if (getSession(this.deps.db, id)?.state !== "running" || !agent || agent.connection.isClosed)
      return;
    try {
      if ((await agent.status()).claudeRunning) return;
      await this.checkStopped(id);
      await this.close(id);
    } catch (err) {
      if (err instanceof SessionError) return;
      this.deps.log.warn(
        `Session ${id}: after Claude Code's terminal ended`,
        this.ctx.redact(messageOf(err)),
      );
    }
  }

  /** The connection dropped by itself. If a window was attached, reattach (AC-16). */
  private connectionLost(id: string, live: Live): void {
    if (live.abort.signal.aborted || !live.onData) return;
    if (getSession(this.deps.db, id)?.state !== "running") return;
    this.ctx.background(id, async () => {
      try {
        await this.checkStopped(id);
        await this.openTerminal(id, live);
      } catch (err) {
        if (err instanceof SessionError) return;
        this.ctx.update(id, {
          error: `The app lost the connection to the VM: ${this.ctx.redact(messageOf(err))}. Select the tab to try again.`,
        });
      }
    });
  }

  input(id: string, data: string): void {
    this.live.get(id)?.terminal?.write(data);
  }

  resize(id: string, size: TerminalSize): void {
    this.live.get(id)?.terminal?.resize(size.cols, size.rows);
  }

  /** Closes the terminal. Claude Code keeps running in tmux. */
  detach(id: string): void {
    const live = this.live.get(id);
    if (!live) return;
    const terminal = live.terminal;
    live.terminal = undefined;
    live.onData = undefined;
    live.size = undefined;
    terminal?.close();
  }

  /** Stops background work and closes every connection. The sessions keep running. */
  async shutdown(): Promise<void> {
    for (const live of this.live.values()) {
      live.abort.abort();
      const { terminal, agent } = live;
      live.terminal = undefined;
      live.agent = undefined;
      terminal?.close();
      agent?.connection.close();
    }
    await Promise.allSettled([...this.runs]);
    this.live.clear();
  }

  private liveFor(id: string): Live {
    let live = this.live.get(id);
    if (!live) {
      live = { abort: new AbortController() };
      this.live.set(id, live);
    }
    return live;
  }

  private summarize(record: SessionRecord): SessionSummary {
    const { id, name, repo, state, step, error } = record;
    const live = this.live.get(id);
    const work = live?.work ?? null;
    const pushing = !!live?.pushing;
    // A failed session keeps its key until its VM is deleted (reattach.ts retries with it).
    const leftover = state === "failed" && this.deps.secrets.has(sessionKeySecret(id));
    const saveFailed = !!live?.saveFailed;
    const stillBilled = state === "stopped" && !!live?.stillBilled;
    const checkFailed = !!live?.checkFailed;
    return {
      id,
      name,
      repo,
      state,
      step,
      error,
      errorSeq: live?.errorSeq ?? 0,
      work,
      pushing,
      leftover,
      saveFailed,
      stillBilled,
      checkFailed,
      orphan: false,
      claudeAuth: record.claudeAuth,
    };
  }

  private emit(record: SessionRecord): void {
    const summary = this.summarize(record);
    for (const listener of this.listeners) listener(summary);
  }

  private makeContext(): SessionContext {
    const { db, secrets, provider, log } = this.deps;
    const ctx: SessionContext = {
      deps: this.deps,
      timing: this.timing,
      record: (id) => {
        const record = getSession(db, id);
        if (!record) throw new SessionError("There's no such session.", "not-found");
        return record;
      },
      insert: (record) => {
        insertSession(db, record);
        this.emit(record);
      },
      update: (id, patch) => {
        const current = ctx.record(id);
        if (patch.state && patch.state !== current.state) transition(current.state, patch.state);
        // Each error set is a new occurrence, even with the same text as the last (T45).
        if (patch.error) {
          const live = this.liveFor(id);
          live.errorSeq = (live.errorSeq ?? 0) + 1;
        }
        updateSession(db, id, patch);
        const next = ctx.record(id);
        this.emit(next);
        return next;
      },
      signIn: async () => {
        const status = await provider.checkSignIn();
        if (!status.signedIn) throw new SessionError(status.help, "not-signed-in");
        this.ownerId = status.account.objectId;
        return this.ownerId;
      },
      account: async ({ subscriptionId, region }) => ({
        subscriptionId,
        region,
        installId: getInstallationId(db),
        ownerId: this.ownerId ?? (await ctx.signIn()),
      }),
      prepare: async (account) => {
        const key = `${account.subscriptionId}/${account.region}`;
        if (this.prepared.has(key)) return ctx.allowCurrentIp(account, false);
        const result = await this.runPrepare(account);
        if (!result.ok) {
          throw new Error(
            "Azure didn't allow creating the role that lets a session's VM stop itself. " +
              `An admin can create it once with this command, then try again:\n${result.adminCommand}`,
          );
        }
      },
      allowCurrentIp: async (account, fresh) => {
        const key = `${account.subscriptionId}/${account.region}`;
        const ip = await this.deps.publicIp.get({ fresh });
        if (this.allowedIp.get(key) === ip) return;
        await provider.allowSshFrom(account, ip);
        this.allowedIp.set(key, ip);
        log.info(`Pointed the SSH rule in ${account.region} at this computer's current IP`);
      },
      setEndpoint: (id, vm) => {
        if (vm.publicIp) this.liveFor(id).endpoint = { host: vm.publicIp, port: vm.sshPort ?? 22 };
      },
      connect: async (id, signal, waitMs) => {
        const live = this.liveFor(id);
        if (live.agent && !live.agent.connection.isClosed) return live.agent;
        const record = ctx.record(id);
        const privateKey = secrets.get(sessionKeySecret(id));
        if (!privateKey) throw new Error("This computer has no key for the session.");
        const account = await ctx.account(record);
        await ctx.allowCurrentIp(account, false);
        const deadline = Date.now() + waitMs;
        let checkedAgain = false;
        for (;;) {
          signal.throwIfAborted();
          try {
            if (!live.endpoint) {
              const vm = await provider.getSessionVm(account, id);
              if (!vm?.publicIp) throw new Error("The session's VM has no public IP address.");
              ctx.setEndpoint(id, vm);
            }
            const { host, port } = live.endpoint!;
            const connection = await connectSsh({
              host,
              port,
              username: VM_USER,
              privateKey,
              hostKey: record.hostKeyPublic,
            });
            const agent = new AgentClient(connection);
            live.agent = agent;
            connection.onClose(() => {
              // Closed on purpose: the app let go of it first.
              if (live.agent !== agent) return;
              live.agent = undefined;
              this.connectionLost(id, live);
            });
            return agent;
          } catch (err) {
            // While a VM boots, sshd may refuse, time out or still have the image's host key.
            if (Date.now() >= deadline) throw err;
            // The IP may have changed within the lookup's cache: look again, once.
            if (!checkedAgain) {
              checkedAgain = true;
              await ctx.allowCurrentIp(account, true).catch(() => undefined);
            }
            await ctx.sleep(this.timing.retryMs, signal);
          }
        }
      },
      disconnect: (id) => {
        const live = this.live.get(id);
        if (!live) return;
        const { terminal, agent } = live;
        live.terminal = undefined;
        live.agent = undefined;
        terminal?.close();
        agent?.connection.close();
      },
      fail: async (id, step, error) => {
        if (!getSession(db, id)) return;
        const reason = ctx.redact(messageOf(error)).slice(0, 4000);
        ctx.disconnect(id);
        const record = ctx.update(id, { state: "failed", step, error: reason });
        log.warn(`Session ${record.name} failed at ${step}: ${reason}`);
        try {
          await provider.deleteSessionVm(await ctx.account(record), id);
          secrets.delete(sessionKeySecret(id));
        } catch (err) {
          const why = ctx.redact(messageOf(err));
          log.error(`Session ${record.name}: deleting after the failure failed`, why);
          ctx.update(id, {
            error: `${reason}\n\nThe app couldn't delete its VM (${why}). It tries again when it next starts.`,
          });
        }
      },
      background: (id, task) => {
        const live = this.liveFor(id);
        const run: Promise<void> = task()
          .catch((err: unknown) =>
            log.error(`Session ${id}: background work failed`, ctx.redact(messageOf(err))),
          )
          .finally(() => {
            this.runs.delete(run);
            if (live.run === run) live.run = undefined;
          });
        live.run = run;
        this.runs.add(run);
      },
      stopRun: async (id) => {
        const live = this.live.get(id);
        if (!live) return;
        live.abort.abort();
        await live.run;
        live.abort = new AbortController();
      },
      signal: (id) => this.liveFor(id).abort.signal,
      work: (id) => this.live.get(id)?.work ?? null,
      unreachable: (id) => this.live.get(id)?.unreachable ?? false,
      setUnreachable: (id, unreachable) => {
        if (unreachable) this.liveFor(id).unreachable = true;
        else if (this.live.has(id)) delete this.liveFor(id).unreachable;
      },
      setStillBilled: (id, billed) => {
        if (billed) this.liveFor(id).stillBilled = true;
        else if (this.live.has(id)) delete this.liveFor(id).stillBilled;
      },
      checkFailed: (id) => !!this.live.get(id)?.checkFailed,
      setCheckFailed: (id, failed) => {
        if (failed) this.liveFor(id).checkFailed = true;
        else if (this.live.has(id)) delete this.liveFor(id).checkFailed;
      },
      saveFailed: (id) => !!this.live.get(id)?.saveFailed,
      setSaveFailed: (id, failed) => {
        if (failed) this.liveFor(id).saveFailed = true;
        else if (this.live.has(id)) delete this.liveFor(id).saveFailed;
      },
      setWork: (id, work) => {
        const live = this.liveFor(id);
        if (work) live.work = work;
        else {
          delete live.work;
          delete live.pushing;
        }
        this.emit(ctx.record(id));
      },
      pushing: (id) => !!this.live.get(id)?.pushing,
      setPushing: (id) => {
        this.liveFor(id).pushing = true;
        this.emit(ctx.record(id));
      },
      remove: (id) => {
        const record = ctx.record(id);
        ctx.disconnect(id);
        secrets.delete(sessionKeySecret(id));
        deleteSession(db, id);
        this.live.delete(id);
        const summary = {
          ...this.summarize(record),
          state: "deleted" as const,
          work: null,
          pushing: false,
          leftover: false,
          saveFailed: false,
          stillBilled: false,
          checkFailed: false,
        };
        for (const listener of this.listeners) listener(summary);
      },
      addSecrets: (values) => {
        for (const value of values) {
          this.secretValues.add(value);
          log.addSecret(value);
        }
      },
      redact: (text) => redactSecrets(text, this.secretValues),
      sleep: (ms, signal) => delay(ms, undefined, { signal }),
    };
    return ctx;
  }
}
