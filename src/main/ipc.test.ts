import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { removeTree } from "../../tests/support/remove-tree";
import { createLog } from "../core/log";
import { FAKE_REGION, FAKE_SUBSCRIPTION, FakeProvider } from "../core/providers/fake/fake-provider";
import { MemorySecrets } from "../core/secrets/memory";
import { SECRET_NAMES } from "../core/secrets/secret-store";
import { billingVariableMessage, OAUTH_TOKEN_MESSAGE } from "../core/settings/claude-auth";
import { SessionError, type SessionSummary } from "../core/sessions/session-manager";
import { openDb, type Db } from "../core/store/db";
import { loadSettings } from "../core/store/settings";
import {
  EVENT_CHANNELS,
  INVOKE_CHANNELS,
  SEND_CHANNELS,
  type InvokeChannel,
  type SendChannel,
} from "../shared/channels";
import { eventSchemas, invokeSchemas, sendSchemas } from "../shared/ipc";
import {
  registerIpcHandlers,
  type IpcEventLike,
  type IpcMainLike,
  type SessionsApi,
} from "./ipc-handlers";

const mocks = vi.hoisted(() => ({
  exposed: {} as Record<string, unknown>,
  invoke: vi.fn(async (channel: string, request?: unknown) => ({
    kind: "ok",
    value: { channel, request },
  })),
  send: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => (mocks.exposed[key] = api) },
  ipcRenderer: {
    invoke: mocks.invoke,
    send: mocks.send,
    on: mocks.on,
    removeListener: mocks.removeListener,
  },
}));

const ID = "k7p2x9qa";
const SUB = FAKE_SUBSCRIPTION.id;

/** Inputs each channel must refuse. Every channel is listed. */
const BAD: Record<InvokeChannel | SendChannel, unknown[]> = {
  "settings:get": [{}, "x"],
  "settings:save": [
    null,
    { idleMinutes: 5 },
    { idleMinutes: 2000 },
    { subscriptionId: "not-a-guid" },
    { region: "East US" },
    { vmSize: "a b" },
    { githubAuth: "password" },
  ],
  "secrets:status": [{}, 1],
  "secrets:save": [
    {},
    // Updated: how Claude Code signs in is part of every save (spec 0002).
    { githubAuth: "token" },
    { githubAuth: "token", claudeAuth: "oauth-token" },
    { githubAuth: "token", claudeAuth: "api-key", anthropicApiKey: "" },
    { githubAuth: "token", githubToken: "has space" },
    { githubAuth: "token", githubToken: "x".repeat(5000) },
    { githubAuth: "token", sessionEnv: { "1BAD": "x" } },
    { githubAuth: "token", extra: 1 },
  ],
  "azure:status": [{}],
  "azure:regions": [{}, { subscriptionId: "x" }],
  "azure:sizes": [{ subscriptionId: SUB }, { subscriptionId: SUB, region: "../x" }],
  "github:repos": [null, { query: "x".repeat(101) }, { query: 5 }],
  "sessions:list": [{}],
  "sessions:open": [
    {},
    { repo: "o" },
    { repo: "o/r/x" },
    { repo: "../r" },
    { repo: "o/.." },
    { repo: "-o/r" },
    { repo: "o/r;rm -rf" },
  ],
  "sessions:close": [{}, { sessionId: "K7P2X9QA" }, { sessionId: "../../etc" }],
  // Updated: "delete" is a choice now, for a VM closing can't reach (T31)
  "sessions:closeChoice": [{ sessionId: ID }, { sessionId: ID, choice: "remove" }],
  "sessions:resume": [{ sessionId: "short" }],
  "terminal:attach": [
    { sessionId: ID, cols: 1, rows: 24 },
    { sessionId: ID, cols: 80, rows: 1001 },
    { sessionId: ID, cols: 80.5, rows: 24 },
  ],
  "terminal:input": [{ sessionId: ID }, { sessionId: ID, data: "x".repeat(64 * 1024 + 1) }],
  "terminal:resize": [{ sessionId: ID, cols: 0, rows: 0 }],
  "app:quitAnswer": [{}, { quit: "yes" }],
};

