import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git } from "./helpers/github";
import { remoteTranscriptDir } from "../../src/core/sessions/transcript";
import { SECRET_NAMES, sessionKeySecret } from "../../src/core/secrets/secret-store";
import { loadSettings, saveSettings } from "../../src/core/store/settings";
import {
  CLAUDE_CREDENTIAL,
  LOGIN_CODE,
  loginThroughTerminal,
  makeSessionEnv,
  SECRET_VALUES,
  type SessionEnv,
} from "./helpers/session-env";

let env: SessionEnv;
afterEach(async () => env.cleanup());

async function running(): Promise<{ id: string; name: string }> {
  const { sessionId } = await env.manager.open("o/r");
  const session = await env.waitFor(sessionId, ["running", "failed"]);
  expect(session.state).toBe("running");
  return { id: sessionId, name: session.name };
}

function change(id: string, file = "notes.txt", text = "work in progress\n"): void {
  writeFileSync(env.provider.vmPath(id, `/home/dev/work/o/r/${file}`), text);
}

/** A ref in the bare "GitHub" repo, or undefined. */
function remoteRef(ref: string): string | undefined {
  try {
    return git(
      env.dir,
      env.dir,
      "--git-dir",
      env.github.repo("o/r"),
      "rev-parse",
      "--verify",
      "--quiet",
      ref,
    );
  } catch {
    return undefined;
  }
}

function nothingLeft(id: string): void {
  expect(env.provider.sessionIds()).not.toContain(id);
  expect(env.secrets.has(`session-key-${id}`)).toBe(false);
  expect(env.manager.get(id)).toBeUndefined();
}

/**
 * What Claude Code records when a command prints the session's secrets (`env`, say): in the main
 * transcript, and in a subagent's.
 */
function printSecrets(id: string): void {
  const dir = remoteTranscriptDir("o/r");
  const printed = SECRET_VALUES.map((value, i) => `VAR${i}=${value}`).join("\n");
  const line = `${JSON.stringify({ type: "tool_result", content: printed })}\n`;
  mkdirSync(env.provider.vmPath(id, `${dir}/fake-session/subagents`), { recursive: true });
  appendFileSync(env.provider.vmPath(id, `${dir}/fake-session.jsonl`), line);
  writeFileSync(env.provider.vmPath(id, `${dir}/fake-session/subagents/agent-1.jsonl`), line);
}

/** Every file under the folder, except the fake cloud's VM disks. */
function profileFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => !file.startsWith(join(dir, "cloud")));
}

function expectNoSecretIn(dir: string): void {
  for (const file of profileFiles(dir)) {
    const content = readFileSync(file);
    for (const value of SECRET_VALUES) {
      expect(content.includes(value), `${value} in ${file}`).toBe(false);
    }
  }
}

