import type { GitHubIdentity } from "../github/github";
import { SECRET_NAMES, sessionKeySecret } from "../secrets/secret-store";
import {
  OAUTH_TOKEN_VARIABLE,
  refusedVariables,
  resolveClaudeAuth,
  sessionEnvProblem,
  type ClaudeAuth,
} from "../settings/claude-auth";
import { sessionEnvSchema, type Settings } from "../settings/settings";
import { generateKeyPair, type KeyPair } from "../ssh/keys";
import { listSessions } from "../store/sessions";
import { getInstallationId, loadSettings } from "../store/settings";
import { buildCustomData } from "../vm/custom-data";
import type { VmSecrets } from "./agent-client";
import { azureNames, newSessionId, resourceGroupName, sessionName } from "./names";
import { messageOf, SessionError, type SessionContext } from "./session-manager";
import type { SessionStep } from "./types";

const REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

/** GitHub's owner/name, and nothing a path could misread. */
export function validRepo(repo: string): boolean {
  const parts = repo.split("/");
  return parts.length === 2 && parts.every((p) => REPO_PART.test(p) && p !== "." && p !== "..");
}

/** Everything a new session needs, checked before anything is created. */
export interface OpenPlan {
  repo: string;
  subscriptionId: string;
  region: string;
  vmSize: string;
  idleMinutes: number;
  /** How its Claude Code signs in, recorded with the session (spec 0002 AC-9). */
  claudeAuth: ClaudeAuth;
  secrets: VmSecrets;
  identity: GitHubIdentity;
}

/**
 * The secrets a session's VM gets: the GitHub token, the Developer's variables and, for a session
 * that signs in with the key, the API key. A subscription session gets no key, even with one saved
 * (spec 0002 AC-3). Variables Claude Code must never get in the session's mode are left out; a new
 * session (`opening`) with one that would bill around the subscription doesn't start (AC-8).
 */
export async function vmSecrets(
  ctx: SessionContext,
  settings: Settings,
  claudeAuth: ClaudeAuth,
  options: { opening?: boolean } = {},
): Promise<VmSecrets> {
  const { secrets, github } = ctx.deps;
  const availability = secrets.availability();
  if (!availability.available) throw new SessionError(availability.reason, "credentials");
  const anthropicApiKey =
    claudeAuth === "api-key" ? secrets.get(SECRET_NAMES.anthropicApiKey) : undefined;
  if (claudeAuth === "api-key" && !anthropicApiKey) {
    throw new SessionError("Add your Anthropic API key in Settings first.", "credentials");
  }
  let githubToken: string;
  if (settings.githubAuth === "gh-cli") {
    const result = await github.cliToken();
    if (!result.ok) throw new SessionError(result.help, "github");
    githubToken = result.token;
  } else {
    const token = secrets.get(SECRET_NAMES.githubToken);
    if (!token) {
      throw new SessionError(
        "Add a GitHub token in Settings first, or choose to use your GitHub CLI sign-in.",
        "credentials",
      );
    }
    githubToken = token;
  }
  const env = sessionEnvSchema.safeParse(secrets.getJson(SECRET_NAMES.sessionEnv) ?? {});
  if (!env.success) {
    throw new SessionError(
      "The session variables in Settings aren't valid. Check them there.",
      "credentials",
    );
  }
  if (options.opening) {
    // A saved subscription token is deleted at startup and never sent; it doesn't stop a start.
    const others = Object.fromEntries(
      Object.entries(env.data).filter(([name]) => name !== OAUTH_TOKEN_VARIABLE),
    );
    const problem = sessionEnvProblem(others, claudeAuth);
    if (problem) throw new SessionError(problem, "settings");
  }
  const refused = refusedVariables(claudeAuth);
  const sessionEnv = Object.fromEntries(
    Object.entries(env.data).filter(([name]) => !refused.includes(name)),
  );
  ctx.addSecrets([...(anthropicApiKey ? [anthropicApiKey] : []), githubToken]);
  ctx.addSecrets(Object.values(env.data));
  return anthropicApiKey
    ? { anthropicApiKey, githubToken, env: sessionEnv }
    : { githubToken, env: sessionEnv };
}

/** Checks what opening needs: a valid repo, Settings, the cloud sign-in and the credentials. */
export async function planOpen(ctx: SessionContext, repo: string): Promise<OpenPlan> {
  if (!validRepo(repo)) throw new SessionError("Choose a GitHub repo as owner/name.", "settings");
  const settings = loadSettings(ctx.deps.db);
  const { subscriptionId, region, vmSize } = settings;
  if (!subscriptionId || !region || !vmSize) {
    throw new SessionError(
      "Choose a subscription, region and VM size in Settings first.",
      "settings",
    );
  }
  await ctx.signIn();
  const claudeAuth = resolveClaudeAuth(
    settings,
    ctx.deps.secrets.has(SECRET_NAMES.anthropicApiKey),
  );
  const secrets = await vmSecrets(ctx, settings, claudeAuth, { opening: true });
  let identity: GitHubIdentity;
  try {
    identity = await ctx.deps.github.identity(secrets.githubToken);
  } catch (err) {
    throw new SessionError(ctx.redact(messageOf(err)), "github");
  }
  return {
    repo,
    subscriptionId,
    region,
    vmSize,
    idleMinutes: settings.idleMinutes,
    claudeAuth,
    secrets,
    identity,
  };
}