/** A valid input for each channel, so the refusals above aren't trivial. */
const GOOD: Record<InvokeChannel | SendChannel, unknown> = {
  "settings:get": undefined,
  "settings:save": {
    subscriptionId: SUB,
    region: "local",
    vmSize: "Standard_D8as_v5",
    idleMinutes: 120,
    githubAuth: "token",
  },
  "secrets:status": undefined,
  "secrets:save": {
    githubAuth: "token",
    claudeAuth: "api-key",
    anthropicApiKey: "sk-ant-x",
    githubToken: "github_pat_x",
    sessionEnv: { NPM_TOKEN: "x" },
  },
  "azure:status": undefined,
  "azure:regions": { subscriptionId: SUB },
  "azure:sizes": { subscriptionId: SUB, region: "eastus" },
  "github:repos": { query: "ccc" },
  "sessions:list": undefined,
  "sessions:open": { repo: "cloudcontraptions/cloud-coding-contraptions" },
  "sessions:close": { sessionId: ID },
  "sessions:closeChoice": { sessionId: ID, choice: "push" },
  "sessions:resume": { sessionId: ID },
  "terminal:attach": { sessionId: ID, cols: 80, rows: 24 },
  "terminal:input": { sessionId: ID, data: "ls\r" },
  "terminal:resize": { sessionId: ID, cols: 1000, rows: 2 },
  "app:quitAnswer": { quit: true },
};

const schemaFor = (channel: InvokeChannel | SendChannel) =>
  channel in invokeSchemas
    ? invokeSchemas[channel as InvokeChannel].request
    : sendSchemas[channel as SendChannel];

/** Field names that suggest a secret: such a field may only say whether one is set. */
const SECRET_NAME = /key|token|secret|password|credential|env/i;

function secretFields(schema: unknown, path: string, found: string[]): void {
  const def = (schema as { def?: Record<string, unknown> }).def;
  if (!def) return;
  switch (def.type) {
    case "object":
      for (const [name, field] of Object.entries(
        (schema as { shape: Record<string, unknown> }).shape,
      )) {
        const inner = unwrap(field);
        if (SECRET_NAME.test(name) && (inner as { def: { type: string } }).def.type !== "boolean") {
          found.push(`${path}.${name}`);
        }
        secretFields(field, `${path}.${name}`, found);
      }
      break;
    case "array":
      secretFields(def.element, `${path}[]`, found);
      break;
    case "union":
      for (const option of def.options as unknown[]) secretFields(option, path, found);
      break;
    case "record":
      // Free-form keys and values could hold anything a secret looks like.
      found.push(`${path}{}`);
      break;
    case "optional":
    case "nullable":
    case "default":
      secretFields(def.innerType, path, found);
      break;
  }
}

function unwrap(schema: unknown): unknown {
  let current = schema as { def: { type: string; innerType?: unknown } };
  while (["optional", "nullable", "default"].includes(current.def.type)) {
    current = current.def.innerType as typeof current;
  }
  return current;
}

describe("the IPC contract", () => {
  it("lists every channel once, each with its schemas", () => {
    expect(Object.keys(invokeSchemas).sort()).toEqual([...INVOKE_CHANNELS].sort());
    expect(Object.keys(sendSchemas).sort()).toEqual([...SEND_CHANNELS].sort());
    expect(Object.keys(eventSchemas).sort()).toEqual([...EVENT_CHANNELS].sort());
    const all = [...INVOKE_CHANNELS, ...SEND_CHANNELS, ...EVENT_CHANNELS];
    expect(new Set(all).size).toBe(all.length);
    expect(Object.keys(BAD).sort()).toEqual([...INVOKE_CHANNELS, ...SEND_CHANNELS].sort());
  });

  it("refuses bad input on every channel, and accepts good input", () => {
    for (const [channel, inputs] of Object.entries(BAD) as [
      InvokeChannel | SendChannel,
      unknown[],
    ][]) {
      const schema = schemaFor(channel);
      for (const input of inputs) {
        expect(
          schema.safeParse(input).success,
          `${channel} ${JSON.stringify(input)?.slice(0, 80)}`,
        ).toBe(false);
      }
      expect(schema.safeParse(GOOD[channel]).success, `${channel} good`).toBe(true);
    }
  });

  it("has no response or event field that could carry a secret's value", () => {
    const found: string[] = [];
    for (const [channel, { response }] of Object.entries(invokeSchemas))
      secretFields(response, channel, found);
    for (const [channel, schema] of Object.entries(eventSchemas))
      secretFields(schema, channel, found);
    expect(found).toEqual([]);
    // The check itself finds a secret field.
    const leaky: string[] = [];
    secretFields(z.object({ set: z.object({ githubToken: z.string() }) }), "leaky", leaky);
    expect(leaky).toEqual(["leaky.set.githubToken"]);
  });
});

