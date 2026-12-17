import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { claudeProjectKey, remoteRepoDir } from "../../sessions/transcript";

export interface FakeClaudeOptions {
  /** The repo folder it runs in. */
  cwd: string;
  /** "owner/name", for the banner and the transcript folder. */
  repo: string;
  /** The VM's home folder (local path). */
  home: string;
  env: Record<string, string | undefined>;
  resume: boolean;
  /** How often it prints a line on its own, like a long-running task. */
  tickMs: number;
}

const SCROLLBACK = 16 * 1024;

const NOT_SIGNED_IN = "Not logged in · Please run /login";

/**
 * Stands in for Claude Code in the fake VM's tmux session. It echoes each prompt, prints a tick
 * line on a timer (attached or not), writes a transcript where Claude Code would, and exits on
 * "/exit". It reports whether GH_TOKEN is set, never its value.
 *
 * Like Claude Code, it has a key when its settings name an apiKeyHelper, and is signed in to a
 * subscription when it finds its credential in ~/.claude/.credentials.json. Otherwise it answers
 * every prompt with "Not logged in", until "/login" and a pasted code write that credential
 * (spec 0002).
 */
export class FakeClaude {
  running = true;
  private output = "";
  private line = "";
  private ticks = 0;
  private auth: "key" | "subscription" | undefined;
  private awaitingCode = false;
  private readonly timer: NodeJS.Timeout;
  private readonly listeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<() => void>();
  private readonly transcript: string;

  constructor(private readonly options: FakeClaudeOptions) {
    const project = claudeProjectKey(remoteRepoDir(options.repo));
    // Like Claude Code, it writes nothing until the first prompt.
    this.transcript = join(options.home, ".claude", "projects", project, "fake-session.jsonl");
    this.print(`Fake Claude Code${options.resume ? " (continued)" : ""} in ${options.repo}\r\n`);
    this.print(`GH_TOKEN ${options.env.GH_TOKEN ? "set" : "missing"}\r\n`);
    this.auth = this.findAuth();
    this.print(`${this.authLine()}\r\n> `);
    this.timer = setInterval(
      () => this.print(`\r\ntick ${++this.ticks}\r\n> ${this.line}`),
      options.tickMs,
    );
    this.timer.unref();
  }

  private get credentialsFile(): string {
    return join(this.options.home, ".claude", ".credentials.json");
  }

  private findAuth(): "key" | "subscription" | undefined {
    if (this.options.env.ANTHROPIC_API_KEY) return "key";
    try {
      const settings: unknown = JSON.parse(
        readFileSync(join(this.options.home, ".claude", "settings.json"), "utf8"),
      );
      if (typeof settings === "object" && settings !== null && "apiKeyHelper" in settings)
        return "key";
    } catch {
      // No settings: no key.
    }
    return existsSync(this.credentialsFile) ? "subscription" : undefined;
  }

  private authLine(): string {
    if (this.auth === "key") return "Signed in with an API key";
    if (this.auth === "subscription") return "Signed in with your Claude subscription";
    return NOT_SIGNED_IN;
  }

  private print(text: string): void {
    this.output = (this.output + text).slice(-SCROLLBACK);
    for (const listener of this.listeners) listener(text);
  }

  /** Keystrokes from the terminal. */
  write(data: string): void {
    if (!this.running) return;
    for (const ch of data) {
      if (ch === "\r" || ch === "\n") {
        const line = this.line;
        this.line = "";
        this.prompt(line);
      } else if (ch === "\x7f") {
        if (this.line) {
          this.line = this.line.slice(0, -1);
          this.print("\b \b");
        }
      } else {
        this.line += ch;
        this.print(ch);
      }
    }
  }

  private prompt(line: string): void {
    if (this.awaitingCode) {
      // The pasted code goes to the sign-in, never into the transcript.
      this.awaitingCode = false;
      this.signIn(line.trim());
      return;
    }
    if (line.trim() === "/login") {
      this.awaitingCode = true;
      this.print(
        "\r\nBrowser didn't open? Use the url below to sign in:\r\n" +
          "https://claude.ai/oauth/authorize?fake=1\r\n\r\nPaste code here if prompted > ",
      );
      return;
    }
    mkdirSync(dirname(this.transcript), { recursive: true });
    appendFileSync(this.transcript, `${JSON.stringify({ type: "user", message: line })}\n`);
    // "$NAME" shows a variable, so tests can check Claude Code's environment (AC-18).
    const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(line.trim());
    if (variable) {
      const name = variable[1]!;
      this.print(`\r\n${name}=${this.options.env[name] ?? "(unset)"}\r\n> `);
      return;
    }
    if (line.trim() === "/exit") {
      this.print("\r\nBye\r\n");
      this.exit();
      return;
    }
    if (!this.auth) {
      this.print(`\r\n${NOT_SIGNED_IN}\r\n> `);
      return;
    }
    this.print(`\r\nYou said: ${line}\r\n> `);
  }

  /** Keeps a fake credential where Claude Code keeps its sign-in on Linux, mode 600. */
  private signIn(code: string): void {
    mkdirSync(dirname(this.credentialsFile), { recursive: true });
    const credential = {
      claudeAiOauth: {
        accessToken: `sk-ant-oat01-fake-${code}`,
        refreshToken: `sk-ant-ort01-fake-${code}`,
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
        subscriptionType: "max",
      },
    };
    writeFileSync(this.credentialsFile, JSON.stringify(credential), { mode: 0o600 });
    chmodSync(this.credentialsFile, 0o600);
    this.auth = "subscription";
    this.print("\r\nLogin successful. Signed in with your Claude subscription\r\n> ");
  }

  /** Like tmux attach: the recent screen, then everything new. Returns the detach function. */
  attach(listener: (data: string) => void): () => void {
    listener(this.output.slice(-4096));
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Returns the function that stops listening. */
  onExit(listener: () => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  exit(): void {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer);
    this.listeners.clear();
    for (const listener of this.exitListeners) listener();
  }
}
