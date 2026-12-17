import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FakeProvider } from "../../src/core/providers/fake/fake-provider";
import type { SessionStep } from "../../src/core/sessions/types";
import { makeSessionEnv, SECRET_VALUES, type SessionEnv } from "./helpers/session-env";

let env: SessionEnv;
beforeEach(async () => (env = await makeSessionEnv()));
afterEach(async () => env.cleanup());

const CASES: {
  at: string;
  inject: (p: FakeProvider) => void;
  step: SessionStep;
  reason: RegExp;
}[] = [
  {
    at: "preparing the account",
    inject: (p) => (p.failures.prepareAccount = "AuthorizationFailed on the network"),
    step: "create-vm",
    reason: /AuthorizationFailed/,
  },
  {
    at: "creating the VM",
    inject: (p) => (p.failures.createSessionVm = "QuotaExceeded: no cores left"),
    step: "create-vm",
    reason: /QuotaExceeded/,
  },
  {
    at: "installing tools",
    inject: (p) => (p.failures.setup = "docker"),
    step: "install-tools",
    reason: /docker/,
  },
  {
    at: "cloning",
    inject: (p) => (p.failures.clone = "fatal: repository not found"),
    step: "clone",
    reason: /repository not found/,
  },
  {
    at: "starting Claude Code",
    inject: (p) => (p.failures["start-claude"] = "tmux: server exited"),
    step: "start-claude",
    reason: /server exited/,
  },
];

describe("a failed start", () => {
  for (const c of CASES) {
    // Spec 0001 AC-15: the tab shows the step and why, and everything created is deleted
    it(`at ${c.at} shows the step and reason, and leaves nothing behind`, async () => {
      c.inject(env.provider);
      const { sessionId } = await env.manager.open("o/r");
      const session = await env.waitFor(sessionId, ["failed", "running"]);
      expect(session).toMatchObject({ state: "failed", step: c.step });
      expect(session.error).toMatch(c.reason);
      await expect.poll(() => env.provider.sessionIds()).toEqual([]);
      await expect.poll(() => env.secrets.has(`session-key-${sessionId}`)).toBe(false);
      // Updated: a failed session says whether its VM is still there, for the quit count (T36).
      expect(env.manager.get(sessionId)).toMatchObject({
        state: "failed",
        step: c.step,
        leftover: false,
      });
    });
  }

  it("shows the end of setup's log when setup fails", async () => {
    env.provider.failures.setup = "docker";
    const { sessionId } = await env.manager.open("o/r");
    const session = await env.waitFor(sessionId, ["failed"]);
    expect(session.error).toContain("E: docker failed");
  });

  // Spec 0001 AC-15: a cleanup that fails is said, and tried again later
  it("says so when deleting the VM fails too, and keeps the key for the retry", async () => {
    env.provider.failures.clone = "fatal: repository not found";
    env.provider.failures.deleteSessionVm = "network unreachable";
    const { sessionId } = await env.manager.open("o/r");
    await expect.poll(() => env.manager.get(sessionId)?.error ?? "").toMatch(/couldn't delete/i);
    expect(env.manager.get(sessionId)!.error).toMatch(/repository not found/);
    expect(env.provider.sessionIds()).toEqual([sessionId]);
    expect(env.secrets.has(`session-key-${sessionId}`)).toBe(true);
    // Spec 0001 AC-17: its VM is still there, so quitting counts it
    expect(env.manager.get(sessionId)).toMatchObject({ state: "failed", leftover: true });
  });

  // Spec 0001 AC-7: an error never carries a secret into SQLite or the tab
  it("redacts secrets from the reason", async () => {
    env.provider.failures.clone = `fatal: could not read from https://x:${SECRET_VALUES[1]}@github.com/o/r.git`;
    const { sessionId } = await env.manager.open("o/r");
    const session = await env.waitFor(sessionId, ["failed"]);
    expect(session.error).toContain("[redacted]");
    for (const value of SECRET_VALUES) expect(session.error).not.toContain(value);
    const row = env.db.prepare("select error from sessions where id = ?").get(sessionId) as {
      error: string;
    };
    for (const value of SECRET_VALUES) expect(row.error).not.toContain(value);
  });
});
