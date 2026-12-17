import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ssh2 from "ssh2";
import { describe, expect, it } from "vitest";
import { generateKeyPair, publicKeyBlob } from "./keys";

describe("SSH keys", () => {
  // Spec 0001 AC-6: each session gets its own ed25519 key pair and host key
  it("generates ed25519 key pairs in OpenSSH format", () => {
    const pair = generateKeyPair("ccc-k7p2x9qa");
    expect(pair.privateKey).toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(pair.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+ ccc-k7p2x9qa$/);
    const parsed = ssh2.utils.parseKey(pair.privateKey);
    expect(parsed instanceof Error).toBe(false);
    expect(generateKeyPair("x").publicKey).not.toBe(pair.publicKey);
  });

  // ssh2's generator drops a leading zero byte from the public key, about 1 key in 256, and the
  // result doesn't parse. 2,000 keys hit that case with a probability above 99.9%.
  it("never returns a key that doesn't parse", () => {
    for (let i = 0; i < 2000; i++) {
      const pair = generateKeyPair("ccc-r-k7p2");
      const parsed = ssh2.utils.parseKey(pair.privateKey);
      expect(parsed instanceof Error ? parsed.message : "ok").toBe("ok");
      expect(publicKeyBlob(pair.publicKey).length).toBe(51);
    }
  });

  // ssh2 is CommonJS, and the main process is native ESM: Node finds only some of its named
  // exports (not Server or utils), so a named import breaks the built app though tests pass.
  it("is imported through ssh2's default export everywhere in src", () => {
    const named: string[] = [];
    for (const entry of readdirSync(join(import.meta.dirname, "../.."), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const file = join(entry.parentPath, entry.name);
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/^import\s+([^;]*?)\s+from\s+"ssh2";/gm)) {
        const clause = m[1]!;
        if (clause.startsWith("type ")) continue;
        const braces = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
        const values = braces
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s && !s.startsWith("type "));
        if (values.length > 0) named.push(`${entry.name}: ${values.join(", ")}`);
      }
    }
    expect(named).toEqual([]);
  });

  it("reads the raw key from a public key line", () => {
    const pair = generateKeyPair("c");
    const blob = publicKeyBlob(pair.publicKey);
    expect(blob.length).toBeGreaterThan(32);
    expect(publicKeyBlob(pair.publicKey).equals(blob)).toBe(true);
    expect(() => publicKeyBlob("ssh-ed25519 not-base64!")).toThrow();
  });
});
