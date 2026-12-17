import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Availability = { available: true } | { available: false; reason: string };

/** Encrypts with the operating system's keychain. The main process wraps Electron's safeStorage. */
export interface Encryptor {
  availability(): Availability;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

/** Where the app keeps credentials: encrypted on disk, never in SQLite or the log. */
export interface Secrets {
  availability(): Availability;
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  has(name: string): boolean;
  delete(name: string): void;
  getJson<T>(name: string): T | undefined;
  setJson(name: string, value: unknown): void;
}

export class SecretsUnavailableError extends Error {
  constructor(reason: string) {
    super(`Credentials can't be saved: ${reason}`);
    this.name = "SecretsUnavailableError";
  }
}

/** The names the app keeps its secrets under. */
export const SECRET_NAMES = {
  anthropicApiKey: "anthropic-api-key",
  /** Absent when "Use my GitHub CLI sign-in" is chosen. */
  githubToken: "github-token",
  /** The session environment variables, as a JSON object (AC-18). */
  sessionEnv: "session-env",
} as const;

/** Each session's SSH private key. */
export function sessionKeySecret(sessionId: string): string {
  return `session-key-${sessionId}`;
}

/** Secret names are file names: lowercase letters, digits and dashes only. */
export function checkSecretName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error(`Invalid secret name: ${JSON.stringify(name)}`);
}

/** One encrypted file per secret, in a folder only this user can read. */
export class FileSecretStore implements Secrets {
  constructor(
    private readonly dir: string,
    private readonly encryptor: Encryptor,
    /** Told about every value handed out, so the log can redact it. */
    private readonly onReveal: (value: string) => void = () => undefined,
  ) {}

  availability(): Availability {
    return this.encryptor.availability();
  }

  private file(name: string): string {
    checkSecretName(name);
    return join(this.dir, `${name}.bin`);
  }

  set(name: string, value: string): void {
    const file = this.file(name);
    const availability = this.encryptor.availability();
    if (!availability.available) throw new SecretsUnavailableError(availability.reason);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, this.encryptor.encrypt(value), { mode: 0o600 });
    this.onReveal(value);
  }

  get(name: string): string | undefined {
    const file = this.file(name);
    if (!existsSync(file)) return undefined;
    const value = this.encryptor.decrypt(readFileSync(file));
    this.onReveal(value);
    return value;
  }

  has(name: string): boolean {
    return existsSync(this.file(name));
  }

  delete(name: string): void {
    rmSync(this.file(name), { force: true });
  }

  getJson<T>(name: string): T | undefined {
    const raw = this.get(name);
    if (raw === undefined) return undefined;
    const value = JSON.parse(raw) as T;
    revealStrings(value, this.onReveal);
    return value;
  }

  setJson(name: string, value: unknown): void {
    this.set(name, JSON.stringify(value));
    revealStrings(value, this.onReveal);
  }
}

/** Reports each string inside a JSON value, so values stored together are each redacted. */
export function revealStrings(value: unknown, onReveal: (value: string) => void): void {
  if (typeof value === "string") onReveal(value);
  else if (Array.isArray(value)) value.forEach((v) => revealStrings(v, onReveal));
  else if (value && typeof value === "object")
    Object.values(value).forEach((v) => revealStrings(v, onReveal));
}