describe("the preload", () => {
  type Api = {
    invoke(c: string, r?: unknown): Promise<unknown>;
    send(c: string, m: unknown): void;
    on(c: string, l: (p: unknown) => void): () => void;
  };
  let api: Api;
  beforeEach(async () => {
    await import("../preload/index");
    api = mocks.exposed.ccc as Api;
  });

  it("exposes only invoke, send and on, as window.ccc", () => {
    expect(Object.keys(mocks.exposed)).toEqual(["ccc"]);
    expect(Object.keys(api).sort()).toEqual(["invoke", "on", "send"]);
  });

  it("passes the listed channels through and refuses every other", async () => {
    for (const channel of INVOKE_CHANNELS) await api.invoke(channel, GOOD[channel]);
    expect(mocks.invoke.mock.calls.map((c) => c[0])).toEqual([...INVOKE_CHANNELS]);
    for (const channel of SEND_CHANNELS) api.send(channel, GOOD[channel]);
    expect(mocks.send.mock.calls.map((c) => c[0])).toEqual([...SEND_CHANNELS]);
    for (const channel of EVENT_CHANNELS) api.on(channel, () => undefined);
    expect(mocks.on.mock.calls.map((c) => c[0])).toEqual([...EVENT_CHANNELS]);

    expect(() => api.invoke("terminal:input", {})).toThrow(/channel/);
    expect(() => api.send("sessions:open", {})).toThrow(/channel/);
    expect(() => api.on("terminal:input", () => undefined)).toThrow(/channel/);
    expect(() => api.invoke("shell:openExternal", "https://x")).toThrow(/channel/);
  });

  it("gives event listeners the payload only, never the IPC event", () => {
    const seen: unknown[] = [];
    const off = api.on("sessions:changed", (p) => seen.push(p));
    const wrapped = mocks.on.mock.calls.find((c) => c[0] === "sessions:changed")![1] as (
      e: unknown,
      p: unknown,
    ) => void;
    wrapped({ sender: "the IPC event" }, { id: ID });
    expect(seen).toEqual([{ id: ID }]);
    off();
    expect(mocks.removeListener).toHaveBeenCalledWith("sessions:changed", wrapped);
  });

  it("imports nothing but Electron and the channel list, so the sandbox can load it", () => {
    const source = readFileSync(join(import.meta.dirname, "../preload/index.ts"), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["../shared/channels", "electron"]);
  });
});

class FakeIpcMain implements IpcMainLike {
  handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => unknown>();
  listeners = new Map<string, (event: IpcEventLike, ...args: unknown[]) => void>();
  handle(channel: string, handler: (event: IpcEventLike, ...args: unknown[]) => unknown) {
    this.handlers.set(channel, handler);
  }
  on(channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => void) {
    this.listeners.set(channel, listener);
  }
  invoke(channel: string, request?: unknown, url = "app://ccc/index.html") {
    return this.handlers.get(channel)!({ senderFrame: { url } }, request);
  }
  send(channel: string, message: unknown, url = "app://ccc/index.html") {
    this.listeners.get(channel)!({ senderFrame: { url } }, message);
  }
}

