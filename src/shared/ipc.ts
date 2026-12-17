import { z } from "zod";
import { CLAUDE_AUTHS } from "../core/settings/claude-auth";
import { sessionEnvSchema, settingsSchema } from "../core/settings/settings";
import type { EventChannel, InvokeChannel, SendChannel } from "./channels";

// Every IPC message's shape. The main process validates each request with these; responses and
// events are typed by them. No response or event carries a secret's value (src/main/ipc.test.ts).

const SESSION_ID = /^[a-z0-9]{8}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** GitHub's rules: an owner is letters, digits and single dashes; a repo name adds "_" and ".". */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;

const sessionId = z.string().regex(SESSION_ID);
const subscriptionId = z.string().regex(GUID);
const regionName = z.string().regex(/^[a-z0-9]{1,50}$/);
const terminalSize = {
  cols: z.number().int().min(2).max(1000),
  rows: z.number().int().min(2).max(1000),
};
const repoName = z.string().refine((repo) => {
  const [owner, name, ...rest] = repo.split("/");
  return (
    rest.length === 0 &&
    !!owner &&
    !!name &&
    OWNER.test(owner) &&
    REPO.test(name) &&
    name !== "." &&
    name !== ".."
  );
}, "Use owner/name");

/** A credential as typed: one line, no spaces or control characters. */
const credential = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => [...value].every((c) => c.charCodeAt(0) > 32 && c.charCodeAt(0) !== 127), {
    message: "One line, with no spaces",
  });

const okTrue = z.object({ ok: z.literal(true) });

const unsavedWork = z.object({
  branch: z.string().nullable(),
  clean: z.boolean(),
  changed: z.array(z.object({ path: z.string(), status: z.string() })),
  changedTotal: z.number(),
  unpushed: z.array(
    z.object({
      branch: z.string(),
      count: z.number(),
      commits: z.array(z.object({ sha: z.string(), subject: z.string() })),
    }),
  ),
  stashes: z.array(z.object({ index: z.number(), subject: z.string() })),
});

export const sessionSummary = z.object({
  id: z.string(),
  name: z.string(),
  repo: z.string(),
  state: z.enum([
    "creating",
    "preparing",
    "running",
    "stopped",
    "closing",
    "deleting",
    "failed",
    "deleted",
  ]),
  step: z.enum(["create-vm", "install-tools", "clone", "start-claude"]).nullable(),
  error: z.string().nullable(),
  errorSeq: z.number().int().nonnegative(),
  work: unsavedWork.nullable(),
  pushing: z.boolean(),
  leftover: z.boolean(),
  saveFailed: z.boolean(),
  stillBilled: z.boolean(),
  checkFailed: z.boolean(),
  orphan: z.boolean(),
  /** How its Claude Code signs in (spec 0002); null for an orphan, which has no record. */
  claudeAuth: z.enum(CLAUDE_AUTHS).nullable(),
});
export type SessionSummary = z.infer<typeof sessionSummary>;

/** Field errors from saving Settings. */
const settingsErrors = z.object({
  subscriptionId: z.string().optional(),
  region: z.string().optional(),
  vmSize: z.string().optional(),
  idleMinutes: z.string().optional(),
  githubAuth: z.string().optional(),
  /** A saved session variable this mode refuses, named (spec 0002 AC-8). */
  variables: z.string().optional(),
});

/** Whether the chosen subscription and region are ready for sessions (AC-1). */
export const accountSetup = z.union([
  z.object({ state: z.literal("ready") }),
  z.object({ state: z.literal("incomplete") }),
  /** The self-stop role is missing, and only an admin can create it. */
  z.object({ state: z.literal("needs-admin"), adminCommand: z.string() }),
  z.object({ state: z.literal("failed"), error: z.string() }),
]);

