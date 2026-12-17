import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClaude } from "../../src/core/providers/fake/fake-claude";
import { FakeProvider } from "../../src/core/providers/fake/fake-provider";
import type { AccountSettings, SessionVm, SessionVmSpec } from "../../src/core/providers/provider";
import {
  connectSsh,
  HostKeyMismatchError,
  type SshConnection,
} from "../../src/core/ssh/connection";
import { generateKeyPair, type KeyPair } from "../../src/core/ssh/keys";
import type { Terminal } from "../../src/core/ssh/terminal";
import { buildCustomData } from "../../src/core/vm/custom-data";
import { makeFakeGitHub, type FakeGitHub } from "./helpers/github";
import { checkProviderContract } from "./provider-contract";
import { removeTree } from "../support/remove-tree";

const ACCOUNT: AccountSettings = {
  subscriptionId: "00000000-0000-0000-0000-00000000fa6e",
  region: "local",
  installId: "ab12cd34",
  ownerId: "11111111-2222-3333-4444-555555555555",
};
const SECRETS = {
  anthropicApiKey: "sk-ant-api03-EXAMPLEexampleEXAMPLE",
  githubToken: "github_pat_11EXAMPLE0example_EXAMPLE",
  env: { NPM_TOKEN: "npm_EXAMPLEexample123" },
};
const SESSION = {
  repo: "o/r",
  sessionName: "r-k7p2",
  gitName: "Ada",
  gitEmail: "ada@example.com",
  idleMinutes: 120,
};

let root: string;
let github: FakeGitHub;
let provider: FakeProvider;
let hostKey: KeyPair;
let sessionKey: KeyPair;
let connections: SshConnection[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ccc-fake-cloud-"));
  github = makeFakeGitHub(["o/r"]);
  provider = new FakeProvider({
    root,
    githubBase: github.base,
    account: { objectId: ACCOUNT.ownerId, tenantId: "t", displayName: "ada@example.com" },
    setupStepMs: 1,
    claudeTickMs: 20,
  });
  hostKey = generateKeyPair("host");
  sessionKey = generateKeyPair("session");
});

afterEach(async () => {
  for (const c of connections) c.close();
  connections = [];
  await provider.shutdown();
  github.cleanup();
  removeTree(root);
});

function spec(sessionId: string): SessionVmSpec {
  return {
    account: ACCOUNT,
    sessionId,
    vmSize: "Standard_D8as_v5",
    sessionPublicKey: sessionKey.publicKey,
    customData: buildCustomData({
      hostKey,
      sessionPublicKey: sessionKey.publicKey,
      agent: "// agent",
    }),
  };
}

async function connect(vm: SessionVm, overrides: { hostKey?: string; privateKey?: string } = {}) {
  const c = await connectSsh({
    host: vm.publicIp!,
    port: vm.sshPort,
    username: "dev",
    privateKey: overrides.privateKey ?? sessionKey.privateKey,
    hostKey: overrides.hostKey ?? hostKey.publicKey,
    readyTimeoutMs: 5_000,
  });
  connections.push(c);
  return c;
}

