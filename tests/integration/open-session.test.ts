import { existsSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SECRET_NAMES } from "../../src/core/secrets/secret-store";
import { SessionError } from "../../src/core/sessions/session-manager";
import { loadSettings, saveSettings } from "../../src/core/store/settings";
import {
  filesContaining,
  IDENTITY,
  makeSessionEnv,
  SECRET_VALUES,
  SECRETS,
  type SessionEnv,
} from "./helpers/session-env";

let env: SessionEnv;
beforeEach(async () => (env = await makeSessionEnv()));
afterEach(async () => env.cleanup());

describe("opening a session", () => {
  // Spec 0001 AC-4: a new session shows each step and ends with Claude Code running in the repo
  it("creates the VM, installs tools, clones and starts Claude Code, one step at a time", async () => {
    const { sessionId } = await env.manager.open("o/r");
    const session = await env.waitFor(sessionId, ["running", "failed"]);
    expect(session).toMatchObject({ state: "running", step: null, error: null, repo: "o/r" });
    expect(session.name).toMatch(/^r-[a-z0-9]{4}$/);
    expect(env.events.filter((e) => e.id === sessionId).map((e) => `${e.state} ${e.step}`)).toEqual(
      [
        "creating create-vm",
        "preparing install-tools",
        "preparing clone",
        "preparing start-claude",
        "running null",
      ],
    );
    expect(env.manager.list().map((s) => s.id)).toEqual([sessionId]);

    expect(existsSync(env.provider.vmPath(sessionId, "/home/dev/work/o/r/README.md"))).toBe(true);
    const screen = await env.attach(sessionId);
    await expect.poll(() => screen.text).toContain("Fake Claude Code in o/r");
    env.manager.input(sessionId, "hello\r");
    await expect.poll(() => screen.text).toContain("You said: hello");
  });

  // Spec 0001 AC-5: commits carry the Developer's GitHub name and no-reply email, with no sign-in prompts
  it("sets up git and Claude Code without a sign-in", async () => {
    const { sessionId } = await env.manager.open("o/r");
    await env.waitFor(sessionId, ["running"]);
    const gitconfig = readFileSync(env.provider.vmPath(sessionId, "/home/dev/.gitconfig"), "utf8");
    expect(gitconfig).toContain(IDENTITY.name);
    expect(gitconfig).toContain(IDENTITY.email);
    const settings = readFileSync(
      env.provider.vmPath(sessionId, "/home/dev/.claude/settings.json"),
      "utf8",
    );
    expect(JSON.parse(settings)).toMatchObject({
      apiKeyHelper: "/usr/local/bin/ccc-agent api-key",
    });
    const screen = await env.attach(sessionId);
    await expect.poll(() => screen.text).toContain("GH_TOKEN set");
  });

  // Spec 0001 AC-5: the secrets reach the VM only on write-secrets' stdin
  it("sends the secrets only on write-secrets' stdin, never in a command line or the custom data", async () => {
    const { sessionId } = await env.manager.open("o/r");
    await env.waitFor(sessionId, ["running"]);
    const commands = env.provider.vmCommands(sessionId);
    for (const c of commands) {
      for (const value of SECRET_VALUES) expect(c.command).not.toContain(value);
      if (SECRET_VALUES.some((v) => c.stdin.includes(v)))
        expect(c.command).toBe("ccc-agent write-secrets");
    }
    expect(commands.filter((c) => c.command === "ccc-agent write-secrets")).toHaveLength(1);
    const customData = env.provider.customData(sessionId)!;
    for (const value of SECRET_VALUES) expect(customData).not.toContain(value);
  });

  // Spec 0001 AC-18: the Developer's variables reach Claude Code, and live only in memory-only storage
  it("gives Claude Code the Developer's variables, stored on the VM only under /run/ccc", async () => {
    const { sessionId } = await env.manager.open("o/r");
    await env.waitFor(sessionId, ["running"]);
    const screen = await env.attach(sessionId);
    await expect.poll(() => screen.text).toContain("Fake Claude Code");
    env.manager.input(sessionId, "$NPM_TOKEN\r");
    await expect.poll(() => screen.text).toContain(`NPM_TOKEN=${SECRETS.env.NPM_TOKEN}`);
    env.manager.input(sessionId, "$PLAIN_SETTING\r");
    await expect.poll(() => screen.text).toContain("PLAIN_SETTING=plain-value-42");
    env.manager.input(sessionId, "$ANTHROPIC_API_KEY\r");
    await expect.poll(() => screen.text).toContain("ANTHROPIC_API_KEY=(unset)");

    const root = env.provider.vmPath(sessionId, "/");
    const hits = filesContaining(root, SECRET_VALUES).map((f) =>
      relative(root, f).split(sep).join("/"),
    );
    expect(hits).toEqual(["run/ccc/secrets.json"]);
  });

  // Spec 0001 AC-7: nothing secret on the computer outside the secret store
  it("keeps every secret and the session key out of SQLite and the log", async () => {
    const { sessionId } = await env.manager.open("o/r");
    await env.waitFor(sessionId, ["running"]);
    const privateKey = env.secrets.get(`session-key-${sessionId}`)!;
    expect(privateKey).toContain("PRIVATE KEY");
    const hits = filesContaining(env.dir, [...SECRET_VALUES, privateKey.split("\n")[1]!]);
    expect(hits.filter((f) => !f.startsWith(env.provider.vmPath(sessionId, "/")))).toEqual([]);
    expect(env.logLines.join("\n")).not.toMatch(/sk-ant-|github_pat_|npm_EXAMPLE|PRIVATE KEY/);
  });

  // Spec 0001 AC-8: each session gets its own VM
  it("opens two sessions at once, each on its own VM", async () => {
    const [a, b] = await Promise.all([env.manager.open("o/r"), env.manager.open("o/r")]);
    await env.waitFor(a.sessionId, ["running"]);
    await env.waitFor(b.sessionId, ["running"]);
    expect(env.provider.sessionIds()).toEqual([a.sessionId, b.sessionId].sort());
    expect(env.manager.get(a.sessionId)!.name).not.toBe(env.manager.get(b.sessionId)!.name);
  });

  it("uses the GitHub CLI's token when Settings says so", async () => {
    env.secrets.delete(SECRET_NAMES.githubToken);
    saveSettings(env.db, { ...loadSettings(env.db), githubAuth: "gh-cli" });
    const { sessionId } = await env.manager.open("o/r");
    await env.waitFor(sessionId, ["running"]);
    const write = env.provider
      .vmCommands(sessionId)
      .find((c) => c.command === "ccc-agent write-secrets")!;
    expect(JSON.parse(write.stdin)).toMatchObject({ githubToken: SECRETS.githubToken });
  });
});

