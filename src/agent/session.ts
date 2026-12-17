import { join } from "node:path";
import { isClaudeAuth, type ClaudeAuth } from "../core/settings/claude-auth";
import { isRecord, readJson, writeFileAtomic } from "./files";
import type { System } from "./system";

/** What the app tells the VM about its session. No secrets. */
export interface SessionInfo {
  /** "owner/name" on GitHub. */
  repo: string;
  sessionName: string;
  gitName: string;
  gitEmail: string;
  idleMinutes: number;
  /** How Claude Code signs in (spec 0002). A session configured before it used the key. */
  claudeAuth: ClaudeAuth;
}

const REPO_PART = /^[A-Za-z0-9_.-]+$/;

function validRepo(repo: unknown): repo is string {
  if (typeof repo !== "string") return false;
  const parts = repo.split("/");
  return (
    parts.length === 2 &&
    parts.every((p) => p.length <= 100 && REPO_PART.test(p) && p !== "." && p !== "..")
  );
}

/** One line of text with no control characters. */
function validLine(value: unknown, max = 200): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    [...value].every((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f)
  );
}

export function parseSessionInfo(raw: unknown): SessionInfo {
  if (!isRecord(raw)) throw new Error("Invalid session: expected an object");
  const { repo, sessionName, gitName, gitEmail, idleMinutes, claudeAuth = "api-key" } = raw;
  if (!validRepo(repo)) throw new Error("Invalid session: repo must be owner/name");
  if (typeof sessionName !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(sessionName))
    throw new Error("Invalid session: sessionName");
  if (!validLine(gitName)) throw new Error("Invalid session: gitName");
  if (!validLine(gitEmail)) throw new Error("Invalid session: gitEmail");
  if (
    typeof idleMinutes !== "number" ||
    !Number.isInteger(idleMinutes) ||
    idleMinutes < 10 ||
    idleMinutes > 1440
  )
    throw new Error("Invalid session: idleMinutes");
  if (!isClaudeAuth(claudeAuth)) throw new Error("Invalid session: claudeAuth");
  return { repo, sessionName, gitName, gitEmail, idleMinutes, claudeAuth };
}

function sessionFile(sys: System): string {
  return join(sys.paths.state, "session.json");
}

export function saveSession(sys: System, info: SessionInfo): void {
  writeFileAtomic(sessionFile(sys), JSON.stringify(info), 0o644);
}

export function loadSession(sys: System): SessionInfo | undefined {
  const raw = readJson(sessionFile(sys));
  if (raw === undefined) return undefined;
  try {
    return parseSessionInfo(raw);
  } catch {
    return undefined;
  }
}

export function requireSession(sys: System): SessionInfo {
  const info = loadSession(sys);
  if (!info) throw new Error("This VM isn't configured yet: run configure-claude first");
  return info;
}

/** /home/dev/work/<owner>/<repo> */
export function repoDir(sys: System, repo: string): string {
  const [owner, name] = repo.split("/") as [string, string];
  return join(sys.paths.home, "work", owner, name);
}
