import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeLaunch, configureClaude, startClaude } from "./claude";
import { writeSecrets } from "./secrets";
import { repoDir } from "./session";
import { testSystem, type TestSystem } from "./test-system";

let sys: TestSystem;
afterEach(() => sys.cleanup());

const SESSION = {
  repo: "cloudcontraptions/cc-app-files",
  sessionName: "cc-app-files-k7p2",
  gitName: "Ada Lovelace",
  gitEmail: "1234+ada@users.noreply.github.com",
  idleMinutes: 120,
};
const SECRETS = {
  anthropicApiKey: "sk-ant-api03-EXAMPLEexampleEXAMPLE",
  githubToken: "github_pat_11EXAMPLE0example_EXAMPLE",
  env: { NPM_TOKEN: "npm_EXAMPLEexample123", REGION: "eastus" },
};

async function git(...args: string[]): Promise<string> {
  return (await sys.run("git", ["config", "--global", ...args])).stdout.trim();
}

function allFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
}

describe("configure-claude", () => {
  // Spec 0001 AC-5: Claude Code starts with no sign-in or key prompt
  it("points Claude Code's apiKeyHelper at the agent, adds the idle hooks and skips onboarding", async () => {
    sys = testSystem();
    mkdirSync(join(sys.paths.home, ".claude"), { recursive: true });
    writeFileSync(
      join(sys.paths.home, ".claude", "settings.json"),
      JSON.stringify({ model: "opus" }),
    );
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const settings = JSON.parse(
      readFileSync(join(sys.paths.home, ".claude", "settings.json"), "utf8"),
    );
    expect(settings.model).toBe("opus");
    expect(settings.apiKeyHelper).toBe("/usr/local/bin/ccc-agent api-key");
    expect(settings.hooks.UserPromptSubmit[0].hooks[0]).toEqual({
      type: "command",
      command: "/usr/local/bin/ccc-agent hook prompt",
    });
    expect(settings.hooks.Stop[0].hooks[0]).toEqual({
      type: "command",
      command: "/usr/local/bin/ccc-agent hook stop",
    });
    const state = JSON.parse(readFileSync(join(sys.paths.home, ".claude.json"), "utf8"));
    expect(state.hasCompletedOnboarding).toBe(true);
  });

  // Spec 0001 AC-14: Claude Code doesn't run its Stop hook when the Developer interrupts a turn
  // (Esc) or the turn ends on an API error, so those hooks tell the idle check it's waiting too,
  // and the VM can still stop (T50)
  it("tells the idle check Claude Code is waiting after an interrupted or failed turn", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const settings = JSON.parse(
      readFileSync(join(sys.paths.home, ".claude", "settings.json"), "utf8"),
    );
    for (const event of ["Stop", "Interrupt", "StopFailure"]) {
      expect(settings.hooks[event], event).toEqual([
        { hooks: [{ type: "command", command: "/usr/local/bin/ccc-agent hook stop" }] },
      ]);
    }
  });

  // Spec 0001 AC-4, AC-5: a new session opens on Claude Code, not its folder-trust prompt
  it("trusts only the session's repo folder in Claude Code, keeping everything else", async () => {
    sys = testSystem();
    const repo = repoDir(sys, SESSION.repo);
    writeFileSync(
      join(sys.paths.home, ".claude.json"),
      JSON.stringify({
        numStartups: 3,
        projects: {
          "/home/dev/elsewhere": { allowedTools: ["Bash"], hasTrustDialogAccepted: false },
          [repo]: { allowedTools: [] },
        },
      }),
    );
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const state = JSON.parse(readFileSync(join(sys.paths.home, ".claude.json"), "utf8"));
    expect(state).toEqual({
      numStartups: 3,
      hasCompletedOnboarding: true,
      projects: {
        "/home/dev/elsewhere": { allowedTools: ["Bash"], hasTrustDialogAccepted: false },
        [repo]: { allowedTools: [], hasTrustDialogAccepted: true },
      },
    });
  });

  it("trusts the repo folder when Claude Code has no state file yet", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const state = JSON.parse(readFileSync(join(sys.paths.home, ".claude.json"), "utf8"));
    expect(state.projects).toEqual({
      [repoDir(sys, SESSION.repo)]: { hasTrustDialogAccepted: true },
    });
  });

  // Spec 0001 AC-5: gh and git push work without signing in
  it("makes gh git's credential helper and sets the Developer's name and email", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    expect(await git("--get", "user.name")).toBe("Ada Lovelace");
    expect(await git("--get", "user.email")).toBe("1234+ada@users.noreply.github.com");
    expect(await git("--get-all", "credential.https://github.com.helper")).toContain(
      "gh auth git-credential",
    );
  });

  // Spec 0001 AC-7: no token is written to Claude Code's or git's files
  it("writes no token into any file in the home folder", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SECRETS);
    await writeSecrets(sys);
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const text = allFiles(sys.paths.home)
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    expect(text).not.toContain(SECRETS.githubToken);
    expect(text).not.toContain(SECRETS.anthropicApiKey);
    expect(text).not.toContain(SECRETS.env.NPM_TOKEN);
  });

  // Spec 0002 AC-3: a subscription session's Claude Code has no apiKeyHelper, so it can't get a
  // key from the app; one left from an earlier configuration is removed
  it("writes no apiKeyHelper for a subscription session, and removes one already there", async () => {
    sys = testSystem();
    mkdirSync(join(sys.paths.home, ".claude"), { recursive: true });
    writeFileSync(
      join(sys.paths.home, ".claude", "settings.json"),
      JSON.stringify({ model: "opus", apiKeyHelper: "/usr/local/bin/ccc-agent api-key" }),
    );
    sys.stdin = JSON.stringify({ ...SESSION, claudeAuth: "subscription" });
    await configureClaude(sys);
    const settings = JSON.parse(
      readFileSync(join(sys.paths.home, ".claude", "settings.json"), "utf8"),
    );
    expect(settings).not.toHaveProperty("apiKeyHelper");
    expect(settings.model).toBe("opus");
    expect(settings.hooks.Stop[0].hooks[0].command).toBe("/usr/local/bin/ccc-agent hook stop");

    // With the key, it's written as before.
    sys.stdin = JSON.stringify({ ...SESSION, claudeAuth: "api-key" });
    await configureClaude(sys);
    expect(
      JSON.parse(readFileSync(join(sys.paths.home, ".claude", "settings.json"), "utf8"))
        .apiKeyHelper,
    ).toBe("/usr/local/bin/ccc-agent api-key");
  });

  // Spec 0002 AC-9: a session configured before spec 0002 opened with the key, and keeps it
  it("treats a session with no claudeAuth as an API key session, and refuses an unknown one", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    expect(
      JSON.parse(readFileSync(join(sys.paths.home, ".claude", "settings.json"), "utf8"))
        .apiKeyHelper,
    ).toBe("/usr/local/bin/ccc-agent api-key");
    sys.stdin = JSON.stringify({ ...SESSION, claudeAuth: "oauth-token" });
    await expect(configureClaude(sys)).rejects.toThrow(/claudeAuth/);
  });

  it("refuses an invalid repo or session", async () => {
    sys = testSystem();
    for (const repo of ["../x", "o/r;rm", "o", "o/r/x"]) {
      sys.stdin = JSON.stringify({ ...SESSION, repo });
      await expect(configureClaude(sys)).rejects.toThrow(/repo/);
    }
  });
});

