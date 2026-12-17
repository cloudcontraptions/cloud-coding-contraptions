import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { readSecrets } from "./secrets";
import { repoDir, requireSession } from "./session";
import type { System } from "./system";

/** `clone`: clones the session's repo into /home/dev/work/<owner>/<repo>, if it isn't there yet. */
export async function cloneRepo(sys: System): Promise<{ ok: true; cloned: boolean; dir: string }> {
  const info = requireSession(sys);
  const dir = repoDir(sys, info.repo);
  if (existsSync(join(dir, ".git"))) return { ok: true, cloned: false, dir };
  mkdirSync(dirname(dir), { recursive: true });
  const token = readSecrets(sys)?.githubToken;
  // The token reaches git through gh's credential helper, never the URL.
  const result = await sys.run("git", ["clone", "--", `${sys.githubBase}/${info.repo}.git`, dir], {
    env: token ? { GH_TOKEN: token } : {},
  });
  if (result.code !== 0) throw new Error(`git clone failed: ${result.stderr.trim()}`);
  return { ok: true, cloned: true, dir };
}
