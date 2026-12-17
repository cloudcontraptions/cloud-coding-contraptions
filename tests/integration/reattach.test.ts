import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionKeySecret } from "../../src/core/secrets/secret-store";
import { azureNames, resourceGroupName } from "../../src/core/sessions/names";
import type { SessionRecord, SessionState } from "../../src/core/sessions/types";
import { getSession, insertSession } from "../../src/core/store/sessions";
import { generateKeyPair } from "../../src/core/ssh/keys";
import { loadSettings, saveSettings } from "../../src/core/store/settings";
import { loginThroughTerminal, makeSessionEnv, type SessionEnv } from "./helpers/session-env";

let env: SessionEnv;
beforeEach(async () => (env = await makeSessionEnv()));
afterEach(async () => env.cleanup());

async function running(): Promise<string> {
  const { sessionId } = await env.manager.open("o/r");
  expect((await env.waitFor(sessionId, ["running", "failed"])).state).toBe("running");
  return sessionId;
}

const ticks = (text: string) =>
  Math.max(0, ...[...text.matchAll(/tick (\d+)/g)].map((m) => Number(m[1])));

/** A session row as an earlier run of the app left it, with a VM in the fake cloud. */
function leftover(id: string, state: SessionState, options: { vm?: boolean } = {}): void {
  const account = env.account();
  const now = new Date().toISOString();
  const record: SessionRecord = {
    id,
    name: `r-${id.slice(0, 4)}`,
    repo: "o/r",
    subscriptionId: account.subscriptionId,
    region: account.region,
    resourceGroup: resourceGroupName(account.installId, account.region),
    vmName: azureNames(id).vm,
    publicIp: "127.0.0.1",
    hostKeyPublic: generateKeyPair("h").publicKey,
    state,
    step: state === "creating" ? "create-vm" : state === "preparing" ? "clone" : null,
    error: state === "failed" ? "QuotaExceeded" : null,
    claudeAuth: "api-key",
    createdAt: now,
    updatedAt: now,
  };
  insertSession(env.db, record);
  env.secrets.set(sessionKeySecret(id), generateKeyPair("s").privateKey);
  if (options.vm !== false) env.provider.seedVm({ ...account, sessionId: id });
}

