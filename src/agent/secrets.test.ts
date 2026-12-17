import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { apiKey, readSecrets, writeSecrets } from "./secrets";
import { testSystem, type TestSystem } from "./test-system";

let sys: TestSystem;
afterEach(() => sys.cleanup());

const SECRETS = {
  anthropicApiKey: "sk-ant-api03-EXAMPLEexampleEXAMPLE",
  githubToken: "github_pat_11EXAMPLE0example_EXAMPLE",
  env: { NPM_TOKEN: "npm_EXAMPLEexample123" },
};

describe("write-secrets", () => {
  // Spec 0001 AC-7: the tokens exist only in the VM's memory-only storage, readable by the session user only
  it("writes the secrets from stdin to /run/ccc with mode 600, and never echoes them", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SECRETS);
    const result = await writeSecrets(sys);
    expect(JSON.stringify(result)).not.toContain(SECRETS.githubToken);
    expect(JSON.stringify(result)).not.toContain(SECRETS.anthropicApiKey);
    const file = join(sys.paths.run, "secrets.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(SECRETS);
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(sys.paths.run).mode & 0o777).toBe(0o700);
    }
    expect(readSecrets(sys)).toEqual(SECRETS);
  });

  it("refuses malformed input without repeating it", async () => {
    sys = testSystem();
    for (const bad of [
      "not json sk-ant-xyz",
      JSON.stringify({ anthropicApiKey: 5 }),
      JSON.stringify({ ...SECRETS, env: { "1BAD": "x" } }),
    ]) {
      sys.stdin = bad;
      await expect(writeSecrets(sys)).rejects.toThrow(/secrets/);
      await writeSecrets(sys).catch((e: Error) => expect(e.message).not.toContain("sk-ant-xyz"));
    }
  });

  // Spec 0002 AC-3: a subscription session's VM gets no Anthropic key, and has none to give
  it("accepts secrets without an API key, and then has no key to print", async () => {
    sys = testSystem();
    const withoutKey = { githubToken: SECRETS.githubToken, env: SECRETS.env };
    sys.stdin = JSON.stringify(withoutKey);
    await writeSecrets(sys);
    expect(readSecrets(sys)).toEqual(withoutKey);
    expect(readFileSync(join(sys.paths.run, "secrets.json"), "utf8")).not.toContain("anthropic");
    expect(() => apiKey(sys)).toThrow("This session signs in with a Claude subscription");
  });

  it("refuses an empty API key", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify({ ...SECRETS, anthropicApiKey: "" });
    await expect(writeSecrets(sys)).rejects.toThrow(/anthropicApiKey/);
  });

  // Spec 0001 AC-5: Claude Code's apiKeyHelper gets the key without it being in any config file
  it("prints the API key for Claude Code's apiKeyHelper", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SECRETS);
    await writeSecrets(sys);
    expect(apiKey(sys)).toBe(SECRETS.anthropicApiKey);
  });
});
