import type { GhTokenResult } from "../core/github/github";
import { redactSecrets, type Log } from "../core/log";
import type { CloudProvider } from "../core/providers/provider";
import { SECRET_NAMES, type Secrets } from "../core/secrets/secret-store";
import { messageOf, SessionError, type SessionManager } from "../core/sessions/session-manager";
import { resolveClaudeAuth, sessionEnvProblem } from "../core/settings/claude-auth";
import { sessionEnvSchema } from "../core/settings/settings";
import type { Db } from "../core/store/db";
import { loadSettings, saveSettings } from "../core/store/settings";
import {
  INVOKE_CHANNELS,
  SEND_CHANNELS,
  type EventChannel,
  type InvokeChannel,
  type SendChannel,
} from "../shared/channels";
import {
  invokeSchemas,
  sendSchemas,
  type EventPayload,
  type InvokeRequest,
  type InvokeResponse,
  type IpcResult,
  type SendMessage,
} from "../shared/ipc";

/** The parts of Electron's ipcMain this uses, so the handlers run in tests without Electron. */
export interface IpcEventLike {
  senderFrame?: { url: string } | null;
}
export interface IpcMainLike {
  handle(channel: string, handler: (event: IpcEventLike, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => void): void;
}

export type SessionsApi = Pick<
  SessionManager,
  | "list"
  | "open"
  | "close"
  | "closeChoice"
  | "resume"
  | "attach"
  | "input"
  | "resize"
  | "onChanged"
  | "prepare"
>;

export interface IpcDeps {
  manager: SessionsApi;
  provider: CloudProvider;
  secrets: Secrets;
  db: Db;
  log: Log;
  github: {
    repos(token: string, query?: string): Promise<{ fullName: string }[]>;
    cliToken(): Promise<GhTokenResult>;
  };
  /** Sends an event to the window. */
  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void;
  /** Whether a message came from the app's own page. */
  isTrustedSender(event: IpcEventLike): boolean;
  onQuitAnswer(quit: boolean): void;
}

type InvokeHandlers = {
  [C in InvokeChannel]: (request: InvokeRequest<C>) => Promise<InvokeResponse<C>>;
};
type SendHandlers = { [C in SendChannel]: (message: SendMessage<C>) => void };

/** How long terminal output gathers before it's sent: about one frame. */
const TERMINAL_BATCH_MS = 16;

/**
 * Registers a handler for every channel in src/shared/channels.ts. Each request is checked against
 * its schema and its sender before anything runs.
 */
export function registerIpcHandlers(ipc: IpcMainLike, deps: IpcDeps): () => void {
  const { manager, provider, secrets, db, log, github } = deps;

  const pending = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    for (const [sessionId, data] of pending) deps.emit("terminal:data", { sessionId, data });
    pending.clear();
  };
  const terminalData = (sessionId: string, data: string) => {
    pending.set(sessionId, (pending.get(sessionId) ?? "") + data);
    timer ??= setTimeout(flush, TERMINAL_BATCH_MS);
  };

  async function githubToken(): Promise<string> {
    if (loadSettings(db).githubAuth === "gh-cli") {
      const result = await github.cliToken();
      if (!result.ok) throw new SessionError(result.help, "github");
      log.addSecret(result.token);
      return result.token;
    }
    const token = secrets.get(SECRET_NAMES.githubToken);
    if (!token) throw new SessionError("Add a GitHub token in Settings first.", "credentials");
    return token;
  }

  async function checkSubscription(id: string): Promise<void> {
    if (!(await provider.listSubscriptions()).some((s) => s.id === id)) {
      throw new SessionError("Choose a subscription from the list.", "settings");
    }
  }

  /** The session variables saved, or none when the keychain can't open them. */
  function savedSessionEnv(): Record<string, string> {
    if (!secrets.availability().available) return {};
    return sessionEnvSchema.safeParse(secrets.getJson(SECRET_NAMES.sessionEnv) ?? {}).data ?? {};
  }

