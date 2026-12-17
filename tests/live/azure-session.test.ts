import { randomInt } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SUGGESTED_SIZE } from "../../src/core/providers/azure/account";
import { generateKeyPair } from "../../src/core/ssh/keys";
import {
  DOC_IP,
  expectNoQuestion,
  github,
  liveConfig,
  makeLiveEnv,
  REGION,
  tryLogin,
  type LiveEnv,
  type Screen,
} from "./helpers";

// One run against a real Azure subscription: two session VMs, for about 40 minutes, costing about
// $0.50. It deletes everything it made in afterAll, even when a check fails. Run it only on
// purpose: pnpm test:live, with az login and the CCC_LIVE_* variables (CLAUDE.md, "Build Commands").
// The tests share the two sessions and run in order.

const config = liveConfig();
const MINUTE = 60_000;
/** A size no region offers: the start fails at create-vm, after the IP and NIC exist. */
const MISSING_SIZE = "Standard_D8as_v99";

let env: LiveEnv;
/**
 * A: the session most checks use, signing in with the API key. B: the second session, on the
 * Claude subscription and never signed in (spec 0002), which then sits idle.
 */
let a: string;
let b: string;
let screenA: Screen;
let principals: Record<string, string>;
const branch = `ccc-live-${randomInt(1e8, 1e9)}`;

