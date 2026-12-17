import type { VmPowerState } from "../providers/provider";
import { loadSettings } from "../store/settings";
import type { AgentClient, VmSecrets } from "./agent-client";
import { vmSecrets } from "./open";
import { messageOf, SessionError, type SessionContext } from "./session-manager";

/**
 * A VM that is stopped or on its way there. A deallocated one is no longer billed for compute; one
 * shut down but still allocated (`off`) is, and its tab says so (T41).
 */
export function isStopped(state: VmPowerState): boolean {
  return state === "stopped" || state === "stopping" || state === "off";
}

/**
 * Starts Claude Code again with `--continue` when it isn't running: after the VM restarted, or
 * when it exited and the Developer chose "Keep running". The secrets are written again first,
 * because a stopped VM loses its memory-only storage (AC-12, AC-14).
 */
export async function ensureClaude(
  ctx: SessionContext,
  id: string,
  agent: AgentClient,
): Promise<void> {
  const status = await agent.status();
  if (status.claudeRunning) return;
  await agent.writeSecrets(await sessionSecrets(ctx, id));
  await agent.startClaude(true);
}

/** The secrets for a session that already opened: the way it signs in is its own (spec 0002 AC-9). */
export function sessionSecrets(ctx: SessionContext, id: string): Promise<VmSecrets> {
  return vmSecrets(ctx, loadSettings(ctx.deps.db), ctx.record(id).claudeAuth);
}

/** Starts a stopped session's VM and connects to it, waiting while it boots. */
export async function startVm(ctx: SessionContext, id: string): Promise<AgentClient> {
  const record = ctx.record(id);
  ctx.disconnect(id);
  const vm = await ctx.deps.provider.startSessionVm(await ctx.account(record), id);
  ctx.setEndpoint(id, vm);
  ctx.setStillBilled(id, false);
  return ctx.connect(id, ctx.signal(id), ctx.timing.bootTimeoutMs);
}

/** "Resume": starts the VM, writes the secrets again and runs Claude Code with --continue (AC-14). */
export async function resume(ctx: SessionContext, id: string): Promise<{ ok: true }> {
  const record = ctx.record(id);
  if (record.state !== "stopped") {
    throw new SessionError(`The session is ${record.state}, not stopped.`, "not-running");
  }
  // Checked before starting the VM, so a missing credential costs nothing.
  const secrets = await sessionSecrets(ctx, id);
  try {
    const agent = await startVm(ctx, id);
    await agent.writeSecrets(secrets);
    if (!(await agent.status()).claudeRunning) await agent.startClaude(true);
  } catch (err) {
    const error = `The session couldn't resume: ${ctx.redact(messageOf(err))}`;
    ctx.update(id, { error });
    throw new Error(error, { cause: err });
  }
  ctx.update(id, { state: "running", error: null });
  return { ok: true };
}
