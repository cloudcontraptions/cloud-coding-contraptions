import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface Log {
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, error?: unknown): void;
  /** Registers a value that must never appear in the log. */
  addSecret(value: string): void;
}

const REDACTED = "[redacted]";

/** Shapes of credentials redacted even when nobody registered them. */
const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/** Values shorter than this aren't redacted: they'd blank out ordinary words. */
const MIN_SECRET_LENGTH = 8;

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Text with every given secret (and its JSON-escaped form) and every token-shaped value replaced.
 * For the log, and for error messages the app stores or shows.
 */
export function redactSecrets(text: string, secrets: Iterable<string>): string {
  let out = text;
  const values = [...secrets].filter((s) => s.length >= MIN_SECRET_LENGTH);
  for (const secret of values.sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join(REDACTED);
    const json = JSON.stringify(secret).slice(1, -1);
    if (json !== secret) out = out.split(json).join(REDACTED);
  }
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

/** A log that writes one line per entry through `write`, with every secret redacted first. */
export function createLog(write: (line: string) => void): Log {
  const secrets = new Set<string>();
  const redact = (text: string) => redactSecrets(text, secrets);

  function entry(level: string, message: string, extra?: unknown): void {
    const tail = extra === undefined ? "" : ` ${describe(extra)}`;
    const text = redact(`${message}${tail}`).replace(/\r?\n/g, "\\n");
    write(`${new Date().toISOString()} ${level} ${text}`);
  }

  return {
    info: (message, data) => entry("info", message, data),
    warn: (message, data) => entry("warn", message, data),
    error: (message, error) => entry("error", message, error),
    addSecret(value) {
      if (value.length >= MIN_SECRET_LENGTH) secrets.add(value);
    },
  };
}

/** A log appended to a file. */
export function createFileLog(file: string): Log {
  mkdirSync(dirname(file), { recursive: true });
  return createLog((line) => appendFileSync(file, `${line}\n`, { mode: 0o600 }));
}
