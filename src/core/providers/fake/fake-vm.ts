import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
// ssh2 is CommonJS: the ESM main process sees its exports only through the default import.
import ssh2, { type Connection, type Server, type ServerChannel } from "ssh2";
import { claudeLaunch } from "../../../agent/claude";
import { runCommand } from "../../../agent/commands";
import { loadSession } from "../../../agent/session";
import { nodeSystem, type AgentPaths, type RunResult, type System } from "../../../agent/system";
import { FakeClaude } from "./fake-claude";
import { removeTree } from "./remove-tree";
import { localPath, serveSftp } from "./sftp";

/** The steps setup.sh runs, in its order. */
export const SETUP_STEPS = [
  "base",
  "environment",
  "node",
  "github-cli",
  "claude-code",
  "memory",
  "docker",
  "python",
  "rust",
];

/** Where the fake cloud fails, when a test asks it to. The value is the error message. */
export type FakeFailures = Partial<
  Record<
    | "prepareAccount"
    | "createSessionVm"
    | "startSessionVm"
    | "deleteSessionVm"
    | "setup"
    | "clone"
    | "start-claude"
    | "push-wip",
    string
  >
>;

/** Steps a test holds until it lets them go, as a slow network would. */
export type FakeHolds = Partial<Record<"push-wip", Promise<void>>>;

export interface FakeVmOptions {
  /** The VM's disk: a local folder standing in for "/". */
  root: string;
  hostPrivateKey: string;
  sessionPublicKey: string;
  /** Where the agent clones from, in place of https://github.com. */
  githubBase: string;
  /** The VM's Azure-style resource ID, which its fake IMDS reports. */
  resourceId: string;
  setupStepMs: number;
  claudeTickMs: number;
  /** Shared with the provider, so a test can change them at any time. */
  failures: FakeFailures;
  /** Shared with the provider, like the failures. */
  held: FakeHolds;
  /** Called when the VM asks its fake IMDS to deallocate it. */
  onDeallocate: () => Promise<void>;
  /** Whether the firewall lets the computer reach SSH now. */
  admit: () => boolean;
}

/**
 * A session VM on this computer: an ssh2 server on localhost with the host key and login key from
 * the custom data. It runs the agent's own code over a folder, with real git, emulates tmux, and
 * runs a fake Claude Code. Its /run/ccc is emptied when it stops, like a tmpfs.
 */
export class FakeVm {
  port = 0;
  readonly paths: AgentPaths;
  private server: Server | undefined;
  private readonly clients = new Set<Connection>();
  private claude: FakeClaude | undefined;
  private bootedAt = Date.now();
  private setupTimer: NodeJS.Timeout | undefined;
  private readonly statusFile: string;
  private readonly setupLog: string;
  /** Every command run without a terminal, with its stdin, so tests can check what was sent. */
  readonly commands: { command: string; stdin: string }[] = [];

  constructor(private readonly options: FakeVmOptions) {
    const { root } = options;
    this.paths = {
      home: join(root, "home", "dev"),
      run: join(root, "run", "ccc"),
      state: join(root, "var", "lib", "ccc"),
      claudeBin: "/home/dev/.local/bin/claude",
      agentBin: "/usr/local/bin/ccc-agent",
    };
    this.statusFile = join(this.paths.state, "setup-status");
    this.setupLog = join(options.root, "var", "log", "ccc-setup.log");
  }

  /** First boot: the disk, the SSH server, then setup step by step. */
  async create(): Promise<void> {
    mkdirSync(this.paths.home, { recursive: true });
    mkdirSync(this.paths.state, { recursive: true });
    mkdirSync(dirname(this.setupLog), { recursive: true });
    writeFileSync(this.statusFile, "");
    writeFileSync(this.setupLog, "");
    await this.boot();
    this.runSetup(0);
  }

  async boot(): Promise<void> {
    mkdirSync(this.paths.run, { recursive: true });
    this.bootedAt = Date.now();
    this.server = this.makeServer();
    const server = this.server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    this.port = typeof address === "object" && address ? address.port : 0;
  }

  get running(): boolean {
    return this.server !== undefined;
  }

  /** Drops every SSH connection, as a network change would. */
  dropConnections(): void {
    for (const client of this.clients) client.end();
  }