describe("run-claude", () => {
  // Spec 0001 AC-5, AC-18: Claude Code gets GH_TOKEN and the Developer's variables in its environment
  it("starts Claude Code with GH_TOKEN and the session variables", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify(SECRETS);
    await writeSecrets(sys);
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    const launch = claudeLaunch(sys, false);
    expect(launch.command).toBe(sys.paths.claudeBin);
    expect(launch.args).toEqual([]);
    expect(launch.cwd).toBe(join(sys.paths.home, "work", "cloudcontraptions", "cc-app-files"));
    expect(launch.env.GH_TOKEN).toBe(SECRETS.githubToken);
    expect(launch.env.NPM_TOKEN).toBe("npm_EXAMPLEexample123");
    expect(launch.env.REGION).toBe("eastus");
    expect(launch.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(claudeLaunch(sys, true).args).toEqual(["--continue"]);
  });

  /** What the Developer's variables could carry that Claude Code must never get. */
  const SMUGGLED = {
    CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-EXAMPLE",
    ANTHROPIC_API_KEY: "sk-ant-api03-SMUGGLED",
    ANTHROPIC_AUTH_TOKEN: "bearer-EXAMPLE",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CODE_USE_FOUNDRY: "1",
  };

  // Spec 0002 AC-7, AC-8: whatever got past Settings, a subscription session's Claude Code gets
  // no subscription token and nothing that bills around the subscription
  it("strips the refused variables from a subscription session's Claude Code", async () => {
    sys = testSystem();
    const withoutKey = { githubToken: SECRETS.githubToken, env: SECRETS.env };
    sys.stdin = JSON.stringify({ ...withoutKey, env: { ...SECRETS.env, ...SMUGGLED } });
    await writeSecrets(sys);
    sys.stdin = JSON.stringify({ ...SESSION, claudeAuth: "subscription" });
    await configureClaude(sys);
    sys.env.ANTHROPIC_API_KEY = "from-the-vm-environment";
    const { env } = claudeLaunch(sys, false);
    for (const name of Object.keys(SMUGGLED)) expect(env[name], name).toBeUndefined();
    expect(env.NPM_TOKEN).toBe("npm_EXAMPLEexample123");
    expect(env.GH_TOKEN).toBe(SECRETS.githubToken);
  });

  // Spec 0002 AC-7: an API key session never gets a subscription token either; the Developer's
  // other variables reach it as before
  it("strips only the subscription token from an API key session's Claude Code", async () => {
    sys = testSystem();
    sys.stdin = JSON.stringify({ ...SECRETS, env: { ...SECRETS.env, ...SMUGGLED } });
    await writeSecrets(sys);
    sys.stdin = JSON.stringify({ ...SESSION, claudeAuth: "api-key" });
    await configureClaude(sys);
    const { env } = claudeLaunch(sys, false);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBe("1");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-api03-SMUGGLED");
  });
});