describe("starting the app again", () => {
  // Spec 0001 AC-12: the tab reopens on the same Claude Code, with what it printed meanwhile
  it("reattaches to a running session, showing what Claude Code printed while detached", async () => {
    const id = await running();
    const first = await env.attach(id);
    await expect.poll(() => first.text).toContain("Fake Claude Code");
    env.manager.input(id, "before the restart\r");
    await expect.poll(() => first.text).toContain("You said: before the restart");
    const before = ticks(first.text);
    await env.manager.shutdown();
    await new Promise((r) => setTimeout(r, 400));

    const restarted = env.newManager();
    await restarted.start();
    expect(restarted.list()).toMatchObject([{ id, state: "running", orphan: false }]);
    const screen = await env.attach(id, restarted);
    await expect.poll(() => ticks(screen.text)).toBeGreaterThan(before + 3);
    restarted.input(id, "after the restart\r");
    await expect.poll(() => screen.text).toContain("You said: after the restart");
    // The same Claude Code: it wasn't started again.
    expect(
      env.provider.vmCommands(id).filter((c) => c.command.startsWith("ccc-agent start-claude")),
    ).toHaveLength(1);
  });

  // Spec 0001 AC-12: a Claude Code that stopped is started again with --continue
  it("starts Claude Code again with --continue when it stopped meanwhile", async () => {
    const id = await running();
    await env.manager.shutdown();
    env.provider.killClaude(id);

    const restarted = env.newManager();
    await restarted.start();
    const screen = await env.attach(id, restarted);
    await expect.poll(() => screen.text).toContain("Fake Claude Code (continued) in o/r");
    const commands = env.provider.vmCommands(id).map((c) => c.command);
    expect(commands.filter((c) => c === "ccc-agent write-secrets")).toHaveLength(2);
    expect(commands).toContain("ccc-agent start-claude --continue");
  });

  // Spec 0001 AC-13: other people's and other installations' sessions aren't shown or touched
  it("ignores VMs of another owner or installation", async () => {
    const id = await running();
    const account = env.account();
    env.provider.seedVm({
      ...account,
      ownerId: "99999999-0000-0000-0000-000000000000",
      sessionId: "other0wn",
    });
    env.provider.seedVm({ ...account, installId: "zz99yy88", sessionId: "other1ns" });
    await env.manager.shutdown();

    const restarted = env.newManager();
    await restarted.start();
    expect(restarted.list().map((s) => s.id)).toEqual([id]);
    expect(env.provider.sessionIds()).toEqual([id, "other0wn", "other1ns"].sort());
    expect(env.provider.powerState("other0wn")).toBe("running");
    await expect(restarted.close("other0wn")).rejects.toMatchObject({ reason: "not-found" });
    expect(env.provider.sessionIds()).toContain("other0wn");
  });

  // Spec 0001 AC-13: this installation's VM with no record here gets a tab that can delete it
  it("shows a VM this installation made but has no record of, and deletes it on close", async () => {
    env.provider.seedVm({ ...env.account(), sessionId: "orphan01" });
    await env.manager.start();
    expect(env.manager.list()).toMatchObject([
      {
        id: "orphan01",
        orphan: true,
        state: "running",
        error: expect.stringContaining("no record"),
      },
    ]);
    await expect(env.attach("orphan01")).rejects.toMatchObject({ reason: "not-running" });
    expect(await env.manager.close("orphan01")).toEqual({ closing: true });
    await env.waitForGone("orphan01");
    expect(env.provider.sessionIds()).toEqual([]);
  });

  // Spec 0001 AC-13: a session opened while the startup check runs is never taken for an orphan
  it("treats a session opened during the startup check as a session, not an orphan", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const listSessionVms = env.provider.listSessionVms.bind(env.provider);
    const lists = vi
      .spyOn(env.provider, "listSessionVms")
      .mockImplementationOnce(async (account) => {
        await held;
        return listSessionVms(account);
      });
    const starting = env.manager.start();
    await expect.poll(() => lists.mock.calls.length).toBe(1);

    const { sessionId: id } = await env.manager.open("o/r");
    await expect.poll(() => env.provider.sessionIds()).toContain(id);
    release();
    await starting;

    expect(env.manager.get(id)).toMatchObject({ orphan: false });
    expect((await env.waitFor(id, ["running", "failed"])).state).toBe("running");
    writeFileSync(env.provider.vmPath(id, "/home/dev/work/o/r/new.txt"), "work\n");
    expect(await env.manager.close(id)).toMatchObject({ work: { clean: false } });
    expect(env.provider.sessionIds()).toEqual([id]);
  });

  // Spec 0001 AC-15: a start the app didn't finish is cleaned up at the next start
  it("finishes sessions left creating, preparing, failed, deleting or closing", async () => {
    leftover("creat001", "creating");
    leftover("prepa002", "preparing");
    leftover("faile003", "failed");
    leftover("delet004", "deleting");
    const closing = await running();
    env.db.prepare("update sessions set state = 'closing' where id = ?").run(closing);
    await env.manager.shutdown();

    const restarted = env.newManager();
    await restarted.start();
    await expect.poll(() => env.provider.sessionIds()).toEqual([closing]);
    for (const id of ["creat001", "prepa002"]) {
      expect(restarted.get(id)).toMatchObject({
        state: "failed",
        error: expect.stringContaining("app closed"),
      });
    }
    expect(restarted.get("prepa002")).toMatchObject({ step: "clone" });
    expect(restarted.get("faile003")).toMatchObject({ state: "failed", error: "QuotaExceeded" });
    await env.waitForGone("delet004", restarted);
    for (const id of ["creat001", "prepa002", "faile003", "delet004"]) {
      await expect.poll(() => env.secrets.has(sessionKeySecret(id))).toBe(false);
    }
    expect(restarted.get(closing)).toMatchObject({ state: "running" });
  });

  // Spec 0001 AC-12: a session another Azure sign-in started is kept, never forgotten
  it("keeps a session started under another Azure sign-in, and reattaches once signed in as that account", async () => {
    const id = await running();
    await env.manager.shutdown();
    const deletes = vi.spyOn(env.provider, "deleteSessionVm");
    const first = env.provider.identity;
    env.provider.identity = { ...first, objectId: "99999999-0000-0000-0000-000000000000" };

    const other = env.newManager();
    await other.start();
    expect(other.get(id)).toMatchObject({
      state: "running",
      orphan: false,
      error: expect.stringContaining("another Azure sign-in"),
    });
    expect(env.secrets.has(sessionKeySecret(id))).toBe(true);
    expect(env.provider.sessionIds()).toEqual([id]);
    expect(deletes).not.toHaveBeenCalled();
    await other.shutdown();

    env.provider.identity = first;
    const again = env.newManager();
    await again.start();
    expect(again.get(id)).toMatchObject({ state: "running", error: null });
    const screen = await env.attach(id, again);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
  });

  // Spec 0001 AC-12: a sign-in that can't see the session's subscription never forgets it
  it("keeps a session whose subscription the sign-in can't see, and reattaches once it can", async () => {
    const id = await running();
    await env.manager.shutdown();
    const deletes = vi.spyOn(env.provider, "deleteSessionVm");
    env.provider.hiddenSubscriptions.add(env.account().subscriptionId);

    const other = env.newManager();
    await other.start();
    expect(other.get(id)).toMatchObject({
      state: "running",
      orphan: false,
      error: expect.stringContaining("can't see subscription"),
    });
    expect(env.secrets.has(sessionKeySecret(id))).toBe(true);
    expect(env.provider.sessionIds()).toEqual([id]);
    expect(deletes).not.toHaveBeenCalled();
    await other.shutdown();

    env.provider.hiddenSubscriptions.clear();
    const again = env.newManager();
    await again.start();
    expect(again.get(id)).toMatchObject({ state: "running", error: null });
  });

  // Updated: the app now deletes what the session left before forgetting it (T33).
  // Spec 0001 AC-11: a VM deleted outside the app leaves nothing behind once the app starts
  it("deletes what a session left when its VM was deleted outside the app, then forgets it", async () => {
    leftover("gone0001", "running", { vm: false });
    const recordedWhenDeleted: boolean[] = [];
    const deleteSessionVm = env.provider.deleteSessionVm.bind(env.provider);
    vi.spyOn(env.provider, "deleteSessionVm").mockImplementation(async (account, id) => {
      recordedWhenDeleted.push(getSession(env.db, id) !== undefined);
      return deleteSessionVm(account, id);
    });
    await env.manager.start();
    expect(env.provider.deleteSessionVm).toHaveBeenCalledWith(env.account(), "gone0001");
    expect(recordedWhenDeleted).toEqual([true]);
    expect(env.manager.get("gone0001")).toBeUndefined();
    expect(env.secrets.has(sessionKeySecret("gone0001"))).toBe(false);
    expect(env.logLines.join("\n")).toContain("gone0001");
  });

  // Spec 0001 AC-11: a failed delete is tried again at the next start
  it("keeps a session whose VM is gone when deleting what it left fails, and tries again at the next start", async () => {
    leftover("gone0002", "running", { vm: false });
    env.provider.failures.deleteSessionVm = "Azure said no";
    await env.manager.start();
    expect(env.manager.get("gone0002")).toMatchObject({
      state: "running",
      error: expect.stringContaining("Azure said no"),
    });
    expect(env.secrets.has(sessionKeySecret("gone0002"))).toBe(true);
    await env.manager.shutdown();

    delete env.provider.failures.deleteSessionVm;
    const restarted = env.newManager();
    await restarted.start();
    expect(restarted.get("gone0002")).toBeUndefined();
    expect(env.secrets.has(sessionKeySecret("gone0002"))).toBe(false);
  });

  it("keeps the sessions and says why when Azure can't be reached", async () => {
    const id = await running();
    await env.manager.shutdown();
    env.provider.signIn = "not-signed-in";
    const restarted = env.newManager();
    await restarted.start();
    expect(restarted.get(id)).toMatchObject({
      state: "running",
      error: expect.stringContaining("az login"),
    });
    expect(env.provider.sessionIds()).toEqual([id]);
  });
});