  /** Ends Claude Code, as if it exited or crashed while no app was connected. */
  killClaude(): void {
    this.claude?.exit();
    this.claude = undefined;
  }

  /** Stops it like a deallocation: connections drop, Claude Code ends, /run/ccc is emptied. */
  async stop(): Promise<void> {
    clearTimeout(this.setupTimer);
    this.claude?.exit();
    this.claude = undefined;
    const server = this.server;
    this.server = undefined;
    for (const client of this.clients) client.end();
    this.clients.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    removeTree(this.paths.run);
  }

  async destroy(): Promise<void> {
    await this.stop();
    removeTree(this.options.root);
  }

  /** A path on the VM as a local path. */
  local(remote: string): string | undefined {
    return localPath(this.options.root, remote);
  }

  private runSetup(index: number): void {
    const name = SETUP_STEPS[index];
    if (name === undefined) {
      const failed = this.options.failures.setup;
      appendFileSync(this.statusFile, failed ? `done failed ${failed}\n` : "done ok\n");
      return;
    }
    appendFileSync(this.statusFile, `step ${name} running\n`);
    appendFileSync(this.setupLog, `==> ${name}\n`);
    this.setupTimer = setTimeout(() => {
      const failed = this.options.failures.setup === name;
      if (failed) appendFileSync(this.setupLog, `E: ${name} failed (injected by the test)\n`);
      appendFileSync(this.statusFile, `step ${name} ${failed ? "failed" : "ok"}\n`);
      this.runSetup(index + 1);
    }, this.options.setupStepMs);
    this.setupTimer.unref();
  }

  /** The agent needs Node, which setup installs. */
  private get nodeReady(): boolean {
    return (
      existsSync(this.statusFile) && readFileSync(this.statusFile, "utf8").includes("step node ok")
    );
  }

