// Claude Code's settings are written here and nowhere else, so a change in Claude Code is one edit.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { refusedVariables } from "../core/settings/claude-auth";
import { isRecord, readJson, writeFileAtomic } from "./files";
import { readSecrets } from "./secrets";
import { parseSessionInfo, repoDir, requireSession, saveSession } from "./session";
import type { System } from "./system";

export const TMUX_SESSION = "claude";

interface HookEntry {
  matcher?: string;
  hooks: { type: "command"; command: string }[];
}

function withOurHook(existing: unknown, command: string): HookEntry[] {
  const kept = (Array.isArray(existing) ? existing : []).filter(
    (entry): entry is HookEntry =>
      isRecord(entry) &&
      Array.isArray(entry.hooks) &&
      !entry.hooks.some((h: unknown) => isRecord(h) && String(h.command).includes("ccc-agent")),
  );
  return [...kept, { hooks: [{ type: "command", command }] }];
}

async function git(sys: System, args: string[]): Promise<void> {
  const result = await sys.run("git", args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
}

/**
 * `configure-claude`: reads the session from stdin and sets up Claude Code, git and gh so none of
 * them asks to sign in. No token is written to any of their files.
 */
export async function configureClaude(sys: System): Promise<{ ok: true }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await sys.readStdin());
  } catch {
    throw new Error("Invalid session: not JSON");
  }
  const info = parseSessionInfo(raw);
  const agent = sys.paths.agentBin;

  // ~/.claude/settings.json: the key comes from the agent; the hooks tell the idle check when
  // Claude Code is working and when it's waiting. A turn the Developer interrupts (Esc) or that
  // ends on an API error runs Interrupt or StopFailure, never Stop (T50).
  const settingsFile = join(sys.paths.home, ".claude", "settings.json");
  const settings = readJson(settingsFile);
  const merged = isRecord(settings) ? settings : {};
  const hooks = isRecord(merged.hooks) ? merged.hooks : {};
  // A subscription session's Claude Code signs in with /login, and gets no key from the app.
  if (info.claudeAuth === "api-key") merged.apiKeyHelper = `${agent} api-key`;
  else delete merged.apiKeyHelper;
  merged.hooks = {
    ...hooks,
    UserPromptSubmit: withOurHook(hooks.UserPromptSubmit, `${agent} hook prompt`),
    Stop: withOurHook(hooks.Stop, `${agent} hook stop`),
    Interrupt: withOurHook(hooks.Interrupt, `${agent} hook stop`),
    StopFailure: withOurHook(hooks.StopFailure, `${agent} hook stop`),
  };
  writeFileAtomic(settingsFile, JSON.stringify(merged, null, 2), 0o600);

  // ~/.claude.json: skip the first-run screens, and trust the session's repo folder, so a new tab
  // opens on Claude Code and not its folder-trust prompt. Only that folder: the repo is untrusted
  // either way, and the VM is the boundary (docs/design.md, "Security").
  const stateFile = join(sys.paths.home, ".claude.json");
  const read = readJson(stateFile);
  const state = isRecord(read) ? read : {};
  const projects = isRecord(state.projects) ? state.projects : {};
  const folder = repoDir(sys, info.repo);
  const project = isRecord(projects[folder]) ? projects[folder] : {};
  writeFileAtomic(
    stateFile,
    JSON.stringify(
      {
        ...state,
        hasCompletedOnboarding: true,
        projects: { ...projects, [folder]: { ...project, hasTrustDialogAccepted: true } },
      },
      null,
      2,
    ),
    0o600,
  );

  // git: the Developer's name and email, and gh as the credential helper (it reads GH_TOKEN).
  await git(sys, ["config", "--global", "user.name", info.gitName]);
  await git(sys, ["config", "--global", "user.email", info.gitEmail]);
  const helperKey = "credential.https://github.com.helper";
  const unset = await sys.run("git", ["config", "--global", "--unset-all", helperKey]);
  if (unset.code !== 0 && unset.code !== 5)
    throw new Error(`git config failed: ${unset.stderr.trim()}`);
  await git(sys, ["config", "--global", "--add", helperKey, ""]);
  await git(sys, ["config", "--global", "--add", helperKey, "!gh auth git-credential"]);

  mkdirSync(sys.paths.state, { recursive: true });
  saveSession(sys, info);
  return { ok: true };
}

export interface ClaudeLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

/** How `run-claude` starts Claude Code: the tokens go in its environment, never its arguments. */
export function claudeLaunch(sys: System, resume: boolean): ClaudeLaunch {
  const info = requireSession(sys);
  const secrets = readSecrets(sys);
  if (!secrets) throw new Error("No secrets on this VM yet: reopen the session from the app");
  const env: Record<string, string | undefined> = { ...sys.env };
  // The key reaches Claude Code only through apiKeyHelper.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  Object.assign(env, secrets.env, { GH_TOKEN: secrets.githubToken });
  // Even if one got past Settings: no subscription token, and in subscription mode nothing that
  // bills around the subscription (spec 0002 AC-7, AC-8).
  for (const name of refusedVariables(info.claudeAuth)) delete env[name];
  return {
    command: sys.paths.claudeBin,
    args: resume ? ["--continue"] : [],
    cwd: repoDir(sys, info.repo),
    env,
  };
}

/** `run-claude [--continue]`: runs Claude Code on this terminal (inside tmux). */
export async function runClaude(sys: System, resume: boolean): Promise<number> {
  const launch = claudeLaunch(sys, resume);
  return sys.runAttached(launch.command, launch.args, { cwd: launch.cwd, env: launch.env });
}

export async function claudeRunning(sys: System): Promise<boolean> {
  return (await sys.run("tmux", ["has-session", "-t", TMUX_SESSION])).code === 0;
}

/** `start-claude [--continue]`: starts Claude Code in a detached tmux session, unless it's running. */
export async function startClaude(
  sys: System,
  options: { resume: boolean },
): Promise<{ ok: true; started: boolean }> {
  const info = requireSession(sys);
  if (await claudeRunning(sys)) return { ok: true, started: false };
  mkdirSync(sys.paths.state, { recursive: true });
  const args = [
    "new-session",
    "-d",
    "-s",
    TMUX_SESSION,
    "-x",
    "200",
    "-y",
    "50",
    "-c",
    repoDir(sys, info.repo),
    sys.paths.agentBin,
    "run-claude",
    ...(options.resume ? ["--continue"] : []),
  ];
  const result = await sys.run("tmux", args);
  if (result.code !== 0) throw new Error(`tmux failed: ${result.stderr.trim()}`);
  return { ok: true, started: true };
}