describe("a subscription session the Developer signed in to", () => {
  async function signedIn(): Promise<string> {
    saveSettings(env.db, { ...loadSettings(env.db), claudeAuth: "subscription" });
    const id = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Not logged in");
    await loginThroughTerminal(env, id, screen);
    return id;
  }

  // Spec 0002 AC-5: after the app quits and starts again, Claude Code is still signed in
  it("is still signed in when the app starts again", async () => {
    const id = await signedIn();
    await env.manager.shutdown();
    const restarted = env.newManager();
    await restarted.start();
    const screen = await env.attach(id, restarted);
    restarted.input(id, "hello again\r");
    await expect.poll(() => screen.text).toContain("You said: hello again");
  });

  // Spec 0002 AC-5: a Claude Code started again with --continue reads its sign-in, with no new
  // /login
  it("starts Claude Code again signed in when it stopped meanwhile", async () => {
    const id = await signedIn();
    await env.manager.shutdown();
    env.provider.killClaude(id);
    const restarted = env.newManager();
    await restarted.start();
    const screen = await env.attach(id, restarted);
    await expect.poll(() => screen.text).toContain("Fake Claude Code (continued) in o/r");
    expect(screen.text).toContain("Signed in with your Claude subscription");
    expect(screen.text).not.toContain("Not logged in");
  });
});
