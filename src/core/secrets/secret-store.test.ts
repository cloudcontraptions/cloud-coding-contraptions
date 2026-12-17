import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemorySecrets } from "./memory";
import {
  FileSecretStore,
  SecretsUnavailableError,
  type Encryptor,
  type Secrets,
} from "./secret-store";

/** A stand-in for safeStorage: reversible, and never leaves the plain text in its output. */
function xorEncryptor(available = true): Encryptor {
  const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
  return {
    availability: () =>
      available
        ? { available: true }
        : { available: false, reason: "No keyring was found (the Secret Service isn't running)." },
    encrypt: (plain) => xor(Buffer.from(`ccc:${plain}`, "utf8")),
    decrypt: (data) => xor(data).toString("utf8").slice(4),
  };
}

const KEY = "sk-ant-api03-EXAMPLEexampleEXAMPLE";
const TOKEN = "github_pat_11EXAMPLE0example_EXAMPLEexample";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ccc-secrets-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function everyFileText(): string {
  return readdirSync(dir)
    .map((f) => readFileSync(join(dir, f)).toString("latin1"))
    .join("\n");
}

describe("FileSecretStore", () => {
  // Spec 0001 AC-3: credentials are encrypted with the keychain and never written in plain text
  it("writes only encrypted bytes and reads the values back", () => {
    const store = new FileSecretStore(dir, xorEncryptor());
    store.set("anthropic-api-key", KEY);
    store.set("github-token", TOKEN);
    const text = everyFileText();
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(TOKEN);
    expect(store.get("anthropic-api-key")).toBe(KEY);
    expect(store.get("github-token")).toBe(TOKEN);
    expect(store.has("github-token")).toBe(true);
  });

  // Spec 0001 AC-3: on Linux with no keyring, the app refuses to save credentials and says why
  it("refuses to save when encryption is unavailable, and gives the reason", () => {
    const store = new FileSecretStore(dir, xorEncryptor(false));
    expect(store.availability()).toEqual({
      available: false,
      reason: "No keyring was found (the Secret Service isn't running).",
    });
    expect(() => store.set("anthropic-api-key", KEY)).toThrow(SecretsUnavailableError);
    expect(() => store.set("anthropic-api-key", KEY)).toThrow(/No keyring/);
    expect(readdirSync(dir)).toEqual([]);
  });

  // Spec 0001 AC-18: session environment variables are stored like the other credentials
  it("stores the session environment encrypted", () => {
    const store = new FileSecretStore(dir, xorEncryptor());
    store.setJson("session-env", { NPM_TOKEN: "npm_EXAMPLEexample123", REGION: "eastus" });
    expect(everyFileText()).not.toContain("npm_EXAMPLEexample123");
    expect(store.getJson("session-env")).toEqual({
      NPM_TOKEN: "npm_EXAMPLEexample123",
      REGION: "eastus",
    });
  });

  it("deletes secrets", () => {
    const store = new FileSecretStore(dir, xorEncryptor());
    store.set("github-token", TOKEN);
    store.delete("github-token");
    expect(store.has("github-token")).toBe(false);
    expect(store.get("github-token")).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses names that could leave its folder", () => {
    const store = new FileSecretStore(dir, xorEncryptor());
    for (const name of ["../x", "a/b", "A", "a.b", ""]) {
      expect(() => store.set(name, "v"), name).toThrow(/name/);
    }
  });

  it("tells a reader each value it hands out, so the log can redact it", () => {
    const seen: string[] = [];
    const store = new FileSecretStore(dir, xorEncryptor(), (v) => seen.push(v));
    store.set("github-token", TOKEN);
    store.get("github-token");
    expect(seen).toContain(TOKEN);
  });
});

describe("MemorySecrets", () => {
  it("behaves like the file store", () => {
    const store: Secrets = new MemorySecrets();
    store.set("session-key-k7p2x9qa", "-----BEGIN OPENSSH PRIVATE KEY-----");
    expect(store.get("session-key-k7p2x9qa")).toContain("OPENSSH");
    store.setJson("session-env", { A: "1" });
    expect(store.getJson("session-env")).toEqual({ A: "1" });
    store.delete("session-key-k7p2x9qa");
    expect(store.has("session-key-k7p2x9qa")).toBe(false);
    expect(new MemorySecrets(false).availability().available).toBe(false);
  });
});
