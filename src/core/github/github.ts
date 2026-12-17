import { execFile } from "node:child_process";

const API = "https://api.github.com";
const MAX_PAGES = 10;

export interface GitHubOptions {
  fetch?: typeof fetch;
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function get(url: string, token: string, options: GitHubOptions): Promise<Response> {
  const fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const response = await fetch(url, {
    headers: headers(token),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401)
    throw new Error("GitHub refused the token (401). Check it in Settings.");
  if (!response.ok)
    throw new Error(`GitHub answered ${response.status} for ${new URL(url).pathname}`);
  return response;
}

/** The "next" link of a page, which must stay on GitHub's API: the token goes with it. */
function nextPage(response: Response): string | undefined {
  const link = response.headers.get("link");
  const next = link?.split(",").find((part) => /rel="next"/.test(part));
  const url = next?.match(/<([^>]+)>/)?.[1];
  if (!url) return undefined;
  if (!url.startsWith(`${API}/`)) throw new Error("GitHub's next page link points somewhere else");
  return url;
}

/** Repos the token can push to, most recently pushed first, optionally filtered by name. */
export async function listPushableRepos(
  token: string,
  query: string | undefined,
  options: GitHubOptions = {},
): Promise<{ fullName: string }[]> {
  const params = new URLSearchParams({
    per_page: "100",
    sort: "pushed",
    affiliation: "owner,collaborator,organization_member",
  });
  let url: string | undefined = `${API}/user/repos?${params}`;
  const needle = query?.trim().toLowerCase();
  const repos: { fullName: string }[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const response = await get(url, token, options);
    const body = (await response.json()) as {
      full_name?: string;
      permissions?: { push?: boolean };
    }[];
    for (const repo of body) {
      if (!repo.full_name || repo.permissions?.push !== true) continue;
      if (needle && !repo.full_name.toLowerCase().includes(needle)) continue;
      repos.push({ fullName: repo.full_name });
    }
    url = nextPage(response);
  }
  return repos;
}

export interface GitHubIdentity {
  login: string;
  /** For git's user.name. */
  name: string;
  /** GitHub's no-reply address, for git's user.email: no email scope needed. */
  email: string;
}

export async function getIdentity(
  token: string,
  options: GitHubOptions = {},
): Promise<GitHubIdentity> {
  const response = await get(`${API}/user`, token, options);
  const user = (await response.json()) as { login?: string; id?: number; name?: string | null };
  if (!user.login || typeof user.id !== "number")
    throw new Error("GitHub didn't say who the token belongs to");
  return {
    login: user.login,
    name: user.name?.trim() || user.login,
    email: `${user.id}+${user.login}@users.noreply.github.com`,
  };
}

export type GhRunner = (
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Runs the GitHub CLI directly (no shell), the same on every OS. */
export const runGh: GhRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile("gh", args, { timeout: 15_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return reject(err);
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });

export type GhTokenResult =
  | { ok: true; token: string }
  | { ok: false; reason: "not-installed" | "not-signed-in"; help: string };

/** "Use my GitHub CLI sign-in": the token from `gh auth token`. */
export async function ghCliToken(run: GhRunner = runGh): Promise<GhTokenResult> {
  let result;
  try {
    result = await run(["auth", "token", "--hostname", "github.com"]);
  } catch {
    return {
      ok: false,
      reason: "not-installed",
      help: "The GitHub CLI isn't installed. Install it from https://cli.github.com and run `gh auth login`, or paste a token in Settings.",
    };
  }
  const token = result.stdout.trim();
  if (result.code !== 0 || !token || /\s/.test(token)) {
    return {
      ok: false,
      reason: "not-signed-in",
      help: "The GitHub CLI isn't signed in. Run `gh auth login` in a terminal, or paste a token in Settings.",
    };
  }
  return { ok: true, token };
}