export interface NewSession {
  id: string;
  name: string;
  /** Only in memory until it's in the custom data: the VM is the only place it's kept. */
  hostKey: KeyPair;
  sessionKey: KeyPair;
}

/** Saves the new session (state creating) and its key, before anything is created in the cloud. */
export function createSessionRecord(ctx: SessionContext, plan: OpenPlan): NewSession {
  const { db, secrets } = ctx.deps;
  const taken = new Set(listSessions(db).map((s) => s.name));
  let id = newSessionId();
  while (taken.has(sessionName(plan.repo, id))) id = newSessionId();
  const name = sessionName(plan.repo, id);
  const sessionKey = generateKeyPair(`ccc-${name}`);
  const hostKey = generateKeyPair(`ccc-${name}-host`);
  secrets.set(sessionKeySecret(id), sessionKey.privateKey);
  const now = new Date().toISOString();
  ctx.insert({
    id,
    name,
    repo: plan.repo,
    subscriptionId: plan.subscriptionId,
    region: plan.region,
    resourceGroup: resourceGroupName(getInstallationId(db), plan.region),
    vmName: azureNames(id).vm,
    publicIp: null,
    hostKeyPublic: hostKey.publicKey,
    state: "creating",
    step: "create-vm",
    error: null,
    claudeAuth: plan.claudeAuth,
    createdAt: now,
    updatedAt: now,
  });
  return { id, name, hostKey, sessionKey };
}

class SetupFailedError extends Error {}

/** Waits for first-boot setup, reading its status file over SSH. */
async function waitForSetup(ctx: SessionContext, id: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + ctx.timing.setupTimeoutMs;
  let lastError: unknown;
  for (;;) {
    const agent = await ctx.connect(id, signal, ctx.timing.bootTimeoutMs);
    try {
      const status = await agent.setupStatus();
      if (status?.done) {
        if (!status.failed) return;
        const log = await agent.setupLogTail().catch(() => "");
        throw new SetupFailedError(
          `Setup failed at the ${status.failed} step.${log ? `\n\nThe end of its log:\n${log}` : ""}`,
        );
      }
    } catch (err) {
      if (err instanceof SetupFailedError) throw err;
      // The connection dropped: the next round reconnects.
      lastError = err;
    }
    if (Date.now() > deadline) {
      const minutes = Math.round(ctx.timing.setupTimeoutMs / 60_000);
      const why = lastError ? ` (${messageOf(lastError)})` : "";
      throw new Error(`Setup didn't finish within ${minutes} minutes${why}.`);
    }
    await ctx.sleep(ctx.timing.pollMs, signal);
  }
}

/**
 * The steps of AC-4: create the VM, wait for its tools, clone the repo, start Claude Code. Any
 * failure marks the session failed at its step and deletes what was created (AC-15).
 */
export async function runOpen(
  ctx: SessionContext,
  session: NewSession,
  plan: OpenPlan,
  signal: AbortSignal,
): Promise<void> {
  const { id } = session;
  let step: SessionStep = "create-vm";
  try {
    const account = await ctx.account(plan);
    await ctx.prepare(account);
    signal.throwIfAborted();
    const vm = await ctx.deps.provider.createSessionVm({
      account,
      sessionId: id,
      vmSize: plan.vmSize,
      sessionPublicKey: session.sessionKey.publicKey,
      customData: buildCustomData({
        hostKey: session.hostKey,
        sessionPublicKey: session.sessionKey.publicKey,
        agent: ctx.deps.agent,
      }),
    });
    ctx.setEndpoint(id, vm);
    signal.throwIfAborted();

    step = "install-tools";
    ctx.update(id, { state: "preparing", step, publicIp: vm.publicIp });
    await waitForSetup(ctx, id, signal);

    step = "clone";
    ctx.update(id, { step });
    const agent = await ctx.connect(id, signal, ctx.timing.bootTimeoutMs);
    await agent.writeSecrets(plan.secrets);
    await agent.configureClaude({
      repo: plan.repo,
      sessionName: session.name,
      gitName: plan.identity.name,
      gitEmail: plan.identity.email,
      idleMinutes: plan.idleMinutes,
      claudeAuth: plan.claudeAuth,
    });
    await agent.clone();
    signal.throwIfAborted();

    step = "start-claude";
    ctx.update(id, { step });
    await agent.startClaude(false);
    ctx.update(id, { state: "running", step: null });
  } catch (err) {
    // The app is quitting: its next start finishes this session.
    if (signal.aborted) return;
    await ctx.fail(id, step, err);
  }
}
