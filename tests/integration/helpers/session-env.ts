import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type { GhTokenResult } from "../../../src/core/github/github";
import { createLog } from "../../../src/core/log";
import {
  FAKE_REGION,
  FAKE_SUBSCRIPTION,
  FakeProvider,
} from "../../../src/core/providers/fake/fake-provider";
import type { AccountSettings } from "../../../src/core/providers/provider";
import { MemorySecrets } from "../../../src/core/secrets/memory";
import { SECRET_NAMES } from "../../../src/core/secrets/secret-store";
import { SessionManager, type SessionSummary } from "../../../src/core/sessions/session-manager";
import type { SessionState } from "../../../src/core/sessions/types";
import type { Settings } from "../../../src/core/settings/settings";
import { openDb, type Db } from "../../../src/core/store/db";
import { getInstallationId, saveSettings } from "../../../src/core/store/settings";
import { removeTree } from "../../support/remove-tree";
import { makeFakeGitHub, type FakeGitHub } from "./github";

export const SECRETS = {
  anthropicApiKey: "sk-ant-api03-EXAMPLEexampleEXAMPLE",
  githubToken: "github_pat_11EXAMPLE0example_EXAMPLE",
  env: { NPM_TOKEN: "npm_EXAMPLEexample123", PLAIN_SETTING: "plain-value-42" },
};
export const SECRET_VALUES = [
  SECRETS.anthropicApiKey,
  SECRETS.githubToken,
  ...Object.values(SECRETS.env),
];
export const IDENTITY = {
  login: "ada",
  name: "Ada Lovelace",
  email: "1234+ada@users.noreply.github.com",
};
export const OWNER = "11111111-2222-3333-4444-555555555555";

export interface SessionEnv {
  dir: string;
  db: Db;
  secrets: MemorySecrets;
  provider: FakeProvider;
  github: FakeGitHub;
  manager: SessionManager;
  /** Every change any manager emitted, in order. */
  events: SessionSummary[];
  logLines: string[];
  /** The computer's public IP, as the fake lookup reports it. */
  ip: { current: string; lookups: number };
  /** What `gh auth token` gives. */
  cliToken: GhTokenResult;
  account(): AccountSettings;
  /** Another manager on the same SQLite, secrets and cloud: the app after a restart. */
  newManager(): SessionManager;
  /** Waits until the session reaches one of the states. */
  waitFor(id: string, states: SessionState[], manager?: SessionManager): Promise<SessionSummary>;
  /** Waits until the session is deleted and gone. */
  waitForGone(id: string, manager?: SessionManager): Promise<void>;
  /** Attaches a terminal and collects what it shows. */
  attach(id: string, manager?: SessionManager): Promise<{ text: string }>;
  cleanup(): Promise<void>;
}

export async function makeSessionEnv(
  options: { repos?: string[]; settings?: Partial<Settings>; setupStepMs?: number } = {},
): Promise<SessionEnv> {
  const dir = mkdtempSync(join(tmpdir(), "ccc-session-"));
  const github = makeFakeGitHub(options.repos ?? ["o/r"]);
  const ip = { current: "203.0.113.7", lookups: 0 };
  const provider = new FakeProvider({
    clientIp: () => ip.current,
    root: join(dir, "cloud"),
    githubBase: github.base,
    account: { objectId: OWNER, tenantId: "fake-tenant", displayName: "ada@example.com" },
    setupStepMs: options.setupStepMs ?? 1,
    claudeTickMs: 50,
  });
  const db = openDb(join(dir, "ccc.sqlite"));
  saveSettings(db, {
    subscriptionId: FAKE_SUBSCRIPTION.id,
    region: FAKE_REGION.name,
    vmSize: "Standard_D8as_v5",
    idleMinutes: 120,
    githubAuth: "token",
    ...options.settings,
  });
  const secrets = new MemorySecrets();
  secrets.set(SECRET_NAMES.anthropicApiKey, SECRETS.anthropicApiKey);
  secrets.set(SECRET_NAMES.githubToken, SECRETS.githubToken);
  secrets.setJson(SECRET_NAMES.sessionEnv, SECRETS.env);
  const managers: SessionManager[] = [];
  const env: SessionEnv = {
    dir,
    db,
    secrets,
    provider,
    github,
    manager: undefined as unknown as SessionManager,
    events: [],
    logLines: [],
    ip,
    cliToken: { ok: true, token: SECRETS.githubToken },
    account: () => ({
      subscriptionId: FAKE_SUBSCRIPTION.id,
      region: FAKE_REGION.name,
      installId: getInstallationId(db),
      ownerId: OWNER,
    }),
    newManager() {
      const manager = new SessionManager({
        db,
        secrets,
        provider,
        log: createLog((line) => env.logLines.push(line)),
        publicIp: {
          get: async () => {
            env.ip.lookups++;
            return env.ip.current;
          },
        },
        github: { identity: async () => IDENTITY, cliToken: async () => env.cliToken },
        agent: "// the agent bundle",
        transcriptsDir: join(dir, "transcripts"),
        timing: {
          bootTimeoutMs: 5_000,
          setupTimeoutMs: 10_000,
          reconnectMs: 5_000,
          pollMs: 10,
          retryMs: 20,
        },
      });
      manager.onChanged((s) => env.events.push(s));
      managers.push(manager);
      return manager;
    },
    async waitFor(id, states, manager = env.manager) {
      await expect
        .poll(() => manager.get(id)?.state, { timeout: 10_000 })
        .toSatisfy((s) => states.includes(s as SessionState));
      return manager.get(id)!;
    },
    async waitForGone(id, manager = env.manager) {
      await expect.poll(() => manager.get(id), { timeout: 10_000 }).toBeUndefined();
    },
    async attach(id, manager = env.manager) {
      const screen = { text: "" };
      await manager.attach(id, { cols: 100, rows: 30 }, (data) => (screen.text += data));
      return screen;
    },
    async cleanup() {
      for (const manager of managers) await manager.shutdown();
      await provider.shutdown();
      db.close();
      github.cleanup();
      removeTree(dir);
    },
  };
  env.manager = env.newManager();
  return env;
}

/** Files under `root` whose bytes contain any of the values. */
export function filesContaining(root: string, values: string[]): string[] {
  const hits: string[] = [];
  if (!existsSync(root)) return hits;
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const bytes = readFileSync(file);
    if (values.some((v) => bytes.includes(v))) hits.push(file);
  }
  return hits.sort();
}

/** What the Developer pastes into the fake /login, and the fake credential it becomes. */
export const LOGIN_CODE = "fake-login-code-7f3a9c";
export const CLAUDE_CREDENTIAL = `sk-ant-oat01-fake-${LOGIN_CODE}`;
/** Where Claude Code keeps its sign-in on the VM (Linux). */
export const CREDENTIALS_FILE = "/home/dev/.claude/.credentials.json";

/**
 * Signs the session's fake Claude Code in as the Developer would (spec 0002 AC-4): "/login", then
 * the pasted code, typed through the attached terminal.
 */
export async function loginThroughTerminal(
  env: SessionEnv,
  id: string,
  screen: { text: string },
  manager = env.manager,
): Promise<void> {
  manager.input(id, "/login\r");
  await expect.poll(() => screen.text).toContain("Paste code here if prompted > ");
  manager.input(id, `${LOGIN_CODE}\r`);
  await expect.poll(() => screen.text).toContain("Login successful");
}