/** Waits for setup (the agent needs Node, which setup installs), then returns the status. */
async function waitForSetup(c: SshConnection) {
  let status: { setup: { done: boolean; failed?: string } } | undefined;
  await expect
    .poll(
      async () => {
        const r = await c.exec("ccc-agent status");
        status = r.code === 0 ? JSON.parse(r.stdout) : undefined;
        return status?.setup.done;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return status!;
}

async function readyVm(sessionId = "k7p2x9qa") {
  const vm = await provider.createSessionVm(spec(sessionId));
  const c = await connect(vm);
  await waitForSetup(c);
  await c.execJson("ccc-agent write-secrets", JSON.stringify(SECRETS));
  await c.execJson("ccc-agent configure-claude", JSON.stringify(SESSION));
  return { vm, c };
}

function collect(terminal: Terminal) {
  const out = { text: "" };
  terminal.onData((d) => (out.text += d));
  return out;
}

describe("the fake provider", () => {
  it("runs the provider contract: create, list by tag, stop, start and delete", async () => {
    await checkProviderContract(
      {
        provider,
        account: ACCOUNT,
        ip: "203.0.113.7",
        spec,
        stop: async (id) => provider.stopVm(id),
      },
      "k7p2x9qa",
    );
  });

  // Spec 0001 AC-6: the fake VM, like a real one, accepts only the session key and presents the app's host key
  it("serves SSH with the custom data's host key, for the session key only", async () => {
    const vm = await provider.createSessionVm(spec("k7p2x9qa"));
    expect(vm.publicIp).toBe("127.0.0.1");
    await expect(connect(vm)).resolves.toBeDefined();
    await expect(connect(vm, { hostKey: generateKeyPair("x").publicKey })).rejects.toBeInstanceOf(
      HostKeyMismatchError,
    );
    await expect(connect(vm, { privateKey: generateKeyPair("x").privateKey })).rejects.toThrow();
  });

  it("runs the agent's commands, with git against the local GitHub", async () => {
    const { c } = await readyVm();
    expect(await c.execJson("ccc-agent clone")).toMatchObject({ ok: true, cloned: true });
    expect(await c.execJson("ccc-agent start-claude")).toEqual({ ok: true, started: true });
    expect(await c.execJson("ccc-agent status")).toMatchObject({
      configured: true,
      cloned: true,
      claudeRunning: true,
    });
    expect(await c.execJson("ccc-agent work")).toMatchObject({ ok: true, clean: true });
    expect((await c.exec("cat /var/lib/ccc/setup-status")).stdout).toContain("done ok");
    expect((await c.exec("no-such-command")).code).toBe(127);
  });

  it("has a fake Claude Code that echoes prompts, keeps printing while detached and writes a transcript", async () => {
    const { c } = await readyVm();
    await c.execJson("ccc-agent clone");
    await c.execJson("ccc-agent start-claude");
    const first = await c.openTerminal("tmux attach-session -t claude", { cols: 100, rows: 30 });
    const out = collect(first);
    await expect.poll(() => out.text).toContain("Fake Claude Code");
    expect(out.text).toContain("GH_TOKEN set");
    expect(out.text).not.toContain(SECRETS.githubToken);
    first.write("hello there\r");
    await expect.poll(() => out.text).toContain("You said: hello there");
    const ticks = () =>
      Math.max(0, ...[...out.text.matchAll(/tick (\d+)/g)].map((m) => Number(m[1])));
    const before = ticks();
    first.close();
    await new Promise((r) => setTimeout(r, 200));
    const second = await c.openTerminal("tmux attach-session -t claude", { cols: 100, rows: 30 });
    const again = collect(second);
    await expect
      .poll(() => Math.max(0, ...[...again.text.matchAll(/tick (\d+)/g)].map((m) => Number(m[1]))))
      .toBeGreaterThan(before + 3);
    second.close();
    const local = mkdtempSync(join(tmpdir(), "ccc-transcript-"));
    try {
      const result = await c.download("/home/dev/.claude/projects/-home-dev-work-o-r", local);
      expect(result.files).toHaveLength(1);
      expect(readFileSync(join(local, result.files[0]!), "utf8")).toContain("hello there");
    } finally {
      removeTree(local);
    }
  });

  it("ends the terminal when Claude Code exits", async () => {
    const { c } = await readyVm();
    await c.execJson("ccc-agent clone");
    await c.execJson("ccc-agent start-claude");
    const t = await c.openTerminal("tmux attach-session -t claude", { cols: 80, rows: 24 });
    let exited = false;
    t.onExit(() => (exited = true));
    t.write("/exit\r");
    await expect.poll(() => exited).toBe(true);
    expect(await c.execJson("ccc-agent status")).toMatchObject({ claudeRunning: false });
  });

  it("loses the memory-only secrets when the VM stops", async () => {
    const { vm, c } = await readyVm();
    expect((await c.exec("ccc-agent api-key")).stdout).toBe(SECRETS.anthropicApiKey);
    await provider.stopVm(vm.sessionId);
    expect(c.isClosed).toBe(true);
    const started = await provider.startSessionVm(ACCOUNT, vm.sessionId);
    const c2 = await connect(started);
    expect((await c2.exec("ccc-agent api-key")).code).toBe(1);
    expect(await c2.execJson("ccc-agent status")).toMatchObject({
      configured: true,
      claudeRunning: false,
    });
  });

  it("stops itself through its fake IMDS when idle", async () => {
    const { vm, c } = await readyVm();
    await provider.deallocateFromVm(vm.sessionId);
    expect((await provider.getSessionVm(ACCOUNT, vm.sessionId))?.powerState).toBe("stopped");
    expect(c.isClosed).toBe(true);
  });
});

describe("the fake provider's failures and seeds", () => {
  // Spec 0001 AC-15: any step can fail
  it("fails creating the VM when told to, leaving nothing", async () => {
    provider.failures.createSessionVm = "Azure said no";
    await expect(provider.createSessionVm(spec("k7p2x9qa"))).rejects.toThrow("Azure said no");
    expect(await provider.listSessionVms(ACCOUNT)).toEqual([]);
  });

  it("fails a setup step when told to", async () => {
    provider.failures.setup = "docker";
    const vm = await provider.createSessionVm(spec("k7p2x9qa"));
    const status = await waitForSetup(await connect(vm));
    expect(status.setup.failed).toBe("docker");
  });

  it("fails the clone, the Claude Code start and the wip push when told to", async () => {
    const { vm, c } = await readyVm();
    provider.failures.clone = "fatal: repository not found";
    expect(await c.exec("ccc-agent clone")).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("repository not found"),
    });
    delete provider.failures.clone;
    await c.execJson("ccc-agent clone");
    provider.failures["start-claude"] = "tmux: server exited";
    expect(await c.exec("ccc-agent start-claude")).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("server exited"),
    });
    provider.failures["push-wip"] = "remote: rejected by policy";
    writeFileSync(provider.vmPath(vm.sessionId, "/home/dev/work/o/r/new.txt"), "work\n");
    expect(await c.exec("ccc-agent push-wip")).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("rejected by policy"),
    });
  });

  // Spec 0001 AC-13: VMs of another owner or installation aren't listed
  it("lists only this owner's and installation's VMs, including ones the app has no record of", async () => {
    provider.seedVm({ ...ACCOUNT, sessionId: "aaaa1111" });
    provider.seedVm({ ...ACCOUNT, ownerId: "someone-else", sessionId: "bbbb2222" });
    provider.seedVm({ ...ACCOUNT, installId: "zz99yy88", sessionId: "cccc3333" });
    expect((await provider.listSessionVms(ACCOUNT)).map((v) => v.sessionId)).toEqual(["aaaa1111"]);
  });

  // Spec 0001 AC-2: the fake can be signed out
  it("can be signed out of its CLI", async () => {
    provider.signIn = "not-signed-in";
    expect(await provider.checkSignIn()).toMatchObject({
      signedIn: false,
      help: expect.stringContaining("az login"),
    });
    provider.signIn = "signed-in";
    expect(await provider.checkSignIn()).toMatchObject({
      signedIn: true,
      account: { objectId: ACCOUNT.ownerId },
    });
  });
});

