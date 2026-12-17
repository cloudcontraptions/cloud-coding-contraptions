import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SECRET_NAMES } from "../../src/core/secrets/secret-store";
import type { ClaudeAuth } from "../../src/core/settings/claude-auth";
import { getSession } from "../../src/core/store/sessions";
import { loadSettings, saveSettings } from "../../src/core/store/settings";
import {
  loginThroughTerminal,
  makeSessionEnv,
  SECRETS,
  type SessionEnv,
} from "./helpers/session-env";

let env: SessionEnv;
beforeEach(async () => (env = await makeSessionEnv()));
afterEach(async () => env.cleanup());

async function running(): Promise<string> {
  const { sessionId } = await env.manager.open("o/r");
  expect((await env.waitFor(sessionId, ["running", "failed"])).state).toBe("running");
  return sessionId;
}

async function stopped(): Promise<string> {
  const id = await running();
  await env.manager.shutdown();
  await env.provider.stopVm(id);
  env.manager = env.newManager();
  await env.manager.start();
  expect(env.manager.get(id)).toMatchObject({ state: "stopped" });
  return id;
}

describe("a stopped session", () => {
  // Spec 0001 AC-14: a VM that stopped itself shows as Stopped
  it("shows as Stopped when its VM stops itself while the tab is open", async () => {
    const id = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    await env.provider.deallocateFromVm(id);
    await env.waitFor(id, ["stopped"]);
    expect(env.provider.powerState(id)).toBe("stopped");
  });

  // Spec 0001 AC-14: one that stopped while the app was closed shows as Stopped when it starts
  it("shows as Stopped when the app starts", async () => {
    const id = await stopped();
    // Updated: a deallocated VM is no longer billed, unlike one shut down from inside (T41).
    expect(env.manager.get(id)).toMatchObject({ stillBilled: false });
    await expect(env.attach(id)).rejects.toMatchObject({ reason: "not-running" });
  });

  // Spec 0001 AC-14: a VM shut down but still allocated is still billed, and the tab says so
  it("shows a VM shut down but still allocated as stopped and still billed, at startup", async () => {
    const id = await running();
    await env.manager.shutdown();
    await env.provider.stopVm(id, { deallocate: false });
    env.manager = env.newManager();
    await env.manager.start();
    expect(env.manager.get(id)).toMatchObject({ state: "stopped", stillBilled: true });

    expect(await env.manager.resume(id)).toEqual({ ok: true });
    expect(env.manager.get(id)).toMatchObject({ state: "running", stillBilled: false });
  });

  // Spec 0001 AC-14: the same when its OS shuts down while the tab is open
  it("shows a VM shut down from inside while the tab is open as stopped and still billed", async () => {
    const id = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    await env.provider.stopVm(id, { deallocate: false });
    await env.waitFor(id, ["stopped"]);
    expect(env.provider.powerState(id)).toBe("off");
    expect(env.manager.get(id)).toMatchObject({ stillBilled: true });
  });

  // Spec 0001 AC-14: Resume starts the VM, writes the secrets again and continues Claude Code
  it("resumes: starts the VM, writes the secrets again and runs Claude Code with --continue", async () => {
    const id = await stopped();
    const before = env.provider.vmCommands(id).length;
    expect(await env.manager.resume(id)).toEqual({ ok: true });
    expect(env.manager.get(id)).toMatchObject({ state: "running", error: null });
    expect(env.provider.powerState(id)).toBe("running");
    const after = env.provider.vmCommands(id).slice(before);
    const write = after.find((c) => c.command === "ccc-agent write-secrets");
    expect(JSON.parse(write!.stdin)).toMatchObject({ anthropicApiKey: SECRETS.anthropicApiKey });
    expect(after.map((c) => c.command)).toContain("ccc-agent start-claude --continue");
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code (continued)");
  });

  it("stays stopped when the credentials are missing, saying which", async () => {
    const id = await stopped();
    env.secrets.delete(SECRET_NAMES.anthropicApiKey);
    await expect(env.manager.resume(id)).rejects.toMatchObject({ reason: "credentials" });
    expect(env.provider.powerState(id)).toBe("stopped");
    expect(env.manager.get(id)).toMatchObject({ state: "stopped" });
  });

  it("stays stopped with the reason when the VM won't start", async () => {
    const id = await stopped();
    env.provider.failures.startSessionVm = "AllocationFailed: no capacity";
    await expect(env.manager.resume(id)).rejects.toThrow(/AllocationFailed/);
    expect(env.manager.get(id)).toMatchObject({
      state: "stopped",
      error: expect.stringContaining("AllocationFailed"),
    });
  });

  // Spec 0001 AC-14: Close starts a stopped VM first, to check for unsaved work
  it("starts the VM to check for unsaved work when closed", async () => {
    const id = await running();
    writeFileSync(env.provider.vmPath(id, "/home/dev/work/o/r/notes.txt"), "unsaved\n");
    await env.manager.shutdown();
    await env.provider.stopVm(id);
    env.manager = env.newManager();
    await env.manager.start();

    const result = await env.manager.close(id);
    expect(result).toMatchObject({ work: { changed: [{ path: "notes.txt" }] } });
    expect(env.provider.powerState(id)).toBe("running");
    expect(await env.manager.closeChoice(id, "discard")).toEqual({ ok: true });
    await env.waitForGone(id);
    expect(env.provider.sessionIds()).toEqual([]);
  });

  it("closes a stopped session with nothing unsaved", async () => {
    const id = await stopped();
    expect(await env.manager.close(id)).toEqual({ closing: true });
    await env.waitForGone(id);
    expect(env.provider.sessionIds()).toEqual([]);
  });
});