describe("start-claude", () => {
  it("starts Claude Code in a detached tmux session in the repo", async () => {
    let running = false;
    sys = testSystem({
      tmux: (args) => {
        if (args[0] === "has-session") return { code: running ? 0 : 1, stdout: "", stderr: "" };
        if (args[0] === "new-session") running = true;
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    expect(await startClaude(sys, { resume: false })).toEqual({ ok: true, started: true });
    const repoDir = join(sys.paths.home, "work", "cloudcontraptions", "cc-app-files");
    expect(sys.calls).toContain(
      `tmux new-session -d -s claude -x 200 -y 50 -c ${repoDir} /usr/local/bin/ccc-agent run-claude`,
    );
    expect(await startClaude(sys, { resume: true })).toEqual({ ok: true, started: false });
    expect(sys.calls.filter((c) => c.startsWith("tmux new-session"))).toHaveLength(1);
  });

  it("passes --continue when resuming a conversation", async () => {
    sys = testSystem({
      tmux: (args) => ({ code: args[0] === "has-session" ? 1 : 0, stdout: "", stderr: "" }),
    });
    sys.stdin = JSON.stringify(SESSION);
    await configureClaude(sys);
    await startClaude(sys, { resume: true });
    expect(sys.calls.at(-1)).toMatch(/run-claude --continue$/);
    expect(statSync(sys.paths.state).isDirectory()).toBe(true);
  });
});