  const handlers: InvokeHandlers = {
    "settings:get": async () => {
      const settings = loadSettings(db);
      const hasKey = secrets.has(SECRET_NAMES.anthropicApiKey);
      return { ...settings, claudeAuth: resolveClaudeAuth(settings, hasKey) };
    },
    "settings:save": async (settings) => {
      const { subscriptionId, region, vmSize } = settings;
      const stored = loadSettings(db);
      // Choices already saved were checked then: asking Azure again would fail when signed out,
      // and Settings must still save the rest (AC-2).
      const changed =
        subscriptionId !== stored.subscriptionId ||
        region !== stored.region ||
        vmSize !== stored.vmSize;
      const errors: Record<string, string> = {};
      if (!subscriptionId && (region || vmSize)) errors.subscriptionId = "Choose a subscription";
      if (subscriptionId && changed) {
        if (!(await provider.listSubscriptions()).some((s) => s.id === subscriptionId)) {
          errors.subscriptionId = "Choose a subscription from the list";
        } else if (region) {
          if (!(await provider.listRegions(subscriptionId)).some((r) => r.name === region)) {
            errors.region = "Choose a region from the list";
          } else if (vmSize) {
            const sizes = await provider.listSizes(subscriptionId, region);
            if (!sizes.some((s) => s.name === vmSize))
              errors.vmSize = "Choose a size from the list";
          }
        }
      }
      // A variable saved by an earlier version that this mode refuses: Settings refuses to save
      // until it's cleared or the key is chosen (spec 0002 AC-8).
      const mode = resolveClaudeAuth(stored, secrets.has(SECRET_NAMES.anthropicApiKey));
      const problem = sessionEnvProblem(savedSessionEnv(), mode);
      if (problem) errors.variables = problem;
      if (Object.keys(errors).length > 0) return { ok: false, errors };
      // Only saving the credentials changes how Claude Code signs in, so the variables are
      // always checked against it (spec 0002 AC-8).
      saveSettings(db, { ...settings, claudeAuth: stored.claudeAuth });
      const setup =
        subscriptionId && region
          ? await manager.prepare({ subscriptionId, region })
          : ({ state: "incomplete" } as const);
      return { ok: true, setup };
    },
    "secrets:status": async () => {
      const availability = secrets.availability();
      const set = {
        anthropicApiKey: secrets.has(SECRET_NAMES.anthropicApiKey),
        githubToken: secrets.has(SECRET_NAMES.githubToken),
        sessionEnv: secrets.has(SECRET_NAMES.sessionEnv),
      };
      return availability.available
        ? { available: true, set }
        : { available: false, reason: availability.reason, set };
    },
    "secrets:save": async (request) => {
      const availability = secrets.availability();
      if (!availability.available) {
        return { ok: false, error: "no-keyring", reason: availability.reason };
      }
      // The variables being saved, or with none sent, the ones already saved: switching to the
      // subscription with a refused one saved is refused too (spec 0002 AC-7, AC-8).
      const env = request.sessionEnv ?? savedSessionEnv();
      const problem = sessionEnvProblem(env, request.claudeAuth);
      if (problem) return { ok: false, error: "variable", reason: problem };
      const values = [
        request.anthropicApiKey,
        request.githubToken,
        ...Object.values(request.sessionEnv ?? {}),
      ];
      for (const value of values) if (value) log.addSecret(value);
      if (request.anthropicApiKey)
        secrets.set(SECRET_NAMES.anthropicApiKey, request.anthropicApiKey);
      if (request.githubAuth === "gh-cli") secrets.delete(SECRET_NAMES.githubToken);
      else if (request.githubToken) secrets.set(SECRET_NAMES.githubToken, request.githubToken);
      if (request.sessionEnv) {
        // Saving no variables clears them, so Settings shows none saved.
        if (Object.keys(request.sessionEnv).length === 0) secrets.delete(SECRET_NAMES.sessionEnv);
        else secrets.setJson(SECRET_NAMES.sessionEnv, request.sessionEnv);
      }
      saveSettings(db, {
        ...loadSettings(db),
        githubAuth: request.githubAuth,
        claudeAuth: request.claudeAuth,
      });
      return { ok: true };
    },
    "azure:status": async () => {
      const status = await provider.checkSignIn();
      if (!status.signedIn) return { signedIn: false, reason: status.reason, help: status.help };
      return {
        signedIn: true,
        account: status.account,
        subscriptions: await provider.listSubscriptions(),
      };
    },
    "azure:regions": async ({ subscriptionId }) => {
      await checkSubscription(subscriptionId);
      return provider.listRegions(subscriptionId);
    },
    "azure:sizes": async ({ subscriptionId, region }) => {
      await checkSubscription(subscriptionId);
      if (!(await provider.listRegions(subscriptionId)).some((r) => r.name === region)) {
        throw new SessionError("Choose a region from the list.", "settings");
      }
      return provider.listSizes(subscriptionId, region);
    },
    "github:repos": async ({ query }) => github.repos(await githubToken(), query),
    "sessions:list": async () => manager.list(),
    "sessions:open": async ({ repo }) => manager.open(repo),
    "sessions:close": async ({ sessionId }) => manager.close(sessionId),
    "sessions:closeChoice": async ({ sessionId, choice }) => manager.closeChoice(sessionId, choice),
    "sessions:resume": async ({ sessionId }) => manager.resume(sessionId),
    "terminal:attach": async ({ sessionId, cols, rows }) => {
      await manager.attach(sessionId, { cols, rows }, (data) => terminalData(sessionId, data));
      return { ok: true };
    },
  };

  const sendHandlers: SendHandlers = {
    "terminal:input": ({ sessionId, data }) => manager.input(sessionId, data),
    "terminal:resize": ({ sessionId, cols, rows }) => manager.resize(sessionId, { cols, rows }),
    "app:quitAnswer": ({ quit }) => deps.onQuitAnswer(quit),
  };

  for (const channel of INVOKE_CHANNELS) {
    ipc.handle(channel, async (event, raw): Promise<IpcResult<unknown>> => {
      if (!deps.isTrustedSender(event)) {
        log.warn(`IPC ${channel}: refused a request from another page`);
        return { kind: "error", message: "Refused: the request didn't come from the app." };
      }
      const parsed = invokeSchemas[channel].request.safeParse(raw);
      if (!parsed.success) {
        log.warn(`IPC ${channel}: refused a request that isn't valid`);
        return { kind: "error", message: "The request wasn't valid." };
      }
      try {
        const handler = handlers[channel] as (request: unknown) => Promise<unknown>;
        return { kind: "ok", value: await handler(parsed.data) };
      } catch (err) {
        const message = redactSecrets(messageOf(err), []);
        if (err instanceof SessionError) return { kind: "error", message, reason: err.reason };
        log.error(`IPC ${channel} failed`, message);
        return { kind: "error", message };
      }
    });
  }

  for (const channel of SEND_CHANNELS) {
    ipc.on(channel, (event, raw) => {
      if (!deps.isTrustedSender(event)) return;
      const parsed = sendSchemas[channel].safeParse(raw);
      if (!parsed.success) return;
      try {
        (sendHandlers[channel] as (message: unknown) => void)(parsed.data);
      } catch (err) {
        log.error(`IPC ${channel} failed`, redactSecrets(messageOf(err), []));
      }
    });
  }

  return manager.onChanged((session) => deps.emit("sessions:changed", session));
}