describe("sessions that sign in different ways", () => {
  function chooseClaudeAuth(claudeAuth: ClaudeAuth): void {
    saveSettings(env.db, { ...loadSettings(env.db), claudeAuth });
  }

  /** What the app last sent to the VM's write-secrets on its stdin. */
  function lastSentSecrets(id: string): { anthropicApiKey?: string; env: Record<string, string> } {
    const writes = env.provider
      .vmCommands(id)
      .filter((c) => c.command === "ccc-agent write-secrets");
    return JSON.parse(writes.at(-1)!.stdin);
  }

  /** Stops every session's VM while the app is closed, then starts the app again. */
  async function stopAll(ids: string[]): Promise<void> {
    await env.manager.shutdown();
    for (const id of ids) await env.provider.stopVm(id);
    env.manager = env.newManager();
    await env.manager.start();
  }

  // Spec 0002 AC-9: changing the choice in Settings changes only new sessions; each session
  // resumes the way it opened
  it("resumes each session the way it opened, whatever Settings says now", async () => {
    const keyed = await running();
    chooseClaudeAuth("subscription");
    const subscribed = await running();
    expect(getSession(env.db, keyed)?.claudeAuth).toBe("api-key");
    expect(getSession(env.db, subscribed)?.claudeAuth).toBe("subscription");

    // Back to the key, with a variable the subscription session must never get.
    chooseClaudeAuth("api-key");
    env.secrets.setJson(SECRET_NAMES.sessionEnv, { ...SECRETS.env, ANTHROPIC_AUTH_TOKEN: "t" });
    await stopAll([keyed, subscribed]);

    expect(await env.manager.resume(keyed)).toEqual({ ok: true });
    expect(lastSentSecrets(keyed)).toMatchObject({ anthropicApiKey: SECRETS.anthropicApiKey });
    expect(await env.manager.resume(subscribed)).toEqual({ ok: true });
    const sent = lastSentSecrets(subscribed);
    expect(sent).not.toHaveProperty("anthropicApiKey");
    expect(sent.env).toEqual(SECRETS.env);
  });

  // Spec 0002 AC-5, AC-9: a signed-in subscription session resumes still signed in, and still
  // gets no key
  it("resumes a signed-in subscription session still signed in, with no new /login", async () => {
    chooseClaudeAuth("subscription");
    const id = await running();
    const before = await env.attach(id);
    await expect.poll(() => before.text).toContain("Not logged in");
    await loginThroughTerminal(env, id, before);
    await stopAll([id]);

    expect(await env.manager.resume(id)).toEqual({ ok: true });
    expect(lastSentSecrets(id)).not.toHaveProperty("anthropicApiKey");
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code (continued) in o/r");
    expect(screen.text).toContain("Signed in with your Claude subscription");
    env.manager.input(id, "hello\r");
    await expect.poll(() => screen.text).toContain("You said: hello");
  });

  // Spec 0002 AC-2, AC-9: a subscription session's wip push, from a VM the app started, needs no
  // API key either
  it("pushes a stopped subscription session's work with no API key saved", async () => {
    chooseClaudeAuth("subscription");
    env.secrets.delete(SECRET_NAMES.anthropicApiKey);
    const id = await running();
    writeFileSync(env.provider.vmPath(id, "/home/dev/work/o/r/notes.txt"), "unsaved\n");
    await stopAll([id]);

    expect(await env.manager.close(id)).toMatchObject({ work: { clean: false } });
    // The push needs the GitHub token written again after the stop (spec 0001 T46).
    expect(await env.manager.closeChoice(id, "push")).toEqual({ ok: true });
    await env.waitForGone(id);
  });
});
