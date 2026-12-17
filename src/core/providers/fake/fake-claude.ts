import { appendFileSync, mkdirSync } from "node:fs";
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

/**
 * Stands in for Claude Code in the fake VM's tmux session. It echoes each prompt, prints a tick
 * line on a timer (attached or not), writes a transcript where Claude Code would, and exits on
 * "/exit". It reports whether GH_TOKEN is set, never its value.
 */
export class FakeClaude {
  running = true;
  private output = "";
  private line = "";
  private ticks = 0;
  private readonly timer: NodeJS.Timeout;
  private readonly listeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<() => void>();
  private readonly transcript: string;

  constructor(private readonly options: FakeClaudeOptions) {
    const project = claudeProjectKey(remoteRepoDir(options.repo));
    // Like Claude Code, it writes nothing until the first prompt.
    this.transcript = join(options.home, ".claude", "projects", project, "fake-session.jsonl");
    this.print(`Fake Claude Code${options.resume ? " (continued)" : ""} in ${options.repo}\r\n`);
    this.print(`GH_TOKEN ${options.env.GH_TOKEN ? "set" : "missing"}\r\n> `);
    this.timer = setInterval(
      () => this.print(`\r\ntick ${++this.ticks}\r\n> ${this.line}`),
      options.tickMs,
    );
    this.timer.unref();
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
    this.print(`\r\nYou said: ${line}\r\n> `);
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