describe("the fake Claude Code", () => {
  let home: string;
  let claude: FakeClaude | undefined;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ccc-fake-claude-"));
  });
  afterEach(() => {
    claude?.exit();
    claude = undefined;
    removeTree(home);
  });

  function start(): { screen: () => string } {
    let text = "";
    claude = new FakeClaude({
      cwd: join(home, "work", "o", "r"),
      repo: "o/r",
      home,
      env: { GH_TOKEN: "github_pat_EXAMPLE" },
      resume: false,
      tickMs: 60_000,
    });
    claude.attach((data) => (text += data));
    return { screen: () => text };
  }

  function claudeSettings(settings: object): void {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(settings));
  }

  const credentials = () => join(home, ".claude", ".credentials.json");

  // Spec 0002 AC-3: with no key and no sign-in, it says it isn't signed in, like Claude Code
  it("starts signed out without a key or a sign-in, and asks for /login", () => {
    const { screen } = start();
    expect(screen()).toContain("Not logged in · Please run /login");
    claude!.write("hello\r");
    expect(screen()).not.toContain("You said: hello");
    expect(screen().split("Please run /login")).toHaveLength(3);
  });

  it("has a key when Claude Code's settings give it an apiKeyHelper", () => {
    claudeSettings({ apiKeyHelper: "/usr/local/bin/ccc-agent api-key" });
    const { screen } = start();
    expect(screen()).toContain("Signed in with an API key");
    claude!.write("hello\r");
    expect(screen()).toContain("You said: hello");
  });

  // Spec 0002 AC-4: /login shows a link, takes the pasted code, and keeps the sign-in where Claude
  // Code does on Linux, readable by the session user only
  it("signs in with /login and a pasted code, keeping a fake credential in ~/.claude", () => {
    claudeSettings({});
    const { screen } = start();
    claude!.write("/login\r");
    expect(screen()).toContain("https://claude.ai/oauth/authorize?fake=1");
    expect(screen()).toContain("Paste code here if prompted > ");
    expect(existsSync(credentials())).toBe(false);
    claude!.write("fake-code-123\r");
    expect(screen()).toContain("Login successful");
    const saved = JSON.parse(readFileSync(credentials(), "utf8"));
    expect(saved.claudeAiOauth.accessToken).toBe("sk-ant-oat01-fake-fake-code-123");
    if (process.platform !== "win32") expect(statSync(credentials()).mode & 0o777).toBe(0o600);
    claude!.write("hello\r");
    expect(screen()).toContain("You said: hello");
  });

  // Spec 0002 AC-5: started again, it reads its sign-in and needs no new /login
  it("starts signed in when it finds its credential", () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(credentials(), JSON.stringify({ claudeAiOauth: { accessToken: "x" } }));
    const { screen } = start();
    expect(screen()).toContain("Signed in with your Claude subscription");
    claude!.write("hello\r");
    expect(screen()).toContain("You said: hello");
  });
});
