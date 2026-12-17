import { z } from "zod";
import { CLAUDE_AUTHS } from "./claude-auth";

/** Minutes a session may sit idle, with no app connected, before its VM stops itself. */
export const IDLE_MINUTES_DEFAULT = 120;
export const IDLE_MINUTES_MIN = 10;
export const IDLE_MINUTES_MAX = 1440;

/** The VM size Settings suggests: one session's builds and tests fit. */
export const SUGGESTED_VM = { vcpus: 8, memoryGb: 32 } as const;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const settingsSchema = z.object({
  subscriptionId: z.string().regex(GUID, "Choose a subscription from the list").optional(),
  region: z
    .string()
    .regex(/^[a-z0-9]+$/, "Choose a region from the list")
    .optional(),
  vmSize: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/, "Choose a size from the list")
    .optional(),
  idleMinutes: z
    .number()
    .int("Use whole minutes")
    .min(IDLE_MINUTES_MIN, `At least ${IDLE_MINUTES_MIN} minutes`)
    .max(IDLE_MINUTES_MAX, "At most 24 hours")
    .default(IDLE_MINUTES_DEFAULT),
  githubAuth: z.enum(["token", "gh-cli"]).default("token"),
  /** No default: a profile from before spec 0002 resolves it from whether a key is saved. */
  claudeAuth: z.enum(CLAUDE_AUTHS).optional(),
});

/** Non-secret settings. Secrets live in the SecretStore, never here. */
export type Settings = z.infer<typeof settingsSchema>;

export const defaultSettings: Settings = settingsSchema.parse({});

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

function errorsOf(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? String(issue.path[0]) : "_";
    errors[key] ??= issue.message;
  }
  return errors;
}

export function validateSettings(
  input: unknown,
): { ok: true; settings: Settings } | { ok: false; errors: Record<string, string> } {
  const result = settingsSchema.safeParse(input);
  return result.success
    ? { ok: true, settings: result.data }
    : { ok: false, errors: errorsOf(result.error) };
}

/** Names a shell accepts as environment variables. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const ENV_VALUE_MAX = 32 * 1024;
export const ENV_COUNT_MAX = 100;

export const sessionEnvSchema = z
  .record(
    z.string().regex(ENV_NAME, "Use letters, digits and underscores, not starting with a digit"),
    z.string().max(ENV_VALUE_MAX, "At most 32 KB"),
  )
  .refine((env) => Object.keys(env).length <= ENV_COUNT_MAX, `At most ${ENV_COUNT_MAX} variables`);

/** Environment variables the Developer sets for every session. Stored as a secret. */
export type SessionEnv = z.infer<typeof sessionEnvSchema>;

export function validateSessionEnv(input: unknown): Validation<SessionEnv> {
  const result = sessionEnvSchema.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, errors: errorsOf(result.error) };
}
