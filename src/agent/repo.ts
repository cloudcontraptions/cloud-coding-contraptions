import { existsSync } from "node:fs";
import { join } from "node:path";
import { readSecrets } from "./secrets";
import { repoDir, requireSession, type SessionInfo } from "./session";
import type { RunResult, System } from "./system";

export interface Repo {
  info: SessionInfo;
  dir: string;
  /** Runs git in the repo. */
  git(args: string[], env?: Record<string, string>): Promise<RunResult>;
  /** Runs git in the repo and returns its trimmed output, or throws with git's message. */
  out(args: string[], env?: Record<string, string>): Promise<string>;
  /** The environment a push needs: gh's credential helper reads GH_TOKEN. */
  pushEnv(): Record<string, string>;
}

export function openRepo(sys: System): Repo {
  const info = requireSession(sys);
  const dir = repoDir(sys, info.repo);
  if (!existsSync(join(dir, ".git"))) throw new Error("The repo isn't cloned yet");
  const git = (args: string[], env?: Record<string, string>) =>
    sys.run("git", args, { cwd: dir, env });
  return {
    info,
    dir,
    git,
    async out(args, env) {
      const result = await git(args, env);
      if (result.code !== 0)
        throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim()}`);
      return result.stdout.trim();
    },
    pushEnv(): Record<string, string> {
      const token = readSecrets(sys)?.githubToken;
      return token ? { GH_TOKEN: token } : {};
    },
  };
}

/** The current branch, or null when HEAD is detached. */
export async function currentBranch(repo: Repo): Promise<string | null> {
  const result = await repo.git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/** Local branch names, sorted. */
export async function localBranches(repo: Repo): Promise<string[]> {
  const out = await repo.out(["for-each-ref", "--format=%(refname)", "refs/heads"]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((ref) => ref.replace(/^refs\/heads\//, ""));
}

/** How many commits a ref has that no remote-tracking branch has. */
export async function unpushedCount(repo: Repo, ref: string): Promise<number> {
  const result = await repo.git(["rev-list", "--count", ref, "--not", "--remotes"]);
  return result.code === 0 ? Number(result.stdout.trim()) || 0 : 0;
}

export async function stashCount(repo: Repo): Promise<number> {
  const out = await repo.out(["stash", "list", "--format=%gd"]);
  return out ? out.split("\n").length : 0;
}
