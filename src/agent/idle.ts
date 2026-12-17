import { join } from "node:path";
import { claudeRunning } from "./claude";
import { isRecord, readJson, writeFileAtomic } from "./files";
import { loadSession } from "./session";
import type { System } from "./system";

const MINUTE = 60_000;
/** The limit for a VM whose session was never configured: the app's default. */
const DEFAULT_LIMIT_MINUTES = 120;
/** A busy machine (a build, tests) isn't idle. */
const MAX_IDLE_LOAD = 0.5;
/** After asking Azure to stop, don't ask again for this long. */
const STOP_RETRY_MS = 10 * MINUTE;

const IMDS = "http://169.254.169.254/metadata";
const ARM = "https://management.azure.com";
const VM_ID =
  /^\/subscriptions\/[0-9a-f-]+\/resourceGroups\/[\w.()-]+\/providers\/Microsoft\.Compute\/virtualMachines\/[\w.-]+$/i;

/** What the Claude Code hooks record. */
interface ClaudeState {
  state: "working" | "waiting";
  at: number;
}

/** What the idle check remembers between runs. */
interface IdleState {
  /** The first check. */
  startedAt: number;
  /** The last check that saw an SSH connection. */
  lastSshAt: number;
  /** The last check that saw Claude Code's tmux session. */
  claudeSeenAt?: number;
  /** When this VM last asked Azure to deallocate it. */
  stoppingAt?: number;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function claudeFile(sys: System) {
  return join(sys.paths.state, "claude-state.json");
}

function idleFile(sys: System) {
  return join(sys.paths.state, "idle.json");
}

/**
 * `hook prompt|stop`: Claude Code's UserPromptSubmit hook, then its Stop hook, or Interrupt or
 * StopFailure for a turn the Developer interrupted or that ended on an API error.
 */
export function recordHook(sys: System, event: string | undefined): void {
  if (event !== "prompt" && event !== "stop") return;
  const state: ClaudeState = { state: event === "prompt" ? "working" : "waiting", at: sys.now() };
  writeFileAtomic(claudeFile(sys), JSON.stringify(state));
}

function readClaudeState(sys: System): ClaudeState | undefined {
  const raw = readJson(claudeFile(sys));
  if (!isRecord(raw) || !num(raw.at)) return undefined;
  if (raw.state !== "working" && raw.state !== "waiting") return undefined;
  return { state: raw.state, at: raw.at };
}

function readIdleState(sys: System, now: number): IdleState {
  const raw = readJson(idleFile(sys));
  if (isRecord(raw) && num(raw.startedAt) && num(raw.lastSshAt)) {
    return {
      startedAt: raw.startedAt,
      lastSshAt: raw.lastSshAt,
      claudeSeenAt: num(raw.claudeSeenAt) ? raw.claudeSeenAt : undefined,
      stoppingAt: num(raw.stoppingAt) ? raw.stoppingAt : undefined,
    };
  }
  return { startedAt: now, lastSshAt: now };
}

async function getJson(
  sys: System,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await sys.fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${url.split("?")[0]} answered HTTP ${response.status}`);
  return response.json();
}

/** Asks Azure to deallocate this VM, as the VM's own identity (the self-stop role, on this VM only). */
export async function deallocateSelf(sys: System): Promise<void> {
  const instance = await getJson(sys, `${IMDS}/instance?api-version=2021-02-01`, {
    Metadata: "true",
  });
  const resourceId =
    isRecord(instance) && isRecord(instance.compute) ? instance.compute.resourceId : undefined;
  if (typeof resourceId !== "string" || !VM_ID.test(resourceId)) {
    throw new Error("IMDS didn't give this VM's resource ID");
  }
  const resource = encodeURIComponent(`${ARM}/`);
  const token = await getJson(
    sys,
    `${IMDS}/identity/oauth2/token?api-version=2018-02-01&resource=${resource}`,
    { Metadata: "true" },
  );
  const accessToken = isRecord(token) ? token.access_token : undefined;
  if (typeof accessToken !== "string") throw new Error("IMDS didn't give a token");
  const response = await sys.fetch(`${ARM}${resourceId}/deallocate?api-version=2024-07-01`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(`Deallocating this VM failed (HTTP ${response.status}): ${body}`);
  }
}

export interface IdleReport {
  ok: true;
  idle: boolean;
  stopping: boolean;
  /** Minutes each condition has held, counted from the last boot at most. */
  minutesWithoutSsh: number;
  minutesClaudeWaiting: number | null;
  load15: number;
  limitMinutes: number;
}

/**
 * `idle-check`, run by a systemd timer every 2 minutes. The VM is idle when, for the session's
 * limit, no SSH connection has been open and Claude Code has been waiting since its last turn
 * ended, and the 15-minute load is under 0.5. Then it deallocates itself. Time is counted from the
 * last boot at most, so a VM that was just started always gets the whole limit.
 */
export async function idleCheck(sys: System): Promise<IdleReport> {
  // A VM the app never finished configuring (it crashed while starting one) still stops.
  const limitMinutes = loadSession(sys)?.idleMinutes ?? DEFAULT_LIMIT_MINUTES;
  const now = sys.now();
  const bootAt = now - sys.uptimeSeconds() * 1000;
  const state = readIdleState(sys, now);

  if (sys.sshConnections() > 0) state.lastSshAt = now;
  const running = await claudeRunning(sys);
  if (running) state.claudeSeenAt = now;
  const claude = readClaudeState(sys);

  // When Claude Code started waiting: null while it works on a prompt.
  let waitingSince: number | null;
  if (running) waitingSince = claude?.state === "working" ? null : (claude?.at ?? state.startedAt);
  else waitingSince = state.claudeSeenAt ?? state.startedAt;

  const minutesSince = (t: number) => (now - Math.max(t, bootAt)) / MINUTE;
  const minutesWithoutSsh = minutesSince(state.lastSshAt);
  const minutesClaudeWaiting = waitingSince === null ? null : minutesSince(waitingSince);
  const load15 = sys.loadAverage()[2] ?? 0;
  const idle =
    minutesWithoutSsh >= limitMinutes &&
    minutesClaudeWaiting !== null &&
    minutesClaudeWaiting >= limitMinutes &&
    load15 < MAX_IDLE_LOAD;

  let stopping = false;
  try {
    if (idle) {
      const askedRecently =
        state.stoppingAt !== undefined &&
        state.stoppingAt > bootAt &&
        now - state.stoppingAt < STOP_RETRY_MS;
      if (!askedRecently) {
        await deallocateSelf(sys);
        state.stoppingAt = now;
      }
      stopping = true;
    }
  } finally {
    writeFileAtomic(idleFile(sys), JSON.stringify(state));
  }
  return {
    ok: true,
    idle,
    stopping,
    minutesWithoutSsh: Math.floor(minutesWithoutSsh),
    minutesClaudeWaiting: minutesClaudeWaiting === null ? null : Math.floor(minutesClaudeWaiting),
    load15,
    limitMinutes,
  };
}
