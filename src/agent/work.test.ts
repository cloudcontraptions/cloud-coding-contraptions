import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commit, git, makeRepo } from "./test-repo";
import { testSystem, type TestSystem } from "./test-system";
import { listWork } from "./work";

let sys: TestSystem;
afterEach(() => sys.cleanup());

describe("work", () => {
  // Spec 0001 AC-9: a clean repo has nothing to save
  it("reports nothing for a clean repo", async () => {
    sys = testSystem();
    await makeRepo(sys);
    expect(await listWork(sys)).toEqual({
      ok: true,
      branch: "main",
      clean: true,
      changed: [],
      changedTotal: 0,
      unpushed: [],
      stashes: [],
    });
  });

  // Spec 0001 AC-9: the app lists the changed files
  it("lists changed, deleted and untracked files, but not ignored ones", async () => {
    sys = testSystem();
    const { dir } = await makeRepo(sys);
    writeFileSync(join(dir, "README.md"), "changed\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    writeFileSync(join(dir, "debug.log"), "ignored\n");
    unlinkSync(join(dir, "old.txt"));
    const work = await listWork(sys);
    expect(work.clean).toBe(false);
    expect(work.changed).toEqual([
      { path: "README.md", status: "M" },
      { path: "new.txt", status: "??" },
      { path: "old.txt", status: "D" },
    ]);
    expect(work.changedTotal).toBe(3);
  });

  // Spec 0001 AC-9: the app lists unpushed commits on any local branch
  it("lists commits on any local branch that aren't on the remote", async () => {
    sys = testSystem();
    const { dir } = await makeRepo(sys);
    await commit(sys, dir, "a.txt", "on main");
    await git(sys, dir, "switch", "-q", "-c", "feature");
    await commit(sys, dir, "b.txt", "on feature");
    await git(sys, dir, "switch", "-q", "-c", "nothing-new", "origin/main");
    const work = await listWork(sys);
    expect(work.branch).toBe("nothing-new");
    expect(work.clean).toBe(false);
    expect(work.unpushed).toEqual([
      {
        branch: "feature",
        count: 2,
        commits: [
          expect.objectContaining({ subject: "on feature" }),
          expect.objectContaining({ subject: "on main" }),
        ],
      },
      { branch: "main", count: 1, commits: [expect.objectContaining({ subject: "on main" })] },
    ]);
  });

  // Spec 0001 AC-9: stashes count as unsaved work
  it("lists stashes", async () => {
    sys = testSystem();
    const { dir } = await makeRepo(sys);
    writeFileSync(join(dir, "README.md"), "stashed\n");
    await git(sys, dir, "stash", "push", "-q", "-m", "try this");
    const work = await listWork(sys);
    expect(work.changed).toEqual([]);
    expect(work.clean).toBe(false);
    expect(work.stashes).toEqual([{ index: 0, subject: expect.stringContaining("try this") }]);
  });

  it("caps the file list and gives the total", async () => {
    sys = testSystem();
    const { dir } = await makeRepo(sys);
    for (let i = 0; i < 260; i++) writeFileSync(join(dir, `f${i}.txt`), "x");
    const work = await listWork(sys);
    expect(work.changed).toHaveLength(200);
    expect(work.changedTotal).toBe(260);
  });
});
