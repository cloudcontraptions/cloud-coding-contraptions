import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCommand } from "./commands";
import { commit, git, makeRepo, SESSION_NAME } from "./test-repo";
import { testSystem, type TestSystem } from "./test-system";
import { pushWip } from "./wip";

let sys: TestSystem;
afterEach(() => sys.cleanup());

const WIP = `wip/${SESSION_NAME}`;

function hook(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

describe("push-wip", () => {
  // Spec 0001 AC-10: the changes are committed and pushed to wip/<session name>
  it("pushes every change, including untracked and deleted files, to the wip branch", async () => {
    sys = testSystem();
    const { dir, remote } = await makeRepo(sys);
    const head = await git(sys, dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "README.md"), "changed\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    writeFileSync(join(dir, "debug.log"), "ignored\n");
    unlinkSync(join(dir, "old.txt"));
    const result = await pushWip(sys);
    expect(result.pushed).toEqual([
      { from: "main", to: WIP, commit: expect.stringMatching(/^[0-9a-f]{40}$/) },
    ]);
    const files = (await git(sys, remote, "ls-tree", "-r", "--name-only", WIP)).split("\n");
    expect(files.sort()).toEqual([".gitignore", "README.md", "new.txt"]);
    expect(await git(sys, remote, "show", `${WIP}:README.md`)).toBe("changed");
    expect(await git(sys, remote, "rev-parse", `${WIP}^`)).toBe(head);
    expect(await git(sys, remote, "log", "-1", "--format=%an <%ae>", WIP)).toBe(
      "Ada <ada@example.com>",
    );
    // The Developer's branch and files are left as they were.
    expect(await git(sys, dir, "rev-parse", "HEAD")).toBe(head);
    expect(await git(sys, dir, "status", "--porcelain")).toContain("?? new.txt");
  });

  // Spec 0001 AC-10: unpushed commits on the current branch go to the wip branch
  it("pushes unpushed commits on the current branch when nothing else changed", async () => {
    sys = testSystem();
    const { dir, remote } = await makeRepo(sys);
    const sha = await commit(sys, dir, "a.txt", "unpushed");
    await pushWip(sys);
    expect(await git(sys, remote, "rev-parse", WIP)).toBe(sha);
  });

  // Spec 0001 AC-10: other local branches with unpushed commits go to wip/<session name>--<branch>
  it("pushes other branches and stashes to their own wip branches", async () => {
    sys = testSystem();
    const { dir, remote } = await makeRepo(sys);
    await git(sys, dir, "switch", "-q", "-c", "feature/upload");
    const feature = await commit(sys, dir, "b.txt", "on feature");
    await git(sys, dir, "switch", "-q", "main");
    writeFileSync(join(dir, "README.md"), "stashed\n");
    await git(sys, dir, "stash", "push", "-q", "-m", "try this");
    const stash = await git(sys, dir, "rev-parse", "stash@{0}");
    const result = await pushWip(sys);
    expect(result.pushed.map((p) => p.to).sort()).toEqual([
      `${WIP}--feature/upload`,
      `${WIP}--stash-0`,
    ]);
    expect(await git(sys, remote, "rev-parse", `${WIP}--feature/upload`)).toBe(feature);
    expect(await git(sys, remote, "rev-parse", `${WIP}--stash-0`)).toBe(stash);
    expect(
      (await sys.run("git", ["rev-parse", "--verify", "-q", WIP], { cwd: remote })).code,
    ).not.toBe(0);
  });

  // Spec 0001 AC-10: the repo's hooks can't stop the wip push
  it("skips the repo's commit and push hooks", async () => {
    sys = testSystem();
    const { dir, remote } = await makeRepo(sys);
    hook(join(dir, ".git", "hooks"), "pre-commit", "exit 1");
    hook(join(dir, ".git", "hooks"), "pre-push", "exit 1");
    writeFileSync(join(dir, "new.txt"), "new\n");
    await pushWip(sys);
    expect(await git(sys, remote, "show", `${WIP}:new.txt`)).toBe("new");
  });

  // Spec 0001 AC-10: if the push fails, git's message is reported
  it("reports a rejected push with git's message", async () => {
    sys = testSystem();
    const { dir, remote } = await makeRepo(sys);
    hook(join(remote, "hooks"), "pre-receive", "echo 'denied by policy' >&2; exit 1");
    writeFileSync(join(dir, "new.txt"), "new\n");
    await expect(pushWip(sys)).rejects.toThrow(/denied by policy/);
    const viaCli = await runCommand(sys, ["push-wip"]);
    expect(viaCli.code).toBe(1);
    expect(JSON.parse(viaCli.output)).toEqual({
      ok: false,
      error: expect.stringContaining("denied by policy"),
    });
  });

  it("pushes nothing when there's nothing to save", async () => {
    sys = testSystem();
    await makeRepo(sys);
    expect(await pushWip(sys)).toEqual({ ok: true, pushed: [] });
  });
});