export const invokeSchemas = {
  "settings:get": {
    request: z.undefined(),
    // The choice, or the default for a profile that hasn't made one (spec 0002 AC-1).
    response: settingsSchema.extend({ claudeAuth: z.enum(CLAUDE_AUTHS) }),
  },
  "settings:save": {
    request: settingsSchema,
    response: z.union([
      z.object({ ok: z.literal(true), setup: accountSetup }),
      z.object({ ok: z.literal(false), errors: settingsErrors }),
    ]),
  },
  "secrets:status": {
    request: z.undefined(),
    response: z.object({
      available: z.boolean(),
      reason: z.string().optional(),
      set: z.object({
        anthropicApiKey: z.boolean(),
        githubToken: z.boolean(),
        sessionEnv: z.boolean(),
      }),
    }),
  },
  "secrets:save": {
    request: z
      .object({
        anthropicApiKey: credential.optional(),
        githubAuth: z.enum(["token", "gh-cli"]),
        /** Saved with the credentials, so the variables are always checked against it (AC-8). */
        claudeAuth: z.enum(CLAUDE_AUTHS),
        githubToken: credential.optional(),
        sessionEnv: sessionEnvSchema.optional(),
      })
      .strict(),
    response: z.union([
      okTrue,
      z.object({ ok: z.literal(false), error: z.literal("no-keyring"), reason: z.string() }),
      /** A session variable the app refuses to store, or to use in this mode (AC-7, AC-8). */
      z.object({ ok: z.literal(false), error: z.literal("variable"), reason: z.string() }),
    ]),
  },
  "azure:status": {
    request: z.undefined(),
    response: z.union([
      z.object({
        signedIn: z.literal(true),
        account: z.object({ objectId: z.string(), tenantId: z.string(), displayName: z.string() }),
        subscriptions: z.array(
          z.object({ id: z.string(), name: z.string(), tenantId: z.string() }),
        ),
      }),
      z.object({
        signedIn: z.literal(false),
        reason: z.enum(["not-installed", "not-signed-in", "unavailable"]),
        help: z.string(),
      }),
    ]),
  },
  "azure:regions": {
    request: z.object({ subscriptionId }),
    response: z.array(z.object({ name: z.string(), displayName: z.string() })),
  },
  "azure:sizes": {
    request: z.object({ subscriptionId, region: regionName }),
    response: z.array(
      z.object({
        name: z.string(),
        vcpus: z.number(),
        memoryGb: z.number(),
        suggested: z.boolean(),
      }),
    ),
  },
  "github:repos": {
    request: z.object({ query: z.string().max(100).optional() }),
    response: z.array(z.object({ fullName: z.string() })),
  },
  "sessions:list": { request: z.undefined(), response: z.array(sessionSummary) },
  "sessions:open": {
    request: z.object({ repo: repoName }),
    response: z.object({ sessionId: z.string() }),
  },
  "sessions:close": {
    request: z.object({ sessionId }),
    response: z.union([
      z.object({ work: unsavedWork }),
      z.object({ closing: z.literal(true) }),
      // The VM couldn't be reached to check for unsaved work: "Delete without saving" is offered.
      z.object({ unreachable: z.string() }),
    ]),
  },
  "sessions:closeChoice": {
    request: z.object({ sessionId, choice: z.enum(["push", "discard", "keep", "delete"]) }),
    response: z.union([okTrue, z.object({ error: z.string() })]),
  },
  "sessions:resume": { request: z.object({ sessionId }), response: okTrue },
  "terminal:attach": { request: z.object({ sessionId, ...terminalSize }), response: okTrue },
} satisfies Record<InvokeChannel, { request: z.ZodType; response: z.ZodType }>;

export const sendSchemas = {
  "terminal:input": z.object({ sessionId, data: z.string().max(64 * 1024) }),
  "terminal:resize": z.object({ sessionId, ...terminalSize }),
  "app:quitAnswer": z.object({ quit: z.boolean() }),
} satisfies Record<SendChannel, z.ZodType>;

export const eventSchemas = {
  "sessions:changed": sessionSummary,
  "terminal:data": z.object({ sessionId: z.string(), data: z.string() }),
  /** How many sessions keep their VMs running, and costing money, if the app quits (AC-17). */
  "app:quitRequested": z.object({
    running: z.number().int().nonnegative(),
    unfinished: z.number().int().nonnegative(),
    /** The orphan tabs' names. */
    orphans: z.array(z.string()),
    allocated: z.number().int().nonnegative(),
  }),
} satisfies Record<EventChannel, z.ZodType>;

export type InvokeRequest<C extends InvokeChannel> = z.infer<(typeof invokeSchemas)[C]["request"]>;
export type InvokeResponse<C extends InvokeChannel> = z.infer<
  (typeof invokeSchemas)[C]["response"]
>;
export type SendMessage<C extends SendChannel> = z.infer<(typeof sendSchemas)[C]>;
export type EventPayload<C extends EventChannel> = z.infer<(typeof eventSchemas)[C]>;

/** Every answer to an invoke: the response, or why there's none. */
export type IpcResult<T> =
  { kind: "ok"; value: T } | { kind: "error"; message: string; reason?: string };

/** What the preload exposes as `window.ccc`. */
export interface CccApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...request: InvokeRequest<C> extends undefined ? [] : [InvokeRequest<C>]
  ): Promise<IpcResult<InvokeResponse<C>>>;
  send<C extends SendChannel>(channel: C, message: SendMessage<C>): void;
  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void;
}
