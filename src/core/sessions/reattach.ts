import type { AccountSettings, SessionVm } from "../providers/provider";
import { sessionKeySecret } from "../secrets/secret-store";
import { getSession, listSessions } from "../store/sessions";
import { loadSettings } from "../store/settings";
import { deleteEverything } from "./close";
import { isStopped } from "./resume";
import { messageOf, type SessionContext } from "./session-manager";
import type { SessionRecord } from "./types";

/** A VM this installation made that this computer has no record of: its key is gone. */
export interface Orphan {
  vm: SessionVm;
  account: AccountSettings;
  /** Why the last delete failed, for its tab. */
  error?: string;
}

const accountKey = (where: { subscriptionId: string; region: string }) =>
  `${where.subscriptionId}/${where.region}`;

// What the startup check says on a session's tab. A later check that finds the VM clears them.
const COULDNT_CHECK = "The app couldn't check on this session";
const OTHER_SIGN_IN =
  "This session's VM was started under another Azure sign-in. Run `az login` as the account " +
  "that started it, then restart the app.";
const GONE_CLEANUP = "This session's VM no longer exists, and deleting what it left failed";
const fromStartup = (error: string | null | undefined) =>
  !!error && [COULDNT_CHECK, OTHER_SIGN_IN, GONE_CLEANUP].some((e) => error.startsWith(e));

/** A failed start whose cleanup didn't finish: its key is still here. */
async function retryCleanup(ctx: SessionContext, record: SessionRecord): Promise<void> {
  try {
    await ctx.deps.provider.deleteSessionVm(await ctx.account(record), record.id);
    ctx.deps.secrets.delete(sessionKeySecret(record.id));
  } catch (err) {
    ctx.deps.log.error(`Session ${record.name}: cleanup failed again`, ctx.redact(messageOf(err)));
  }
}

/**
 * A running or stopped session the list doesn't have. The list holds only this owner's VMs, so
 * its VM may still exist under another Azure sign-in: then the session is kept, with its key, and
 * nothing is deleted. Otherwise what it left (its IP, NIC, disk or role assignment) is deleted
 * before the app forgets it, and a delete that fails is tried again at the next start (AC-11).
 */
async function missingFromList(
  ctx: SessionContext,
  account: AccountSettings,
  record: SessionRecord,
): Promise<void> {
  const { provider, log } = ctx.deps;
  const who = `Session ${record.name} (${record.id})`;
  let vm: SessionVm | undefined;
  try {
    vm = await provider.getSessionVm(account, record.id);
  } catch (err) {
    ctx.update(record.id, { error: `${COULDNT_CHECK}: ${ctx.redact(messageOf(err))}` });
    return;
  }
  if (vm) {
    log.warn(`${who}: its VM was started under another Azure sign-in, so the app keeps it`);
    ctx.update(record.id, { error: OTHER_SIGN_IN });
    return;
  }
  try {
    await provider.deleteSessionVm(account, record.id);
  } catch (err) {
    const why = ctx.redact(messageOf(err));
    log.error(`${who}: its VM no longer exists, and deleting what it left failed`, why);
    ctx.update(record.id, {
      error: `${GONE_CLEANUP}: ${why}. The app tries again when it next starts.`,
    });
    return;
  }
  log.warn(`${who}: its VM no longer exists, so the app deleted what it left and forgets it`);
  ctx.remove(record.id);
}

/**
 * At startup: finishes what an earlier run of the app left half done, matches the running and
 * stopped sessions with their VMs, and finds this installation's VMs with no record here. Only
 * this installation's resource group and this owner's tags are read (AC-12, AC-13).
 */
export async function reconcile(ctx: SessionContext): Promise<Orphan[]> {
  const { db, provider, secrets } = ctx.deps;
  const records = listSessions(db);

  for (const record of records) {
    const { id } = record;
    if (record.state === "creating" || record.state === "preparing") {
      const step = record.step ?? "create-vm";
      const why = new Error("The app closed while the session was starting.");
      ctx.background(id, () => ctx.fail(id, step, why));
    } else if (record.state === "deleting") {
      ctx.background(id, () => deleteEverything(ctx, id));
    } else if (record.state === "failed" && secrets.has(sessionKeySecret(id))) {
      ctx.background(id, () => retryCleanup(ctx, record));
    } else if (record.state === "closing") {
      // Quit with the close dialog open, or while closing: the session is still there.
      ctx.update(id, { state: "running" });
    }
  }

  const live = () => listSessions(db).filter((r) => r.state === "running" || r.state === "stopped");
  try {
    await ctx.signIn();
  } catch (err) {
    for (const record of live()) {
      ctx.update(record.id, { error: `${COULDNT_CHECK}: ${messageOf(err)}` });
    }
    return [];
  }

  const accounts = new Map<string, { subscriptionId: string; region: string }>();
  const { subscriptionId, region } = loadSettings(db);
  if (subscriptionId && region)
    accounts.set(accountKey({ subscriptionId, region }), { subscriptionId, region });
  for (const record of records) accounts.set(accountKey(record), record);

  const orphans: Orphan[] = [];
  for (const [key, where] of accounts) {
    const account = await ctx.account(where);
    const mine = live().filter((r) => accountKey(r) === key);
    let vms: SessionVm[];
    try {
      vms = await provider.listSessionVms(account);
    } catch (err) {
      const why = ctx.redact(messageOf(err));
      for (const record of mine) {
        ctx.update(record.id, { error: `${COULDNT_CHECK}: ${why}` });
      }
      continue;
    }
    const byId = new Map(vms.map((vm) => [vm.sessionId, vm]));
    for (const record of mine) {
      const vm = byId.get(record.id);
      if (!vm) {
        await missingFromList(ctx, account, record);
        continue;
      }
      ctx.setEndpoint(record.id, vm);
      const current = getSession(db, record.id);
      if (fromStartup(current?.error)) ctx.update(record.id, { error: null });
      const state = current?.state;
      const stopped = isStopped(vm.powerState);
      ctx.setStillBilled(record.id, vm.powerState === "off");
      if (stopped && state === "running") ctx.update(record.id, { state: "stopped" });
      else if (!stopped && state === "stopped") ctx.update(record.id, { state: "running" });
    }
    // Read after the list: a session opened meanwhile has its record before its VM (AC-13).
    const known = new Set(listSessions(db).map((r) => r.id));
    for (const vm of vms) if (!known.has(vm.sessionId)) orphans.push({ vm, account });
  }
  return orphans;
}
