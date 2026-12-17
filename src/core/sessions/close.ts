import { SECRET_NAMES } from "../secrets/secret-store";
import { sessionEnvSchema } from "../settings/settings";
import { loadSettings } from "../store/settings";
import type { SessionVm } from "../providers/provider";
import { AgentError, type AgentClient, type UnsavedWork } from "./agent-client";
import { vmSecrets } from "./open";
import { isStopped, startVm } from "./resume";
import { messageOf, SessionError, type SessionContext } from "./session-manager";
import { saveTranscript } from "./transcript";

/**
 * `unreachable`: the app couldn't reach the VM to check for unsaved work. The session is kept, and
 * the only other choice is "delete" (spec "Changes", 2026-12-12).
 */
export type CloseResult = { work: UnsavedWork } | { closing: true } | { unreachable: string };
export type CloseChoice = "push" | "discard" | "keep" | "delete";

/** Work that closing would lose: changed files, unpushed commits or stashes (AC-9). */
export function hasUnsavedWork(work: UnsavedWork): boolean {
  return !work.clean || work.unpushed.length > 0 || work.stashes.length > 0;
}

/**
 * The Developer closed the tab, or Claude Code exited. Unsaved work is returned for the dialog and
 * nothing is deleted; otherwise the session ends (AC-9, AC-11).
 */
export async function beginClose(ctx: SessionContext, id: string): Promise<CloseResult> {
  const record = ctx.record(id);
  switch (record.state) {
    case "creating":
    case "preparing": {
      // Wait for the start to stop, so nothing is created after the delete.
      await ctx.stopRun(id);
      if (ctx.record(id).state === record.state) {
        ctx.background(id, () => deleteEverything(ctx, id));
        return { closing: true };
      }
      return beginClose(ctx, id);
    }
    case "failed":
    case "deleting":
      ctx.background(id, () => deleteEverything(ctx, id));
      return { closing: true };
    case "closing": {
      const work = ctx.work(id);
      return work ? { work } : { closing: true };
    }
    case "stopped":
    case "running":
      break;
  }

  // The VM can't be reached: the session is kept, and "Delete without saving" is offered.
  ctx.setUnreachable(id, false);
  // The work is checked again, so an earlier failed save or check no longer allows deleting
  // without saving.
  ctx.setSaveFailed(id, false);
  ctx.setCheckFailed(id, false);
  const unreachable = (err: unknown, state?: "running"): CloseResult => {
    const error = `The app couldn't reach the VM to check for unsaved work: ${ctx.redact(messageOf(err))}`;
    ctx.update(id, state ? { state, error } : { error });
    ctx.setUnreachable(id, true);
    return { unreachable: error };
  };

  // A stopped VM is started first: its work can only be checked while it runs (AC-14).
  const wasStopped = record.state === "stopped";
  let agent: AgentClient;
  try {
    agent = wasStopped
      ? await startVm(ctx, id)
      : await ctx.connect(id, ctx.signal(id), ctx.timing.reconnectMs);
  } catch (err) {
    if (!wasStopped) {
      // It may have stopped while the app held no connection to it, or been deleted (T43).
      const found = await stoppedOrGone(ctx, id);
      if (found === "stopped") return beginClose(ctx, id);
      if (found === "gone") return { closing: true };
    }
    return unreachable(err);
  }
  ctx.update(id, { state: "closing", error: null });
  let work: UnsavedWork;
  try {
    work = await agent.work();
  } catch {
    // The connection may have dropped without the app noticing yet: check once more, on a new
    // connection if that one is gone.
    try {
      agent = await ctx.connect(id, ctx.signal(id), ctx.timing.reconnectMs);
    } catch (err) {
      return unreachable(err, "running");
    }
    try {
      work = await agent.work();
    } catch (err) {
      // It keeps failing on a VM the app reaches (its repo broken, say): the session can still be
      // deleted without saving its work (spec "Changes", 2026-12-14, T44).
      const error = `The app couldn't check for unsaved work, so the session keeps running: ${ctx.redact(messageOf(err))}. Close the tab to try again, or delete it without saving.`;
      ctx.setCheckFailed(id, true);
      ctx.update(id, { state: "running", error });
      throw new Error(error, { cause: err });
    }
  }
  if (hasUnsavedWork(work)) {
    ctx.setWork(id, work);
    return { work };
  }
  ctx.background(id, () => finishClose(ctx, id));
  return { closing: true };
}