describe("closing a session", () => {
  beforeEach(async () => (env = await makeSessionEnv()));

  // Spec 0001 AC-11: with nothing unsaved, closing saves the transcript and deletes everything
  it("with no unsaved work, saves the transcript and deletes everything it created", async () => {
    const { id, name } = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(id, "remember this prompt\r");
    await expect.poll(() => screen.text).toContain("You said: remember this prompt");

    expect(await env.manager.close(id)).toEqual({ closing: true });
    await env.waitForGone(id);
    nothingLeft(id);
    const transcript = join(env.dir, "transcripts", name, "fake-session.jsonl");
    expect(readFileSync(transcript, "utf8")).toContain("remember this prompt");
    expect(env.events.at(-1)).toMatchObject({ id, state: "deleted" });
  });

  // Spec 0001 AC-3: the saved transcript holds none of the session's secrets
  it("removes the API key, the GitHub token and the variables from the saved transcript", async () => {
    const { id, name } = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(id, "show me the environment\r");
    await expect.poll(() => screen.text).toContain("You said: show me the environment");
    printSecrets(id);

    await env.manager.close(id);
    await env.waitForGone(id);
    const saved = join(env.dir, "transcripts", name);
    const main = readFileSync(join(saved, "fake-session.jsonl"), "utf8");
    expect(main).toContain("show me the environment");
    expect(main).toContain("VAR0=[redacted]");
    expect(
      readFileSync(join(saved, "fake-session", "subagents", "agent-1.jsonl"), "utf8"),
    ).toContain("VAR3=[redacted]");
    expectNoSecretIn(env.dir);
  });

  // Spec 0001 AC-3: after a restart the app hasn't seen the session's secrets yet, and still
  // removes them
  it("removes the secrets when the session is closed after the app restarts", async () => {
    const { id, name } = await running();
    printSecrets(id);
    await env.manager.shutdown();

    const restarted = env.newManager();
    await restarted.start();
    await restarted.close(id);
    await env.waitForGone(id, restarted);
    expect(
      readFileSync(join(env.dir, "transcripts", name, "fake-session.jsonl"), "utf8"),
    ).toContain("VAR1=[redacted]");
    expectNoSecretIn(env.dir);
  });

  it("closes a session whose Claude Code never wrote a transcript", async () => {
    const { id, name } = await running();
    expect(await env.manager.close(id)).toEqual({ closing: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(existsSync(join(env.dir, "transcripts", name))).toBe(false);
  });

  // Spec 0001 AC-9: unsaved work is listed and nothing is deleted
  it("with unsaved work, lists the files and commits and deletes nothing", async () => {
    const { id } = await running();
    change(id);
    const repo = env.provider.vmPath(id, "/home/dev/work/o/r");
    git(repo, env.provider.vmPath(id, "/home/dev"), "checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "feature.txt"), "feature\n");
    git(repo, env.provider.vmPath(id, "/home/dev"), "add", "feature.txt");
    git(repo, env.provider.vmPath(id, "/home/dev"), "commit", "-qm", "Add the feature");

    const result = await env.manager.close(id);
    expect(result).toMatchObject({
      work: {
        clean: false,
        changed: [{ path: "notes.txt", status: "??" }],
        unpushed: [{ branch: "feature", count: 1, commits: [{ subject: "Add the feature" }] }],
      },
    });
    expect(env.manager.get(id)).toMatchObject({ state: "closing", work: { clean: false } });
    expect(env.provider.sessionIds()).toContain(id);
  });

  // Spec 0001 AC-9: Claude Code exiting starts the same check
  it("checks for unsaved work when Claude Code exits", async () => {
    const { id } = await running();
    change(id);
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(id, "/exit\r");
    await expect
      .poll(() => env.manager.get(id)?.work)
      .toMatchObject({ changed: [{ path: "notes.txt" }] });
    expect(env.manager.get(id)!.state).toBe("closing");
    expect(env.provider.sessionIds()).toContain(id);
  });

  // Spec 0001 AC-11: Claude Code exiting with nothing unsaved closes the session
  it("closes the session when Claude Code exits with nothing unsaved", async () => {
    const { id } = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(id, "/exit\r");
    await env.waitForGone(id);
    nothingLeft(id);
  });

  // Spec 0001 AC-10: the work reaches GitHub before the VM is deleted
  it("pushes to wip/<session name>, then deletes", async () => {
    const { id, name } = await running();
    change(id, "notes.txt", "pushed work\n");
    await env.manager.close(id);
    expect(await env.manager.closeChoice(id, "push")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(remoteRef(`refs/heads/wip/${name}`)).toBeDefined();
    const pushed = git(
      env.dir,
      env.dir,
      "--git-dir",
      env.github.repo("o/r"),
      "show",
      `wip/${name}:notes.txt`,
    );
    expect(pushed).toBe("pushed work");
  });

  // Spec 0001 AC-10: the close dialog keeps the work, marked as pushing, until the push ends
  it("keeps the work on the session, marked as pushing, until the push ends", async () => {
    const { id, name } = await running();
    change(id);
    await env.manager.close(id);
    const release = env.provider.hold("push-wip");
    const choice = env.manager.closeChoice(id, "push");
    await expect
      .poll(() => env.manager.get(id))
      .toMatchObject({ state: "closing", pushing: true, work: { clean: false } });
    // While it pushes, no other choice is taken.
    await expect(env.manager.closeChoice(id, "keep")).rejects.toMatchObject({
      reason: "not-running",
    });
    expect(remoteRef(`refs/heads/wip/${name}`)).toBeUndefined();
    release();
    expect(await choice).toEqual({ ok: true });
    expect(env.manager.get(id)?.work ?? null).toBeNull();
    await env.waitForGone(id);
    expect(remoteRef(`refs/heads/wip/${name}`)).toBeDefined();
  });

  // Spec 0001 AC-10: a failed push keeps the VM and the tab, and shows the error
  it("keeps the VM and the tab when the push is rejected, with the error", async () => {
    const { id, name } = await running();
    change(id);
    env.provider.failures["push-wip"] = "remote: rejected by a branch rule";
    await env.manager.close(id);
    const result = await env.manager.closeChoice(id, "push");
    expect(result).toEqual({ error: expect.stringContaining("rejected by a branch rule") });
    expect(env.manager.get(id)).toMatchObject({
      state: "running",
      error: expect.stringContaining("rejected by a branch rule"),
      work: null,
      pushing: false,
    });
    expect(env.provider.sessionIds()).toContain(id);
    expect(remoteRef(`refs/heads/wip/${name}`)).toBeUndefined();
    // The terminal still works.
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
  });

  // Spec 0001 AC-11: discarded work is deleted with the VM
  it("discards the work and deletes everything", async () => {
    const { id, name } = await running();
    change(id);
    await env.manager.close(id);
    expect(await env.manager.closeChoice(id, "discard")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(remoteRef(`refs/heads/wip/${name}`)).toBeUndefined();
  });

  // Spec 0001 AC-9: "Keep running" goes back to the session
  it("keeps running when asked, with the VM and the work untouched", async () => {
    const { id } = await running();
    change(id);
    await env.manager.close(id);
    expect(await env.manager.closeChoice(id, "keep")).toEqual({ ok: true });
    expect(env.manager.get(id)).toMatchObject({ state: "running", work: null });
    expect(existsSync(env.provider.vmPath(id, "/home/dev/work/o/r/notes.txt"))).toBe(true);
  });

  it("refuses a choice when the session isn't closing", async () => {
    const { id } = await running();
    await expect(env.manager.closeChoice(id, "discard")).rejects.toMatchObject({
      reason: "not-running",
    });
    expect(env.provider.sessionIds()).toContain(id);
  });

  it("closes a failed session's tab, deleting anything a failed cleanup left", async () => {
    env.provider.failures.clone = "fatal: repository not found";
    env.provider.failures.deleteSessionVm = "network unreachable";
    const { sessionId } = await env.manager.open("o/r");
    await expect.poll(() => env.manager.get(sessionId)?.error ?? "").toMatch(/couldn't delete/);
    delete env.provider.failures.deleteSessionVm;
    expect(await env.manager.close(sessionId)).toEqual({ closing: true });
    await env.waitForGone(sessionId);
    nothingLeft(sessionId);
  });

  // Spec 0001 AC-11: a close that can't delete says so, and closing again retries
  it("keeps a session whose delete failed as deleting, with the reason, and retries on the next close", async () => {
    const { id } = await running();
    env.provider.failures.deleteSessionVm = "network unreachable";
    await env.manager.close(id);
    await expect
      .poll(() => env.manager.get(id))
      .toMatchObject({ state: "deleting", error: expect.stringContaining("network unreachable") });
    delete env.provider.failures.deleteSessionVm;
    await env.manager.close(id);
    await env.waitForGone(id);
    nothingLeft(id);
  });

  // Spec 0001 AC-11: a sign-in that can't see the subscription deletes nothing, and says so
  it("keeps a session closed while the sign-in can't see its subscription, and deletes it once it can", async () => {
    const { id } = await running();
    env.provider.hiddenSubscriptions.add(env.account().subscriptionId);
    await env.manager.close(id);
    await expect
      .poll(() => env.manager.get(id))
      .toMatchObject({
        state: "deleting",
        error: expect.stringContaining("can't see subscription"),
      });
    expect(env.provider.sessionIds()).toContain(id);
    expect(env.secrets.has(`session-key-${id}`)).toBe(true);
    env.provider.hiddenSubscriptions.clear();
    await env.manager.close(id);
    await env.waitForGone(id);
    nothingLeft(id);
  });
});

describe("closing a session whose transcript can't be saved", () => {
  beforeEach(async () => (env = await makeSessionEnv()));

  /** A running session whose Claude Code wrote a transcript, and a transcripts folder that's a file. */
  async function unsaveable(): Promise<{ id: string; name: string }> {
    const session = await running();
    const screen = await env.attach(session.id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(session.id, "a prompt\r");
    await expect.poll(() => screen.text).toContain("You said: a prompt");
    writeFileSync(join(env.dir, "transcripts"), "not a folder");
    return session;
  }

  // Spec 0001 AC-11: a transcript that can't be saved keeps the VM, and offers Delete without
  // saving, so the session can always be closed
  it("keeps the VM and offers Delete without saving, which deletes everything", async () => {
    const { id } = await unsaveable();
    expect(await env.manager.close(id)).toEqual({ closing: true });
    await expect
      .poll(() => env.manager.get(id))
      .toMatchObject({
        state: "running",
        saveFailed: true,
        error: expect.stringContaining("transcript couldn't be saved"),
      });
    expect(env.provider.sessionIds()).toContain(id);

    expect(await env.manager.closeChoice(id, "delete")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
  });

  // Spec 0001 AC-9: work made after the failed close is never deleted without asking
  it("refuses Delete without saving once the session has unsaved work again", async () => {
    const { id } = await unsaveable();
    await env.manager.close(id);
    await expect.poll(() => env.manager.get(id)).toMatchObject({ saveFailed: true });
    change(id);

    await expect(env.manager.closeChoice(id, "delete")).rejects.toThrow(/unsaved work/);
    expect(env.manager.get(id)).toMatchObject({ state: "running", saveFailed: false });
    expect(env.provider.sessionIds()).toContain(id);
  });

  // Spec 0001 AC-9: when the VM can't be reached to check for unsaved work again, Delete without
  // saving deletes nothing: Claude Code may have made work since the failed save (T47)
  it("keeps the session when the VM can't be reached to check for unsaved work again", async () => {
    const { id } = await unsaveable();
    await env.manager.close(id);
    await expect.poll(() => env.manager.get(id)).toMatchObject({ saveFailed: true });
    const allowed = env.provider.sshAllowedFrom;
    env.provider.sshAllowedFrom = "198.51.100.99";
    env.provider.dropConnections(id);

    await expect(env.manager.closeChoice(id, "delete")).rejects.toThrow(
      /couldn't reach the VM to check for unsaved work/,
    );
    expect(env.manager.get(id)).toMatchObject({
      state: "running",
      saveFailed: false,
      error: expect.stringMatching(/couldn't reach the VM.*Close the tab to try again/s),
    });
    expect(env.provider.sessionIds()).toContain(id);

    // Once the VM answers again, closing goes as before (T40).
    env.provider.sshAllowedFrom = allowed;
    expect(await env.manager.close(id)).toEqual({ closing: true });
    await expect.poll(() => env.manager.get(id)).toMatchObject({ saveFailed: true });
    expect(await env.manager.closeChoice(id, "delete")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
  });

  it("saves the transcript and deletes the VM when closed again once it can be saved", async () => {
    const { id, name } = await unsaveable();
    await env.manager.close(id);
    await expect.poll(() => env.manager.get(id)).toMatchObject({ saveFailed: true });
    rmSync(join(env.dir, "transcripts"));

    await env.manager.close(id);
    await env.waitForGone(id);
    nothingLeft(id);
    expect(
      readFileSync(join(env.dir, "transcripts", name, "fake-session.jsonl"), "utf8"),
    ).toContain("a prompt");
  });
});

describe("closing a session whose VM stopped while the app wasn't connected", () => {
  beforeEach(async () => (env = await makeSessionEnv()));

  // Spec 0001 AC-11: closing a session whose VM stopped itself while the app held no connection
  // to it starts the VM, checks the work, then saves and deletes, as for a stopped session
  it.each([
    ["deallocated itself", true],
    ["was shut down but is still allocated", false],
  ])(
    "starts a VM that %s, finds nothing unsaved, and deletes everything",
    async (_, deallocate) => {
      const { id } = await running();
      await env.provider.stopVm(id, { deallocate });
      // Nothing was attached, so the app hasn't noticed.
      expect(env.manager.get(id)).toMatchObject({ state: "running" });

      expect(await env.manager.close(id)).toEqual({ closing: true });
      await env.waitForGone(id);
      nothingLeft(id);
    },
  );

  // Spec 0001 AC-9: its unsaved work is listed, never offered for deleting unchecked
  it("starts the VM and lists its unsaved work", async () => {
    const { id } = await running();
    change(id);
    await env.provider.stopVm(id);

    expect(await env.manager.close(id)).toMatchObject({ work: { clean: false } });
    expect(env.manager.get(id)).toMatchObject({ state: "closing" });
    expect(env.provider.powerState(id)).toBe("running");
  });

  // Spec 0001 AC-10, AC-14: the stop emptied the VM's memory-only storage, so the app writes the
  // secrets again before the wip push, which needs the GitHub token (T46)
  it("starts the VM, then pushes its unsaved work to wip/<session name> and deletes everything", async () => {
    const { id, name } = await running();
    change(id, "notes.txt", "work from before the stop\n");
    await env.provider.stopVm(id);

    expect(await env.manager.close(id)).toMatchObject({ work: { clean: false } });
    expect(await env.manager.closeChoice(id, "push")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(remoteRef(`refs/heads/wip/${name}`)).toBeDefined();
  });

  // Spec 0001 AC-11: a VM deleted outside the app has what it left deleted, and is forgotten
  it("deletes what a session left when its VM was deleted outside the app, and forgets it", async () => {
    const { id } = await running();
    await env.provider.deleteSessionVm(env.account(), id);

    expect(await env.manager.close(id)).toEqual({ closing: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(env.logLines.join("\n")).toMatch(new RegExp(`${id}.*no longer exists`));
  });
});

describe("closing a session whose work can't be checked", () => {
  beforeEach(async () => (env = await makeSessionEnv()));

  /**
   * Points the repo's .git at a folder that doesn't exist, so git fails in it (as with a damaged
   * repo) without looking in a parent folder. Returns the repair.
   */
  function breakRepo(id: string): () => void {
    const repo = env.provider.vmPath(id, "/home/dev/work/o/r");
    renameSync(join(repo, ".git"), join(repo, ".git-moved"));
    writeFileSync(join(repo, ".git"), "gitdir: /nonexistent\n");
    return () => {
      rmSync(join(repo, ".git"));
      renameSync(join(repo, ".git-moved"), join(repo, ".git"));
    };
  }

  // Spec 0001 AC-11: a check for unsaved work that keeps failing on a VM the app can reach keeps
  // the session and offers Delete without saving, which still saves the transcript
  it("keeps the VM and offers Delete without saving, which saves the transcript and deletes everything", async () => {
    const { id, name } = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(id, "a prompt\r");
    await expect.poll(() => screen.text).toContain("You said: a prompt");
    breakRepo(id);

    await expect(env.manager.close(id)).rejects.toThrow(/couldn't check for unsaved work/);
    expect(env.manager.get(id)).toMatchObject({
      state: "running",
      checkFailed: true,
      error: expect.stringContaining("couldn't check for unsaved work"),
    });
    expect(env.provider.sessionIds()).toContain(id);

    expect(await env.manager.closeChoice(id, "delete")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(
      readFileSync(join(env.dir, "transcripts", name, "fake-session.jsonl"), "utf8"),
    ).toContain("a prompt");
  });

  // Spec 0001 AC-9: once the work can be checked again, what it finds is never deleted unasked
  it("refuses Delete without saving once the work can be checked and some is unsaved", async () => {
    const { id } = await running();
    const repair = breakRepo(id);
    await expect(env.manager.close(id)).rejects.toThrow(/couldn't check for unsaved work/);
    repair();
    change(id);

    await expect(env.manager.closeChoice(id, "delete")).rejects.toThrow(/unsaved work/);
    expect(env.manager.get(id)).toMatchObject({ state: "running", checkFailed: false });
    expect(env.provider.sessionIds()).toContain(id);
  });

  it("checks the work as before once the repo works again", async () => {
    const { id } = await running();
    const repair = breakRepo(id);
    await expect(env.manager.close(id)).rejects.toThrow(/couldn't check for unsaved work/);
    repair();
    change(id);

    expect(await env.manager.close(id)).toMatchObject({ work: { clean: false } });
    expect(env.manager.get(id)).toMatchObject({ state: "closing", checkFailed: false });
    await expect(env.manager.closeChoice(id, "delete")).rejects.toThrow(/isn't waiting/);
  });
});

describe("closing a session that's still starting", () => {
  beforeEach(async () => (env = await makeSessionEnv({ setupStepMs: 300 })));

  it("stops the start and deletes what it created", async () => {
    const { sessionId } = await env.manager.open("o/r");
    await env.waitFor(sessionId, ["preparing"]);
    expect(await env.manager.close(sessionId)).toEqual({ closing: true });
    await env.waitForGone(sessionId);
    nothingLeft(sessionId);
  });
});

describe("closing a session the app can't reach", () => {
  beforeEach(async () => (env = await makeSessionEnv()));

  /** The VM's firewall drops this computer's SSH, and the open connection with it. */
  function unreachable(id: string): void {
    env.provider.sshAllowedFrom = "198.51.100.99";
    env.provider.dropConnections(id);
  }

  // Spec 0001 AC-11: when the work can't be checked, closing offers "Delete without saving", which
  // deletes everything without a transcript
  it("offers Delete without saving, which deletes everything created for it", async () => {
    const { id, name } = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(id, "a prompt\r");
    await expect.poll(() => screen.text).toContain("You said: a prompt");
    unreachable(id);

    expect(await env.manager.close(id)).toEqual({
      unreachable: expect.stringMatching(/couldn't reach the VM to check for unsaved work/),
    });
    expect(env.manager.get(id)).toMatchObject({ state: "running" });
    expect(env.provider.sessionIds()).toContain(id);

    expect(await env.manager.closeChoice(id, "delete")).toEqual({ ok: true });
    await env.waitForGone(id);
    nothingLeft(id);
    expect(existsSync(join(env.dir, "transcripts", name))).toBe(false);
  });

  it("refuses Delete without saving while the app can still check the work", async () => {
    const { id } = await running();
    await expect(env.manager.closeChoice(id, "delete")).rejects.toThrow(/isn't waiting/);
    expect(env.provider.sessionIds()).toContain(id);
    expect(env.manager.get(id)).toMatchObject({ state: "running" });
  });

  it("checks the work again once the VM can be reached", async () => {
    const { id } = await running();
    unreachable(id);
    expect(await env.manager.close(id)).toHaveProperty("unreachable");
    env.provider.sshAllowedFrom = "203.0.113.7";
    change(id);
    expect(await env.manager.close(id)).toMatchObject({ work: { clean: false } });
    await expect(env.manager.closeChoice(id, "delete")).rejects.toThrow(/isn't waiting/);
  });

  // Spec 0001 AC-11: a VM with no record here whose delete fails says why, and closing retries
  it("shows why an orphan's VM couldn't be deleted, and deletes it when closed again", async () => {
    env.provider.seedVm({ ...env.account(), sessionId: "orphan01" });
    await env.manager.start();
    env.provider.failures.deleteSessionVm = "Azure said no";

    expect(await env.manager.close("orphan01")).toEqual({ closing: true });
    await expect
      .poll(() => env.manager.get("orphan01")?.error)
      .toMatch(/couldn't delete this VM: Azure said no/);
    expect(env.events.at(-1)).toMatchObject({ id: "orphan01", orphan: true });

    delete env.provider.failures.deleteSessionVm;
    expect(await env.manager.close("orphan01")).toEqual({ closing: true });
    await env.waitForGone("orphan01");
    expect(env.provider.sessionIds()).toEqual([]);
  });
});

describe("closing a subscription session the Developer signed in to", () => {
  beforeEach(async () => {
    env = await makeSessionEnv();
    saveSettings(env.db, { ...loadSettings(env.db), claudeAuth: "subscription" });
  });

  // Spec 0002 AC-6: the Claude sign-in existed only on the VM. After the close, it's in none of
  // the app's settings, stored data, logs, secrets or the saved transcript
  it("leaves the Claude sign-in in nothing the app keeps", async () => {
    const { id, name } = await running();
    const screen = await env.attach(id);
    await expect.poll(() => screen.text).toContain("Not logged in");
    await loginThroughTerminal(env, id, screen);
    env.manager.input(id, "a prompt after signing in\r");
    await expect.poll(() => screen.text).toContain("You said: a prompt after signing in");

    await env.manager.close(id);
    await env.waitForGone(id);
    nothingLeft(id);
    const saved = readFileSync(join(env.dir, "transcripts", name, "fake-session.jsonl"), "utf8");
    expect(saved).toContain("a prompt after signing in");

    const signIn = [LOGIN_CODE, CLAUDE_CREDENTIAL];
    for (const file of profileFiles(env.dir)) {
      const content = readFileSync(file);
      for (const value of signIn)
        expect(content.includes(value), `${value} in ${file}`).toBe(false);
    }
    const log = env.logLines.join("\n");
    for (const value of signIn) expect(log).not.toContain(value);
    for (const secret of [...Object.values(SECRET_NAMES), sessionKeySecret(id)]) {
      const value = env.secrets.get(secret) ?? "";
      for (const part of signIn) expect(value).not.toContain(part);
    }
  });
});