describe.skipIf(!config)("a session on Azure", () => {
  beforeAll(async () => {
    env = await makeLiveEnv(config!);
  }, 5 * MINUTE);

  afterAll(async () => {
    await github(config!, "DELETE", `/repos/${config!.repo}/git/refs/heads/${branch}`).catch(
      () => undefined,
    );
    await env?.cleanup();
  }, 30 * MINUTE);

  // Spec 0001 AC-1: the Developer's az login reaches the subscription, and Settings gets it ready
  it("connects to the subscription with the Developer's Azure CLI sign-in", async () => {
    const subscriptions = await env.provider.listSubscriptions();
    expect(subscriptions.map((s) => s.id)).toContain(config!.subscriptionId);
    const regions = await env.provider.listRegions(config!.subscriptionId);
    expect(regions.map((r) => r.name)).toContain(REGION);
    const sizes = await env.provider.listSizes(config!.subscriptionId, REGION);
    expect(sizes.map((s) => s.name)).toContain(SUGGESTED_SIZE);
    expect(sizes.map((s) => s.name)).not.toContain(MISSING_SIZE);

    const setup = await env.manager.prepare({
      subscriptionId: config!.subscriptionId,
      region: REGION,
    });
    expect(setup, "Creating the self-stop role may need an Owner: see adminCommand").toEqual({
      state: "ready",
    });
    expect(await env.sshRuleSource()).toBe(`${await env.realIp()}/32`);
  });

  // Spec 0001 AC-15: a start that fails leaves nothing behind
  it("fails a start with a size the region doesn't offer, and leaves nothing tagged", async () => {
    env.setSettings({ vmSize: MISSING_SIZE });
    const id = await env
      .open(config!.repo)
      .finally(() => env.setSettings({ vmSize: SUGGESTED_SIZE }));
    const failed = await env.waitFor(id, ["failed", "running"], 15 * MINUTE);
    expect(failed).toMatchObject({ state: "failed", step: "create-vm" });
    expect(failed.error).toBeTruthy();
    await expect.poll(() => env.tagged(id), { timeout: 10 * MINUTE, interval: 15_000 }).toEqual([]);
    await env.manager.close(id);
    await env.waitForGone(id, 5 * MINUTE);
  });

  // Spec 0001 AC-4: a real VM runs Claude Code in the repo within 8 minutes
  it(
    "opens two sessions, each running Claude Code in the repo within 8 minutes",
    async () => {
      const started = Date.now();
      a = await env.open(config!.repo);
      // B gets the shortest idle limit, for the idle check later, and the Claude subscription
      // (spec 0002): a signed-out session still stops when idle.
      env.setSettings({ idleMinutes: 10, claudeAuth: "subscription" });
      b = await env
        .open(config!.repo)
        .finally(() => env.setSettings({ idleMinutes: 120, claudeAuth: "api-key" }));
      for (const id of [a, b]) {
        const session = await env.waitFor(id, ["running", "failed"], 10 * MINUTE);
        expect(session, session.error ?? "").toMatchObject({ state: "running", error: null });
      }
      expect(Date.now() - started).toBeLessThan(8 * MINUTE);
      expect(env.publicIp(a)).not.toBe(env.publicIp(b));
      principals = { [a]: (await env.vm(a)).principalId, [b]: (await env.vm(b)).principalId };
    },
    15 * MINUTE,
  );

  // Spec 0002 AC-3, AC-9: B starts Claude Code signed out, with no Anthropic key on its VM, while
  // A, opened with the key before the switch, still signs in with it
  it(
    "starts the subscription session signed out with no key, and leaves the key session on its key",
    async () => {
      const screenB = await env.attach(b);
      await expect
        .poll(() => screenB.text(), { timeout: 3 * MINUTE, interval: 2_000 })
        .toMatch(/\S/);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      // What signed-out Claude Code shows isn't documented: the run records it (plan.md, "Risks").
      console.info(`Session B's first screen:\n${screenB.text()}`);

      const authStatus = async (id: string) => {
        const shell = await env.shell(id);
        try {
          const result = await shell.exec(
            `cd ~ && ~/.local/bin/claude auth status; echo "exit=$?"`,
          );
          return result.stdout;
        } finally {
          shell.close();
        }
      };
      const statusB = await authStatus(b);
      expect(statusB).toMatch(/"authMethod":\s*"none"/);
      expect(statusB.trim()).toMatch(/exit=1$/);
      const statusA = await authStatus(a);
      expect(statusA).toMatch(/"authMethod":\s*"api_key_helper"/);
      expect(statusA.trim()).toMatch(/exit=0$/);

      // The key is in A's memory-only secrets, and nowhere in B's. The key goes on stdin.
      const keyIn = async (id: string) => {
        const shell = await env.shell(id);
        try {
          const result = await shell.exec(
            `sudo bash -c 'f=$(mktemp -p /dev/shm); trap "rm -f $f" EXIT; cat > "$f"; ` +
              `grep -rlsF -f "$f" /run/ccc >/dev/null; echo "found=$?"'`,
            `${config!.anthropicApiKey}\n`,
          );
          return result.stdout.trim();
        } finally {
          shell.close();
        }
      };
      expect(await keyIn(b)).toBe("found=1");
      expect(await keyIn(a)).toBe("found=0");
    },
    10 * MINUTE,
  );

  // Spec 0001 AC-8: one session can't reach another
  it("times out connecting from the second session to the first's private IP", async () => {
    const { privateIp } = await env.vm(a);
    const shell = await env.shell(b);
    try {
      const probe = (target: string, port: number) =>
        shell
          .exec(`timeout 20 bash -c 'exec 3<>/dev/tcp/${target}/${port}'; echo "exit=$?"`)
          .then((r) => r.stdout.trim());
      // The network works: GitHub answers.
      expect(await probe("github.com", 443)).toBe("exit=0");
      // The first session's SSH port is dropped, not refused: 124 is timeout's code.
      expect(await probe(privateIp, 22)).toBe("exit=124");
    } finally {
      shell.close();
    }
  });

  // From here, nothing connects to B: its idle limit runs while A's checks go on.
  it("lets go of the second session", async () => {
    await env.restart();
    expect(env.manager.get(b)?.state).toBe("running");
  });

  // Spec 0001 AC-5: Claude Code answers, and gh and git push work, with no sign-in prompt
  it(
    "runs Claude Code with the API key, and gh and git with the token, without a sign-in",
    async () => {
      screenA = await env.attach(a);
      await expect
        .poll(() => screenA.text(), { timeout: 3 * MINUTE, interval: 2_000 })
        .toMatch(/Claude Code/i);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      // Spec 0001 AC-4, AC-5: Claude Code opens on its prompt, with no question to answer first
      expectNoQuestion(screenA);

      const x = randomInt(10_000, 40_000);
      const y = randomInt(10_000, 40_000);
      await env.type(a, `What is ${x} plus ${y}? Reply with only the number.`);
      await expect
        .poll(() => screenA.text(), { timeout: 3 * MINUTE, interval: 2_000 })
        .toContain(String(x + y));

      // "!" runs a command in Claude Code's own environment, as its tools would.
      await env.type(a, `!gh api user --jq '"gh-user=" + .login'`);
      await expect
        .poll(() => screenA.text(), { timeout: MINUTE, interval: 2_000 })
        .toContain(`gh-user=${env.identity.login}`);

      const done = randomInt(1e6, 1e7);
      await env.type(
        a,
        `!git switch -c ${branch} && git commit --allow-empty -m "Cloud Coding Contraptions live test" && ` +
          `GIT_TERMINAL_PROMPT=0 git push -u origin ${branch} && echo "pushed-$((${done} + 1))"`,
      );
      await expect
        .poll(() => screenA.text(), { timeout: 2 * MINUTE, interval: 2_000 })
        .toContain(`pushed-${done + 1}`);
      const commit = await github(config!, "GET", `/repos/${config!.repo}/commits/${branch}`);
      expect(commit.status).toBe(200);
      expect(commit.body).toMatchObject({
        commit: { author: { name: env.identity.name, email: env.identity.email } },
      });
    },
    10 * MINUTE,
  );

  // Spec 0001 AC-6: only the app's session key gets in, and only from the Developer's IP
  it(
    "refuses passwords and other keys, and SSH from any other address",
    async () => {
      const host = env.publicIp(a);
      const hostKey = env.hostKey(a);
      expect(await tryLogin(host, hostKey, { password: "not-the-password" })).toBe("refused");
      const otherKey = generateKeyPair("someone else");
      expect(await tryLogin(host, hostKey, { privateKey: otherKey.privateKey })).toBe("refused");

      expect(await env.sshFlow(a, await env.realIp())).toBe("Allow");
      expect(await env.sshFlow(a, DOC_IP)).toBe("Deny");
    },
    10 * MINUTE,
  );

  // Spec 0001 AC-7: the tokens are only in memory on the VM
  it(
    "keeps the tokens off the VM's disk, with no swap",
    async () => {
      const shell = await env.shell(a);
      try {
        const swap = await shell.exec("swapon --show --noheadings; tail -n +2 /proc/swaps");
        expect(swap.stdout.trim()).toBe("");
        const secrets = await shell.exec("findmnt -n -o FSTYPE --target /run/ccc");
        expect(secrets.stdout.trim()).toBe("tmpfs");

        // Every file on every disk filesystem. The values go on stdin, into memory-only /dev/shm.
        const search = await shell.exec(
          `sudo bash -c 'f=$(mktemp -p /dev/shm); trap "rm -f $f" EXIT; cat > "$f"; ` +
            `findmnt -rn -o TARGET -t ext2,ext3,ext4,xfs,btrfs,vfat | ` +
            `xargs -r -I{} find {} -xdev -type f -print0 | xargs -0 -r grep -lsF -f "$f"; ` +
            `echo "searched=$?"'`,
          `${config!.anthropicApiKey}\n${config!.githubToken}\n`,
        );
        // grep's 1 means no file matched; xargs reports it as 123.
        expect(search.stdout.trim()).toBe("searched=123");
      } finally {
        shell.close();
      }
    },
    20 * MINUTE,
  );

  // Spec 0001 AC-16: when the computer's IP changes, the rule follows and the terminal reconnects
  it(
    "points the SSH rule back at the computer's IP, and reconnects by itself",
    async () => {
      const realIp = await env.realIp();
      // Opened before the rule changes: an open connection outlives it.
      const shell = await env.shell(a);
      env.ip.override = DOC_IP;
      expect(
        await env.manager.prepare({ subscriptionId: config!.subscriptionId, region: REGION }),
      ).toEqual({ state: "ready" });
      expect(await env.sshRuleSource()).toBe(`${DOC_IP}/32`);

      // The computer is back on its real address, and its connections to the VM drop.
      env.ip.override = undefined;
      const before = screenA.raw.length;
      await shell.exec("sudo pkill -KILL -f '^sshd(-session)?: dev@'").catch(() => undefined);
      shell.close();

      await expect
        .poll(() => env.sshRuleSource(), { timeout: 3 * MINUTE, interval: 5_000 })
        .toBe(`${realIp}/32`);
      await expect
        .poll(() => screenA.raw.length, { timeout: 3 * MINUTE, interval: 2_000 })
        .toBeGreaterThan(before + 100);
      const n = randomInt(1e6, 1e7);
      expectNoQuestion(screenA);
      await env.type(a, `!echo "still-here-$((${n} + 1))"`);
      await expect
        .poll(() => screenA.text(), { timeout: MINUTE, interval: 2_000 })
        .toContain(`still-here-${n + 1}`);
      expect(env.manager.get(a)).toMatchObject({ state: "running", error: null });
    },
    10 * MINUTE,
  );

  // Spec 0001 AC-14: with no client connected, the VM deallocates itself after the idle limit
  it(
    "deallocates the idle second session by itself",
    async () => {
      await expect
        .poll(() => env.powerState(b), { timeout: 35 * MINUTE, interval: 30_000 })
        .toBe("PowerState/deallocated");
      // The first session, with a two-hour limit, keeps running.
      expect(await env.powerState(a)).toBe("PowerState/running");
    },
    40 * MINUTE,
  );

  // Spec 0001 AC-11: closing deletes everything the session made
  it(
    "deletes everything tagged with each session, and its role assignment, on close",
    async () => {
      for (const id of [a, b]) {
        const result = await env.manager.close(id);
        if ("work" in result) await env.manager.closeChoice(id, "discard");
        await env.waitForGone(id, 20 * MINUTE);
        // Azure's lists lag its deletes by a while: wait for them to catch up (T48).
        const lag = { timeout: 5 * MINUTE, interval: 15_000 };
        await expect.poll(() => env.tagged(id), lag).toEqual([]);
        await expect.poll(() => env.roleAssignments(principals[id]!), lag).toEqual([]);
      }
    },
    55 * MINUTE,
  );
});