  system(stdin: string): System {
    const real = nodeSystem(this.paths, {
      githubBase: this.options.githubBase,
      env: { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    const { failures, held } = this.options;
    const sys: System = {
      ...real,
      readStdin: async () => stdin,
      uptimeSeconds: () => (Date.now() - this.bootedAt) / 1000,
      sshConnections: () => this.clients.size,
      loadAverage: () => [0, 0, 0],
      fetch: (input, init) => this.imds(String(input), init),
      runAttached: async () => 127,
      run: async (cmd, args, runOptions) => {
        if (cmd === "tmux") return this.tmux(sys, args);
        if (cmd === "git" && args[0] === "clone" && failures.clone) {
          return { code: 128, stdout: "", stderr: failures.clone };
        }
        if (cmd === "git" && args[0] === "push") {
          await held["push-wip"];
          if (failures["push-wip"]) return { code: 1, stdout: "", stderr: failures["push-wip"] };
          // GitHub refuses a push without the token, which only /run/ccc holds (T46).
          if (!runOptions?.env?.GH_TOKEN) {
            return {
              code: 128,
              stdout: "",
              stderr: "remote: Invalid username or token.\nfatal: Authentication failed",
            };
          }
        }
        return real.run(cmd, args, runOptions);
      },
    };
    return sys;
  }

  private async imds(url: string, init?: RequestInit): Promise<Response> {
    if (url.includes("/metadata/instance")) {
      return Response.json({ compute: { resourceId: this.options.resourceId } });
    }
    if (url.includes("/metadata/identity/oauth2/token"))
      return Response.json({ access_token: "fake-imds-token" });
    if (url.includes("/deallocate") && init?.method === "POST") {
      await this.options.onDeallocate();
      return new Response(null, { status: 202 });
    }
    return new Response("Not found", { status: 404 });
  }

  private tmux(sys: System, args: string[]): RunResult {
    if (args[0] === "has-session")
      return { code: this.claude?.running ? 0 : 1, stdout: "", stderr: "" };
    if (args[0] === "new-session") {
      const failure = this.options.failures["start-claude"];
      if (failure) return { code: 1, stdout: "", stderr: failure };
      const resume = args.includes("--continue");
      try {
        const launch = claudeLaunch(sys, resume);
        const info = loadSession(sys)!;
        this.claude = new FakeClaude({
          cwd: launch.cwd,
          repo: info.repo,
          home: this.paths.home,
          env: launch.env,
          resume,
          tickMs: this.options.claudeTickMs,
        });
        return { code: 0, stdout: "", stderr: "" };
      } catch (err) {
        return { code: 1, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
      }
    }
    return { code: 1, stdout: "", stderr: `tmux: unknown command ${args[0] ?? ""}` };
  }

  /** A command without a terminal: the agent, `cat`, `tail -n N`, or "command not found". */
  private async exec(command: string, stdin: string): Promise<RunResult> {
    this.commands.push({ command, stdin });
    const argv = command.trim().split(/\s+/);
    if (argv[0] === "ccc-agent" || argv[0] === this.paths.agentBin) {
      if (!this.nodeReady) {
        return {
          code: 127,
          stdout: "",
          stderr: `${this.paths.agentBin}: 2: exec: /usr/bin/node: not found\n`,
        };
      }
      const result = await runCommand(this.system(stdin), argv.slice(1));
      return { code: result.code, stdout: result.output, stderr: "" };
    }
    if (argv[0] === "cat" && argv.length === 2) {
      const file = this.local(argv[1]!);
      if (!file || !existsSync(file))
        return { code: 1, stdout: "", stderr: `cat: ${argv[1]}: No such file or directory\n` };
      return { code: 0, stdout: readFileSync(file, "utf8"), stderr: "" };
    }
    if (argv[0] === "tail" && argv[1] === "-n" && argv.length === 4) {
      const file = this.local(argv[3]!);
      if (!file || !existsSync(file))
        return { code: 1, stdout: "", stderr: `tail: cannot open '${argv[3]}'\n` };
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      return { code: 0, stdout: `${lines.slice(-Number(argv[2])).join("\n")}\n`, stderr: "" };
    }
    return { code: 127, stdout: "", stderr: `bash: ${argv[0] ?? ""}: command not found\n` };
  }

  /** `tmux attach-session -t claude` on a pty. */
  private attach(channel: ServerChannel): void {
    const claude = this.claude;
    if (!claude?.running) {
      channel.write("no sessions\r\n");
      channel.exit(1);
      channel.close();
      return;
    }
    const detach = claude.attach((data) => channel.write(data));
    // Like sshd when the program ends: the exit status, then the channel closes.
    const stopListening = claude.onExit(() => {
      channel.exit(0);
      channel.close();
    });
    channel.on("data", (data: Buffer) => claude.write(data.toString("utf8")));
    channel.on("close", () => {
      detach();
      stopListening();
    });
  }

  private makeServer(): Server {
    const parsed = ssh2.utils.parseKey(this.options.sessionPublicKey);
    if (parsed instanceof Error) throw parsed;
    const allowed = Array.isArray(parsed) ? parsed[0]! : parsed;
    return new ssh2.Server({ hostKeys: [this.options.hostPrivateKey] }, (client) => {
      // The security group drops traffic from any IP but the one its SSH rule names.
      if (!this.options.admit()) {
        client.on("error", () => undefined);
        client.end();
        return;
      }
      this.clients.add(client);
      client.on("close", () => this.clients.delete(client));
      client.on("error", () => undefined);
      client.on("authentication", (ctx) => {
        if (ctx.method !== "publickey" || ctx.username !== "dev") return ctx.reject(["publickey"]);
        if (ctx.key.algo !== allowed.type || !ctx.key.data.equals(allowed.getPublicSSH()))
          return ctx.reject(["publickey"]);
        if (!ctx.signature) return ctx.accept();
        return allowed.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) ? ctx.accept() : ctx.reject();
      });
      client.on("ready", () => {
        client.on("session", (acceptSession) => {
          const session = acceptSession();
          let pty = false;
          session.on("pty", (accept) => {
            pty = true;
            accept?.();
          });
          session.on("window-change", (accept) => accept?.());
          session.on("sftp", (accept) => serveSftp(accept(), this.options.root));
          session.on("exec", (accept, _reject, info) => {
            const channel = accept();
            if (pty && /^tmux attach(-session)? -t claude$/.test(info.command.trim())) {
              this.attach(channel);
              return;
            }
            let stdin = "";
            channel.on("data", (d: Buffer) => (stdin += d.toString("utf8")));
            channel.on("end", () => {
              void this.exec(info.command, stdin).then((result) => {
                if (result.stdout) channel.write(result.stdout);
                if (result.stderr) channel.stderr.write(result.stderr);
                channel.exit(result.code);
                channel.end();
              });
            });
          });
        });
      });
    });
  }
}
