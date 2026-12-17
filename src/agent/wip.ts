import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { wipBranch, wipBranchFor } from "../core/sessions/names";
import {
  currentBranch,
  localBranches,
  openRepo,
  stashCount,
  unpushedCount,
  type Repo,
} from "./repo";
import type { System } from "./system";

export interface WipPush {
  /** The branch (or "HEAD", or "stash-<n>") the work came from. */
  from: string;
  /** The wip branch it went to. */
  to: string;
  commit: string;
}

/**
 * The working tree as a tree object, made through a temporary index so the Developer's own index,
 * branch and files are left exactly as they were.
 */
async function workingTree(sys: System, repo: Repo): Promise<string> {
  const realIndex = await repo.out(["rev-parse", "--git-path", "index"]);
  const indexPath = isAbsolute(realIndex) ? realIndex : join(repo.dir, realIndex);
  mkdirSync(sys.paths.state, { recursive: true });
  const temp = join(sys.paths.state, `wip-index-${process.pid}`);
  try {
    if (existsSync(indexPath)) copyFileSync(indexPath, temp);
    const env = { GIT_INDEX_FILE: temp };
    await repo.out(["add", "-A"], env);
    return await repo.out(["write-tree"], env);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * `push-wip`: saves everything closing the session would lose. The working tree (with untracked
 * files, without ignored ones) is committed on top of HEAD and pushed to wip/<session name>; other
 * branches with unpushed commits go to wip/<session name>--<branch>, and stashes to
 * wip/<session name>--stash-<n>. No hook runs, and one atomic push sends it all.
 */
export async function pushWip(sys: System): Promise<{ ok: true; pushed: WipPush[] }> {
  const repo = openRepo(sys);
  const name = repo.info.sessionName;
  const branch = await currentBranch(repo);
  const verified = await repo.git(["rev-parse", "--verify", "-q", "HEAD"]);
  const head = verified.code === 0 ? verified.stdout.trim() : null;
  const pushed: WipPush[] = [];

  const tree = await workingTree(sys, repo);
  const headTree = head ? await repo.out(["rev-parse", `${head}^{tree}`]) : null;
  const emptyTree = await repo.out(["hash-object", "-t", "tree", "--stdin"]).catch(() => "");
  if (tree !== headTree && !(head === null && tree === emptyTree)) {
    const message = `wip: ${name}\n\nSaved by Cloud Coding Contraptions when the session closed.`;
    const commit = await repo.out([
      "commit-tree",
      tree,
      ...(head ? ["-p", head] : []),
      "-m",
      message,
    ]);
    pushed.push({ from: branch ?? "HEAD", to: wipBranch(name), commit });
  } else if (head && (await unpushedCount(repo, "HEAD")) > 0) {
    pushed.push({ from: branch ?? "HEAD", to: wipBranch(name), commit: head });
  }

  for (const other of await localBranches(repo)) {
    if (other === branch) continue;
    const ref = `refs/heads/${other}`;
    if ((await unpushedCount(repo, ref)) === 0) continue;
    pushed.push({
      from: other,
      to: wipBranchFor(name, other),
      commit: await repo.out(["rev-parse", ref]),
    });
  }

  const stashes = await stashCount(repo);
  for (let i = 0; i < stashes; i++) {
    const commit = await repo.out(["rev-parse", `refs/stash@{${i}}`]);
    pushed.push({ from: `stash-${i}`, to: wipBranchFor(name, `stash-${i}`), commit });
  }

  if (pushed.length === 0) return { ok: true, pushed };
  const refspecs = pushed.map((p) => `+${p.commit}:refs/heads/${p.to}`);
  const result = await repo.git(
    ["push", "--no-verify", "--atomic", "--porcelain", "origin", ...refspecs],
    repo.pushEnv(),
  );
  if (result.code !== 0) {
    throw new Error(`git push failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return { ok: true, pushed };
}
