import { currentBranch, localBranches, openRepo, unpushedCount, type Repo } from "./repo";
import type { System } from "./system";

const MAX_FILES = 200;
const MAX_COMMITS = 20;

export interface WorkReport {
  ok: true;
  branch: string | null;
  clean: boolean;
  /** Changed, deleted and untracked files (not ignored ones), at most 200. */
  changed: { path: string; status: string }[];
  changedTotal: number;
  /** Local branches with commits no remote has, with up to 20 of those commits. */
  unpushed: { branch: string; count: number; commits: { sha: string; subject: string }[] }[];
  stashes: { index: number; subject: string }[];
}

async function changedFiles(repo: Repo): Promise<{ path: string; status: string }[]> {
  const out = await repo.git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (out.code !== 0) throw new Error(`git status failed: ${out.stderr.trim()}`);
  const entries = out.stdout.split("\0");
  const files: { path: string; status: string }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    files.push({ path: entry.slice(3), status: xy.trim() });
    // A rename or copy is followed by the original path.
    if (xy.includes("R") || xy.includes("C")) i++;
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** `work`: everything closing the session would lose. */
export async function listWork(sys: System): Promise<WorkReport> {
  const repo = openRepo(sys);
  const changed = await changedFiles(repo);
  const unpushed: WorkReport["unpushed"] = [];
  for (const branch of await localBranches(repo)) {
    const ref = `refs/heads/${branch}`;
    const count = await unpushedCount(repo, ref);
    if (count === 0) continue;
    const log = await repo.out([
      "log",
      `-n${MAX_COMMITS}`,
      "--format=%H%x1f%s",
      ref,
      "--not",
      "--remotes",
    ]);
    const commits = log
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha = "", subject = ""] = line.split("\x1f");
        return { sha, subject };
      });
    unpushed.push({ branch, count, commits });
  }
  const stashOut = await repo.out(["stash", "list", "--format=%gd%x1f%s"]);
  const stashes = stashOut
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", subject = ""] = line.split("\x1f");
      return { index: Number(/\{(\d+)\}/.exec(ref)?.[1] ?? 0), subject };
    });
  return {
    ok: true,
    branch: await currentBranch(repo),
    clean: changed.length === 0 && unpushed.length === 0 && stashes.length === 0,
    changed: changed.slice(0, MAX_FILES),
    changedTotal: changed.length,
    unpushed,
    stashes,
  };
}
