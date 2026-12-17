import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeSessionEnv, type SessionEnv } from "./helpers/session-env";

let env: SessionEnv;
beforeEach(async () => (env = await makeSessionEnv()));
afterEach(async () => env.cleanup());

async function running(): Promise<string> {
  const { sessionId } = await env.manager.open("o/r");
  expect((await env.waitFor(sessionId, ["running", "failed"])).state).toBe("running");
  return sessionId;
}

describe("the computer's IP changed", () => {
  // Spec 0001 AC-16: the SSH rule follows the new IP and the terminal reconnects by itself
  it("points the SSH rule at the new IP, then reconnects the terminal", async () => {
    const id = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    expect(env.provider.sshAllowedFrom).toBe("203.0.113.7");

    env.ip.current = "198.51.100.23";
    const lengthBefore = screen.text.length;
    env.provider.dropConnections(id);
    await expect.poll(() => env.provider.sshAllowedFrom).toBe("198.51.100.23");
    await expect.poll(() => screen.text.length).toBeGreaterThan(lengthBefore + 200);
    env.manager.input(id, "still here\r");
    await expect.poll(() => screen.text).toContain("You said: still here");
    expect(env.manager.get(id)).toMatchObject({ state: "running", error: null });
  });

  // Spec 0001 AC-16: an IP that changed while the app was closed is fixed before reattaching
  it("updates the rule when the app starts on a new network", async () => {
    const id = await running();
    await env.manager.shutdown();
    env.ip.current = "198.51.100.23";

    const restarted = env.newManager();
    await restarted.start();
    const screen = await env.attach(id, restarted);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    expect(env.provider.sshAllowedFrom).toBe("198.51.100.23");
  });

  it("leaves the rule alone while the IP is unchanged", async () => {
    const id = await running();
    const calls: string[] = [];
    const allow = env.provider.allowSshFrom.bind(env.provider);
    env.provider.allowSshFrom = async (account, ip) => {
      calls.push(ip);
      return allow(account, ip);
    };
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    expect(calls).toEqual([]);
  });
});