/**
 * Asks the cloud about the VM of a running session that closing couldn't connect to. A VM that
 * stopped while the app held no connection to it (its attach or reconnect had failed) is marked
 * stopped, so closing starts it to check the work. One deleted outside the app has what it left
 * deleted, and the session is forgotten, as at startup. Undefined when it runs, or when the cloud
 * can't say (a subscription the sign-in can't see, say): the VM is then out of reach.
 */
async function stoppedOrGone(
  ctx: SessionContext,
  id: string,
): Promise<"stopped" | "gone" | undefined> {
  const record = ctx.record(id);
  let vm: SessionVm | undefined;
  try {
    vm = await ctx.deps.provider.getSessionVm(await ctx.account(record), id);
  } catch {
    return undefined;
  }
  if (vm && !isStopped(vm.powerState)) return undefined;
  ctx.disconnect(id);
  if (!vm) {
    ctx.deps.log.warn(
      `Session ${record.name} (${id}): its VM no longer exists, so closing deletes what it left`,
    );
    ctx.background(id, () => deleteEverything(ctx, id));
    return "gone";
  }
  ctx.setStillBilled(id, vm.powerState === "off");
  ctx.update(id, { state: "stopped" });
  return "stopped";
}

/**
 * The Developer's answer to the unsaved-work dialog (AC-9, AC-10), or "Delete without saving" for
 * a VM closing couldn't reach.
 */
export async function chooseClose(
  ctx: SessionContext,
  id: string,
  choice: CloseChoice,
): Promise<{ ok: true } | { error: string }> {
  if (choice === "delete") return deleteWithoutSaving(ctx, id);
  if (ctx.record(id).state !== "closing" || !ctx.work(id) || ctx.pushing(id)) {
    throw new SessionError("The session isn't waiting for a close choice.", "not-running");
  }
  if (choice === "push") {
    // The work stays on the session while it pushes, so the dialog stays open and says so.
    ctx.setPushing(id);
    try {
      const agent = await ctx.connect(id, ctx.signal(id), ctx.timing.retryMs);
      // A VM that stopped or rebooted lost its memory-only storage, and the push needs the
      // GitHub token from it (T46).
      await agent.writeSecrets(await vmSecrets(ctx, loadSettings(ctx.deps.db)));
      await agent.pushWip();
    } catch (err) {
      const error = `The push failed, so the VM is kept: ${ctx.redact(messageOf(err))}`;
      ctx.setWork(id, null);
      ctx.update(id, { state: "running", error });
      return { error };
    }
  }
  ctx.setWork(id, null);
  if (choice === "keep") {
    ctx.update(id, { state: "running", error: null });
    return { ok: true };
  }
  ctx.background(id, () => finishClose(ctx, id));
  return { ok: true };
}

/**
 * The credentials sessions get, as stored now, so the transcript is redacted even when the app
 * restarted since the session opened and hasn't read them yet (AC-3).
 */
async function rememberStoredSecrets(ctx: SessionContext): Promise<void> {
  const { secrets, github, db } = ctx.deps;
  if (!secrets.availability().available) return;
  const values = [secrets.get(SECRET_NAMES.anthropicApiKey), secrets.get(SECRET_NAMES.githubToken)];
  const env = sessionEnvSchema.safeParse(secrets.getJson(SECRET_NAMES.sessionEnv) ?? {});
  if (env.success) values.push(...Object.values(env.data));
  if (loadSettings(db).githubAuth === "gh-cli") {
    const cli = await github.cliToken().catch(() => undefined);
    if (cli?.ok) values.push(cli.token);
  }
  ctx.addSecrets(values.filter((value): value is string => !!value));
}

/**
 * Deletes the VM and everything created for the session without saving its work. Only after
 * closing found the VM unreachable, so its work couldn't be checked (spec "Changes", 2026-12-12),
 * found nothing unsaved but couldn't save the transcript (2026-12-14), or reached the VM but
 * couldn't check its work (2026-12-14, T44). Only the last still saves the transcript.
 */
