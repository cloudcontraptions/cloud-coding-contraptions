import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configureClaude } from "./claude";
import { cloneRepo } from "./clone";
import { parseSetupStatus, status } from "./status";
import { testSystem, type TestSystem } from "./test-system";

let sys: TestSystem;
afterEach(() => sys?.cleanup());

const SESSION = {
  repo: "o/r",
  sessionName: "r-k7p2",
  gitName: "Ada",
  gitEmail: "ada@example.com",
  idleMinutes: 120,
};

describe("setup status", () => {
  // Spec 0001 AC-4: the tab can show each setup step as the VM installs its tools
  it("parses the step lines setup.sh writes", () => {
    expect(parseSetupStatus("")).toEqual({ steps: [], done: false });
    expect(parseSetupStatus("step base running\n")).toEqual({
      steps: [{ name: "base", state: "running" }],
      done: false,
    });
    const done = parseSetupStatus(
      "step base running\nstep base ok\nstep docker running\nstep docker failed\ndone failed docker\n",
    );
    expect(done).toEqual({
      steps: [
        { name: "base", state: "ok" },
        { name: "docker", state: "failed" },
      ],
      done: true,
      failed: "docker",
    });
    expect(parseSetupStatus("step base ok\ndone ok\ngarbage line\n")).toMatchObject({ done: true });
    expect(parseSetupStatus("step base ok\ndone ok\n").failed).toBeUndefined();
  });
});

describe("status", () => {
  it("reports setup, the clone and whether Claude Code is running", async () => {
    sys = testSystem({
      tmux: (args) => ({ code: args[0] === "has-session" ? 0 : 1, stdout: "", stderr: "" }),
    });
    writeFileSync(join(sys.paths.state, "setup-status"), "step base ok\ndone ok\n");
    expect(await status(sys)).toMatchObject({
      setup: { done: true },
      configured: false,
      cloned: false,
      claudeRunning: true,
    });
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    mkdirSync(join(sys.paths.home, "work", "o", "r", ".git"), { recursive: true });
    expect(await status(sys)).toMatchObject({ configured: true, cloned: true });
  });
});

describe("clone", () => {
  it("clones the repo into /home/dev/work/<owner>/<repo>, once", async () => {
    sys = testSystem();
    const bare = join(sys.root, "github", "o", "r.git");
    mkdirSync(bare, { recursive: true });
    await sys.run("git", ["init", "--bare", "-b", "main", bare]);
    const seed = join(sys.root, "seed");
    await sys.run("git", ["clone", bare, seed]);
    writeFileSync(join(seed, "README.md"), "hello\n");
    await sys.run("git", ["-C", seed, "add", "."]);
    await sys.run("git", [
      "-C",
      seed,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@e",
      "commit",
      "-qm",
      "seed",
    ]);
    await sys.run("git", ["-C", seed, "push", "-q", "origin", "HEAD:main"]);
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const first = await cloneRepo(sys);
    expect(first).toMatchObject({ ok: true, cloned: true });
    expect(await cloneRepo(sys)).toMatchObject({ ok: true, cloned: false });
  });

  it("reports a clone failure with git's message", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    await expect(cloneRepo(sys)).rejects.toThrow(/clone/i);
  });
});