describe("what opening needs first", () => {
  // Spec 0001 AC-2: signed out, New session says how to sign in and creates nothing
  it("refuses when the Azure CLI isn't signed in", async () => {
    env.provider.signIn = "not-signed-in";
    const error = await env.manager.open("o/r").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionError);
    expect(error).toMatchObject({
      reason: "not-signed-in",
      message: expect.stringContaining("az login"),
    });
    expect(env.provider.sessionIds()).toEqual([]);
    expect(env.manager.list()).toEqual([]);
  });

  // Spec 0001 AC-3: the credentials must be set before a session starts
  it("refuses without an Anthropic API key or GitHub token", async () => {
    env.secrets.delete(SECRET_NAMES.anthropicApiKey);
    await expect(env.manager.open("o/r")).rejects.toMatchObject({
      reason: "credentials",
      message: expect.stringMatching(/Anthropic API key/),
    });
    env.secrets.set(SECRET_NAMES.anthropicApiKey, SECRETS.anthropicApiKey);
    env.secrets.delete(SECRET_NAMES.githubToken);
    await expect(env.manager.open("o/r")).rejects.toMatchObject({
      reason: "credentials",
      message: expect.stringMatching(/GitHub token/),
    });
    expect(env.provider.sessionIds()).toEqual([]);
  });

  it("refuses when the GitHub CLI isn't signed in, saying how to fix it", async () => {
    saveSettings(env.db, { ...loadSettings(env.db), githubAuth: "gh-cli" });
    env.cliToken = {
      ok: false,
      reason: "not-signed-in",
      help: "Run `gh auth login` in a terminal.",
    };
    await expect(env.manager.open("o/r")).rejects.toMatchObject({
      reason: "github",
      message: expect.stringContaining("gh auth login"),
    });
  });

  it("refuses until Settings has a subscription, region and size", async () => {
    saveSettings(env.db, { idleMinutes: 120, githubAuth: "token" });
    await expect(env.manager.open("o/r")).rejects.toMatchObject({ reason: "settings" });
  });

  it("refuses a repo that isn't owner/name", async () => {
    for (const repo of ["o", "o/r/x", "../r", "o/..", "o/r;rm"]) {
      await expect(env.manager.open(repo), repo).rejects.toMatchObject({ reason: "settings" });
    }
  });
});
