import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { GitHubIdentity } from "../../github/github";

/** Who the fake GitHub says the token belongs to. */
export const FAKE_IDENTITY: GitHubIdentity = {
  login: "test-developer",
  name: "Test Developer",
  email: "1+test-developer@users.noreply.github.com",
};

/** The repos the app's test mode offers. */
export const FAKE_REPOS = ["ccc-test/demo", "ccc-test/other"];

function git(cwd: string, home: string, args: string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    // None of this computer's git config: no signing, hooks or credential helpers.
    env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
}

/**
 * Bare repos with a README on main, standing in for GitHub: `<root>/<owner>/<name>.git`. Made
 * once; later calls reuse them. Returns the URL the agent uses in place of https://github.com.
 */
export function ensureFakeGitHub(root: string, repos: string[]): string {
  const home = join(root, ".home");
  mkdirSync(home, { recursive: true });
  for (const fullName of repos) {
    const bare = join(root, `${fullName}.git`);
    if (existsSync(join(bare, "HEAD"))) continue;
    mkdirSync(bare, { recursive: true });
    git(root, home, ["init", "-q", "--bare", "-b", "main", bare]);
    const seed = join(root, ".seed", fullName);
    git(root, home, ["clone", "-q", bare, seed]);
    writeFileSync(join(seed, "README.md"), `# ${fullName}\n`);
    git(seed, home, ["add", "."]);
    git(seed, home, [
      "-c",
      "user.name=seed",
      "-c",
      "user.email=seed@example.com",
      "commit",
      "-qm",
      "seed",
    ]);
    git(seed, home, ["push", "-q", "origin", "HEAD:main"]);
  }
  return pathToFileURL(root).href;
}
