import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configureClaude } from "./claude";
import { cloneRepo } from "./clone";
import type { TestSystem } from "./test-system";

export const SESSION_NAME = "r-k7p2";

/** Runs git and fails the test on an error. */
export async function git(sys: TestSystem, cwd: string, ...args: string[]): Promise<string> {
  const result = await sys.run("git", args, { cwd });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * A GitHub stand-in: a bare repo at <root>/github/o/r.git with README.md and a .gitignore on
 * main, configured and cloned through the agent like a real session.
 */
export async function makeRepo(sys: TestSystem): Promise<{ dir: string; remote: string }> {
  const remote = join(sys.root, "github", "o", "r.git");
  mkdirSync(remote, { recursive: true });
  await git(sys, sys.root, "init", "-q", "--bare", "-b", "main", remote);
  const seed = join(sys.root, "seed");
  await git(sys, sys.root, "clone", "-q", remote, seed);
  writeFileSync(join(seed, "README.md"), "hello\n");
  writeFileSync(join(seed, "old.txt"), "old\n");
  writeFileSync(join(seed, ".gitignore"), "*.log\n");
  await git(sys, seed, "add", ".");
  await git(sys, seed, "-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "seed");
  await git(sys, seed, "push", "-q", "origin", "HEAD:main");
  sys.stdin = JSON.stringify({
    repo: "o/r",
    sessionName: SESSION_NAME,
    gitName: "Ada",
    gitEmail: "ada@example.com",
    idleMinutes: 120,
  });
  await configureClaude(sys);
  const { dir } = await cloneRepo(sys);
  return { dir, remote };
}

/** Makes a commit in the clone. */
export async function commit(sys: TestSystem, dir: string, file: string, message: string) {
  writeFileSync(join(dir, file), `${message}\n`);
  await git(sys, dir, "add", file);
  await git(sys, dir, "commit", "-qm", message);
  return git(sys, dir, "rev-parse", "HEAD");
}
