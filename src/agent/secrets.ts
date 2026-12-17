import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { isRecord, readJson, writeFileAtomic } from "./files";
import type { System } from "./system";

/** What the app sends to the VM. Lives only in memory-only storage, readable by the session user. */
export interface VmSecrets {
  /** None for a session that signs in with a Claude subscription (spec 0002). */
  anthropicApiKey?: string;
  githubToken: string;
  /** The Developer's variables for every session. */
  env: Record<string, string>;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Checks the shape. Never puts a value in an error message. */
function parseSecrets(raw: unknown): VmSecrets {
  if (!isRecord(raw)) throw new Error("Invalid secrets: expected an object");
  const { anthropicApiKey, githubToken, env = {} } = raw;
  if (anthropicApiKey !== undefined && (typeof anthropicApiKey !== "string" || !anthropicApiKey))
    throw new Error("Invalid secrets: anthropicApiKey must be a string");
  if (typeof githubToken !== "string" || !githubToken)
    throw new Error("Invalid secrets: githubToken must be a string");
  if (!isRecord(env)) throw new Error("Invalid secrets: env must be an object");
  for (const [name, value] of Object.entries(env)) {
    if (!ENV_NAME.test(name) || typeof value !== "string")
      throw new Error("Invalid secrets: env has an invalid variable");
  }
  const secrets: VmSecrets = { githubToken, env: env as Record<string, string> };
  if (anthropicApiKey !== undefined) secrets.anthropicApiKey = anthropicApiKey;
  return secrets;
}

function secretsFile(sys: System): string {
  return join(sys.paths.run, "secrets.json");
}

/** `write-secrets`: reads the secrets from stdin (never arguments) into memory-only storage. */
export async function writeSecrets(sys: System): Promise<{ ok: true }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await sys.readStdin());
  } catch {
    // JSON.parse's own message quotes the input, so it's never passed on.
    throw new Error("Invalid secrets: not JSON");
  }
  const secrets = parseSecrets(raw);
  mkdirSync(sys.paths.run, { recursive: true, mode: 0o700 });
  chmodSync(sys.paths.run, 0o700);
  writeFileAtomic(secretsFile(sys), JSON.stringify(secrets), 0o600);
  return { ok: true };
}

export function readSecrets(sys: System): VmSecrets | undefined {
  const raw = readJson(secretsFile(sys));
  if (raw === undefined) return undefined;
  try {
    return parseSecrets(raw);
  } catch {
    return undefined;
  }
}

/** `api-key`: Claude Code's apiKeyHelper. Prints the key and nothing else. */
export function apiKey(sys: System): string {
  const secrets = readSecrets(sys);
  if (!secrets) throw new Error("No secrets on this VM yet: reopen the session from the app");
  if (!secrets.anthropicApiKey) {
    throw new Error("This session signs in with a Claude subscription: it has no API key");
  }
  return secrets.anthropicApiKey;
}