async function deleteWithoutSaving(ctx: SessionContext, id: string): Promise<{ ok: true }> {
  const { state } = ctx.record(id);
  const unreachable = ctx.unreachable(id);
  const saveFailed = ctx.saveFailed(id);
  const checkFailed = ctx.checkFailed(id);
  if (
    (!unreachable && !saveFailed && !checkFailed) ||
    (state !== "running" && state !== "stopped")
  ) {
    throw new SessionError("The session isn't waiting for a close choice.", "not-running");
  }
  if (!unreachable) {
    // The session kept running: work the app can check now is never deleted unasked.
    const check = await checkWorkAgain(ctx, id);
    if (!check.reached) {
      // Claude Code may have made work since the failed close, so nothing is deleted unchecked.
      // Closing the tab again goes as for any session the app can't reach (T47).
      const error = `The app couldn't reach the VM to check for unsaved work: ${ctx.redact(messageOf(check.error))}. Close the tab to try again.`;
      ctx.setSaveFailed(id, false);
      ctx.setCheckFailed(id, false);
      ctx.update(id, { error });
      throw new SessionError(error, "not-running");
    }
    const work = check.work;
    if (work && hasUnsavedWork(work)) {
      ctx.setSaveFailed(id, false);
      ctx.setCheckFailed(id, false);
      ctx.update(id, { error: null });
      throw new SessionError(
        "The session has unsaved work again. Close it to choose what to do with that work.",
        "not-running",
      );
    }
  }
  ctx.setUnreachable(id, false);
  ctx.setSaveFailed(id, false);
  ctx.setCheckFailed(id, false);
  ctx.deps.log.warn(
    `Session ${ctx.record(id).name}: deleted without saving, at the Developer's choice`,
  );
  // A reconnect in the background stops first, so nothing touches the session after the delete.
  await ctx.stopRun(id);
  if (checkFailed && !unreachable && !saveFailed) {
    // The VM can be reached, so the transcript is saved first, as any close does (AC-11).
    ctx.update(id, { state: "closing", error: null });
    ctx.background(id, () => finishClose(ctx, id));
  } else {
    ctx.background(id, () => deleteEverything(ctx, id));
  }
  return { ok: true };
}

/**
 * The session's unsaved work now. Not reached: the VM can't be reached to check, or the connection
 * dropped during the check. Reached with no work: the agent answered, but checking its repo failed
 * (T44).
 */
async function checkWorkAgain(
  ctx: SessionContext,
  id: string,
): Promise<{ reached: false; error: unknown } | { reached: true; work?: UnsavedWork }> {
  let agent: AgentClient;
  try {
    agent = await ctx.connect(id, ctx.signal(id), ctx.timing.retryMs);
  } catch (error) {
    return { reached: false, error };
  }
  try {
    return { reached: true, work: await agent.work() };
  } catch (error) {
    return error instanceof AgentError ? { reached: true } : { reached: false, error };
  }
}

/**
 * Saves the transcript, then deletes everything. A transcript that can't be saved keeps the VM,
 * and allows "Delete without saving" (spec "Changes", 2026-12-14).
 */
async function finishClose(ctx: SessionContext, id: string): Promise<void> {
  const record = ctx.record(id);
  try {
    await rememberStoredSecrets(ctx);
    const agent = await ctx.connect(id, ctx.signal(id), ctx.timing.retryMs);
    const saved = await saveTranscript(
      agent.connection,
      record.repo,
      ctx.deps.transcriptsDir,
      record.name,
      ctx.redact,
    );
    if (saved.refused.length > 0) {
      ctx.deps.log.warn(`Session ${record.name}: transcript entries refused`, saved.refused);
    }
  } catch (err) {
    ctx.setSaveFailed(id, true);
    ctx.update(id, {
      state: "running",
      error: `The transcript couldn't be saved, so the VM is kept: ${ctx.redact(messageOf(err))}. Close the tab to try again, or delete it without saving.`,
    });
    return;
  }
  await deleteEverything(ctx, id);
}

/**
 * Deletes the VM and everything created for it, then the session's record and key. When the
 * cloud refuses, the session stays `deleting` with the reason, and closing again retries (AC-11).
 */
export async function deleteEverything(ctx: SessionContext, id: string): Promise<void> {
  const record = ctx.record(id);
  if (record.state !== "deleting") ctx.update(id, { state: "deleting", error: null });
  ctx.disconnect(id);
  try {
    await ctx.deps.provider.deleteSessionVm(await ctx.account(record), id);
  } catch (err) {
    const why = ctx.redact(messageOf(err));
    ctx.deps.log.error(`Session ${record.name}: delete failed`, why);
    ctx.update(id, {
      error: `The app couldn't delete the VM (${why}). Close the tab to try again; the app also tries when it next starts.`,
    });
    return;
  }
  ctx.remove(id);
}