describe("the main process handlers", () => {
  let dir: string;
  let db: Db;
  let secrets: MemorySecrets;
  let ipc: FakeIpcMain;
  let manager: { [K in keyof SessionsApi]: ReturnType<typeof vi.fn> };
  let emitted: [string, unknown][];
  let changed: ((s: SessionSummary) => void) | undefined;
  let quit: boolean[];
  let provider: FakeProvider;

  let logLines: string[];

  function register(options: { secrets?: MemorySecrets } = {}) {
    if (options.secrets) secrets = options.secrets;
    provider = new FakeProvider({ root: join(dir, "cloud"), githubBase: "file:///nowhere" });
    registerIpcHandlers(ipc, {
      manager: manager as unknown as SessionsApi,
      provider,
      secrets,
      db,
      log: createLog((line) => logLines.push(line)),
      github: {
        repos: async (token, query) => [{ fullName: `o/${query ?? "r"}-${token.length}` }],
        cliToken: async () => ({
          ok: false,
          reason: "not-signed-in",
          help: "Run `gh auth login`.",
        }),
      },
      emit: (channel, payload) => emitted.push([channel, payload]),
      isTrustedSender: (event) => event.senderFrame?.url.startsWith("app://ccc/") ?? false,
      onQuitAnswer: (answer) => quit.push(answer),
    });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ccc-ipc-"));
    db = openDb(join(dir, "ccc.sqlite"));
    secrets = new MemorySecrets();
    ipc = new FakeIpcMain();
    emitted = [];
    quit = [];
    logLines = [];
    manager = {
      list: vi.fn(() => []),
      open: vi.fn(async () => ({ sessionId: ID })),
      close: vi.fn(async () => ({ closing: true })),
      closeChoice: vi.fn(async () => ({ ok: true })),
      resume: vi.fn(async () => ({ ok: true })),
      attach: vi.fn(async () => undefined),
      input: vi.fn(),
      resize: vi.fn(),
      onChanged: vi.fn((listener: (s: SessionSummary) => void) => {
        changed = listener;
        return () => undefined;
      }),
      prepare: vi.fn(async () => ({ state: "ready" })),
    };
    register();
  });

  afterEach(() => {
    db.close();
    removeTree(dir);
  });

  it("refuses a request its schema refuses, without calling the session manager", async () => {
    expect(await ipc.invoke("sessions:open", { repo: "../r" })).toMatchObject({ kind: "error" });
    ipc.send("terminal:input", { sessionId: ID, data: 5 });
    expect(manager.open).not.toHaveBeenCalled();
    expect(manager.input).not.toHaveBeenCalled();
  });

  it("refuses requests from any page but the app's own", async () => {
    expect(await ipc.invoke("sessions:list", undefined, "https://evil.example/")).toMatchObject({
      kind: "error",
    });
    ipc.send("terminal:input", { sessionId: ID, data: "x" }, "https://evil.example/");
    expect(manager.list).not.toHaveBeenCalled();
    expect(manager.input).not.toHaveBeenCalled();
  });

  it("passes the session manager's errors on with their reason", async () => {
    manager.open.mockRejectedValueOnce(new SessionError("Run `az login` first.", "not-signed-in"));
    expect(await ipc.invoke("sessions:open", { repo: "o/r" })).toEqual({
      kind: "error",
      message: "Run `az login` first.",
      reason: "not-signed-in",
    });
  });

  // Spec 0001 AC-3: the renderer learns which secrets are set, never their values
  it("says which secrets are set, never what they are", async () => {
    secrets.set(SECRET_NAMES.anthropicApiKey, "sk-ant-api03-EXAMPLEexampleEXAMPLE");
    const result = await ipc.invoke("secrets:status");
    expect(result).toEqual({
      kind: "ok",
      value: {
        available: true,
        set: { anthropicApiKey: true, githubToken: false, sessionEnv: false },
      },
    });
    expect(JSON.stringify(result)).not.toContain("sk-ant");
  });

  // Spec 0001 AC-3, AC-18: secrets are saved in the secret store, and the GitHub choice in Settings
  it("saves the secrets, and forgets the token when the GitHub CLI is chosen", async () => {
    const save = {
      githubAuth: "token",
      claudeAuth: "api-key",
      anthropicApiKey: "sk-ant-1",
      githubToken: "github_pat_1",
      sessionEnv: { NPM_TOKEN: "npm_1" },
    };
    expect(await ipc.invoke("secrets:save", save)).toEqual({ kind: "ok", value: { ok: true } });
    expect(secrets.get(SECRET_NAMES.githubToken)).toBe("github_pat_1");
    expect(secrets.getJson(SECRET_NAMES.sessionEnv)).toEqual({ NPM_TOKEN: "npm_1" });
    expect(
      await ipc.invoke("secrets:save", { githubAuth: "gh-cli", claudeAuth: "api-key" }),
    ).toEqual({
      kind: "ok",
      value: { ok: true },
    });
    expect(secrets.has(SECRET_NAMES.githubToken)).toBe(false);
    expect(secrets.get(SECRET_NAMES.anthropicApiKey)).toBe("sk-ant-1");
    expect(loadSettings(db).githubAuth).toBe("gh-cli");
    expect(secrets.has(SECRET_NAMES.sessionEnv)).toBe(true);
  });

  // Spec 0001 AC-18: Settings clears the variables by saving none
  it("forgets the variables when an empty set is saved", async () => {
    const base = { githubAuth: "token", claudeAuth: "api-key" };
    await ipc.invoke("secrets:save", { ...base, sessionEnv: { NPM_TOKEN: "npm_1" } });
    expect(await ipc.invoke("secrets:save", { ...base, sessionEnv: {} })).toEqual({
      kind: "ok",
      value: { ok: true },
    });
    expect(secrets.has(SECRET_NAMES.sessionEnv)).toBe(false);
  });

  // Spec 0001 AC-3: with no keyring, saving is refused with the reason
  it("refuses to save secrets without a keyring, saying why", async () => {
    register({ secrets: new MemorySecrets(false) });
    expect(
      await ipc.invoke("secrets:save", {
        githubAuth: "token",
        claudeAuth: "api-key",
        anthropicApiKey: "sk-ant-1",
      }),
    ).toEqual({
      kind: "ok",
      value: { ok: false, error: "no-keyring", reason: "No keyring is available." },
    });
  });

  // Spec 0002 AC-1: Settings opens on the choice, or on the default for a profile that hasn't
  // made one
  it("gives Settings how Claude Code signs in: the choice, else the key if one is saved", async () => {
    expect(await ipc.invoke("settings:get")).toMatchObject({
      kind: "ok",
      value: { claudeAuth: "subscription" },
    });
    secrets.set(SECRET_NAMES.anthropicApiKey, "sk-ant-1");
    expect(await ipc.invoke("settings:get")).toMatchObject({ value: { claudeAuth: "api-key" } });
    await ipc.invoke("secrets:save", { githubAuth: "token", claudeAuth: "subscription" });
    expect(await ipc.invoke("settings:get")).toMatchObject({
      value: { claudeAuth: "subscription" },
    });
    expect(loadSettings(db).claudeAuth).toBe("subscription");
    // Switching to the subscription keeps the key, for switching back.
    expect(secrets.get(SECRET_NAMES.anthropicApiKey)).toBe("sk-ant-1");
  });

  // Spec 0002 AC-1: only saving credentials changes the choice, so AC-8's check can't be skipped
  it("keeps the stored choice when Settings are saved", async () => {
    await ipc.invoke("secrets:save", { githubAuth: "token", claudeAuth: "subscription" });
    await ipc.invoke("settings:save", {
      idleMinutes: 60,
      githubAuth: "token",
      claudeAuth: "api-key",
    });
    expect(loadSettings(db)).toMatchObject({ idleMinutes: 60, claudeAuth: "subscription" });
  });

  // Spec 0002 AC-7: a subscription token is refused as a variable, in either mode, and nothing
  // is saved
  it.each(["subscription", "api-key"] as const)(
    "refuses a CLAUDE_CODE_OAUTH_TOKEN variable in %s mode, saving nothing",
    async (claudeAuth) => {
      const result = await ipc.invoke("secrets:save", {
        githubAuth: "token",
        claudeAuth,
        githubToken: "github_pat_1",
        sessionEnv: { NPM_TOKEN: "npm_1", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x" },
      });
      expect(result).toEqual({
        kind: "ok",
        value: { ok: false, error: "variable", reason: OAUTH_TOKEN_MESSAGE },
      });
      expect(secrets.has(SECRET_NAMES.sessionEnv)).toBe(false);
      expect(secrets.has(SECRET_NAMES.githubToken)).toBe(false);
      expect(loadSettings(db).claudeAuth).toBeUndefined();
    },
  );

  // Spec 0002 AC-8: in subscription mode, a variable that bills around the subscription is
  // refused, naming it: being added, already saved, or when switching to the subscription
  it("refuses variables that bill around the subscription, added or already saved", async () => {
    const refused = (name: string) => ({
      kind: "ok",
      value: { ok: false, error: "variable", reason: billingVariableMessage(name) },
    });
    expect(
      await ipc.invoke("secrets:save", {
        githubAuth: "token",
        claudeAuth: "subscription",
        sessionEnv: { ANTHROPIC_API_KEY: "sk-ant-1" },
      }),
    ).toEqual(refused("ANTHROPIC_API_KEY"));
    expect(secrets.has(SECRET_NAMES.sessionEnv)).toBe(false);

    // Saved with the key, then switching to the subscription without sending the variables.
    await ipc.invoke("secrets:save", {
      githubAuth: "token",
      claudeAuth: "api-key",
      sessionEnv: { CLAUDE_CODE_USE_BEDROCK: "1" },
    });
    expect(
      await ipc.invoke("secrets:save", { githubAuth: "token", claudeAuth: "subscription" }),
    ).toEqual(refused("CLAUDE_CODE_USE_BEDROCK"));
    expect(loadSettings(db).claudeAuth).toBe("api-key");

    // Clearing the variables while switching works.
    expect(
      await ipc.invoke("secrets:save", {
        githubAuth: "token",
        claudeAuth: "subscription",
        sessionEnv: {},
      }),
    ).toEqual({ kind: "ok", value: { ok: true } });
    expect(loadSettings(db).claudeAuth).toBe("subscription");
  });

  // Spec 0002 AC-8: saving Settings on the subscription is refused with such a variable already
  // saved, as an earlier version could leave it, even when no credential is being saved
  it("refuses to save Settings on the subscription with a billing variable already saved", async () => {
    secrets.setJson(SECRET_NAMES.sessionEnv, { NPM_TOKEN: "npm_1", ANTHROPIC_API_KEY: "sk-ant-1" });
    expect(await ipc.invoke("settings:get")).toMatchObject({
      value: { claudeAuth: "subscription" },
    });
    expect(await ipc.invoke("settings:save", { idleMinutes: 60, githubAuth: "token" })).toEqual({
      kind: "ok",
      value: {
        ok: false,
        errors: { variables: billingVariableMessage("ANTHROPIC_API_KEY") },
      },
    });
    expect(loadSettings(db).idleMinutes).toBe(120);

    // With the key it's allowed.
    secrets.set(SECRET_NAMES.anthropicApiKey, "sk-ant-1");
    expect(await ipc.invoke("settings:save", { idleMinutes: 60, githubAuth: "token" })).toEqual({
      kind: "ok",
      value: { ok: true, setup: { state: "incomplete" } },
    });
    expect(loadSettings(db).idleMinutes).toBe(60);
  });

  // Spec 0002 AC-6: what the Developer types, the pasted sign-in code included, is never logged
  it("never logs terminal input", () => {
    const marker = "pasted-login-code-EXAMPLE-31337";
    ipc.send("terminal:input", { sessionId: ID, data: `${marker}\r` });
    expect(manager.input).toHaveBeenCalledWith(ID, `${marker}\r`);
    expect(logLines.join("\n")).not.toContain(marker);
  });

  // Spec 0001 AC-1: the subscription, region and size must come from Azure's lists
  it("saves Settings only with a subscription, region and size from the lists", async () => {
    const good = {
      subscriptionId: SUB,
      region: FAKE_REGION.name,
      vmSize: "Standard_D8as_v5",
      idleMinutes: 120,
      githubAuth: "token",
    };
    expect(
      await ipc.invoke("settings:save", {
        ...good,
        subscriptionId: "00000000-0000-0000-0000-000000000001",
      }),
    ).toMatchObject({
      kind: "ok",
      value: { ok: false, errors: { subscriptionId: expect.any(String) } },
    });
    expect(await ipc.invoke("settings:save", { ...good, region: "westus" })).toMatchObject({
      value: { ok: false, errors: { region: expect.any(String) } },
    });
    expect(await ipc.invoke("settings:save", { ...good, vmSize: "Standard_B1s" })).toMatchObject({
      value: { ok: false, errors: { vmSize: expect.any(String) } },
    });
    expect(loadSettings(db).subscriptionId).toBeUndefined();
    expect(await ipc.invoke("settings:save", good)).toEqual({
      kind: "ok",
      value: { ok: true, setup: { state: "ready" } },
    });
    expect(manager.prepare).toHaveBeenCalledWith({ subscriptionId: SUB, region: FAKE_REGION.name });
    expect(loadSettings(db)).toMatchObject(good);
  });

  // Spec 0001 AC-2: signed out of Azure, Settings still saves the rest, and asks Azure nothing
  it("checks only changed Azure choices against the lists", async () => {
    const good = {
      subscriptionId: SUB,
      region: FAKE_REGION.name,
      vmSize: "Standard_D8as_v5",
      idleMinutes: 120,
      githubAuth: "token",
    };
    expect(await ipc.invoke("settings:save", good)).toMatchObject({ value: { ok: true } });
    const signedOut = async (): Promise<never> => {
      throw new Error("Please run 'az login' to set up an account.");
    };
    provider.listSubscriptions = signedOut;
    provider.listRegions = signedOut;
    provider.listSizes = signedOut;

    expect(await ipc.invoke("settings:save", { ...good, idleMinutes: 60 })).toMatchObject({
      kind: "ok",
      value: { ok: true },
    });
    expect(loadSettings(db).idleMinutes).toBe(60);
    expect(await ipc.invoke("settings:save", { ...good, vmSize: "Standard_D4as_v5" })).toEqual({
      kind: "error",
      message: "Please run 'az login' to set up an account.",
    });
    expect(loadSettings(db).vmSize).toBe("Standard_D8as_v5");
  });

  it("lists GitHub repos with the stored token, or says how to sign in to gh", async () => {
    secrets.set(SECRET_NAMES.githubToken, "github_pat_12345");
    expect(await ipc.invoke("github:repos", { query: "x" })).toEqual({
      kind: "ok",
      value: [{ fullName: "o/x-16" }],
    });
    await ipc.invoke("secrets:save", { githubAuth: "gh-cli", claudeAuth: "api-key" });
    expect(await ipc.invoke("github:repos", {})).toMatchObject({
      kind: "error",
      message: expect.stringContaining("gh auth login"),
    });
  });

  it("sends session changes to the window, and batches terminal output", async () => {
    changed!({ id: ID } as SessionSummary);
    expect(emitted).toEqual([["sessions:changed", { id: ID }]]);
    expect(await ipc.invoke("terminal:attach", { sessionId: ID, cols: 80, rows: 24 })).toEqual({
      kind: "ok",
      value: { ok: true },
    });
    const onData = manager.attach.mock.calls[0]![2] as (data: string) => void;
    onData("a");
    onData("b");
    onData("c");
    await new Promise((r) => setTimeout(r, 50));
    expect(emitted.slice(1)).toEqual([["terminal:data", { sessionId: ID, data: "abc" }]]);
  });

  it("passes input, resizes and the quit answer on", () => {
    ipc.send("terminal:input", { sessionId: ID, data: "ls\r" });
    ipc.send("terminal:resize", { sessionId: ID, cols: 120, rows: 40 });
    ipc.send("app:quitAnswer", { quit: true });
    expect(manager.input).toHaveBeenCalledWith(ID, "ls\r");
    expect(manager.resize).toHaveBeenCalledWith(ID, { cols: 120, rows: 40 });
    expect(quit).toEqual([true]);
  });
});
