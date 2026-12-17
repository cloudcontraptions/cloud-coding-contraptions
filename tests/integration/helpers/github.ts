import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { removeTree } from "../../support/remove-tree";

/** git with none of this machine's own config (no signing, no credential helpers). */
export function git(cwd: string, home: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

export interface FakeGitHub {
  /** The folder holding <owner>/<name>.git bare repos. */
  root: string;
  /** What the agent uses in place of https://github.com. */
  base: string;
  /** The bare repo for "owner/name". */
  repo(fullName: string): string;
  cleanup(): void;
}

/** Bare repos with a README on main, standing in for GitHub. */
export function makeFakeGitHub(repos: string[]): FakeGitHub {
  const dir = mkdtempSync(join(tmpdir(), "ccc-github-"));
  const root = join(dir, "github");
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  for (const fullName of repos) {
    const bare = join(root, `${fullName}.git`);
    mkdirSync(bare, { recursive: true });
    git(dir, home, "init", "-q", "--bare", "-b", "main", bare);
    const seed = join(dir, "seed", fullName);
    git(dir, home, "clone", "-q", bare, seed);
    writeFileSync(join(seed, "README.md"), `# ${fullName}\n`);
    git(seed, home, "add", ".");
    git(
      seed,
      home,
      "-c",
      "user.name=seed",
      "-c",
      "user.email=seed@example.com",
      "commit",
      "-qm",
      "seed",
    );
    git(seed, home, "push", "-q", "origin", "HEAD:main");
  }
  return {
    root,
    base: pathToFileURL(root).href,
    repo: (fullName) => join(root, `${fullName}.git`),
    cleanup: () => removeTree(dir),
  };
}
