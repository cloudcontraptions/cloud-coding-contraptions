import type { ClientChannel } from "ssh2";

export interface TerminalSize {
  cols: number;
  rows: number;
}

/** An interactive program on the VM (tmux attach), over an SSH channel with a pty. */
export class Terminal {
  private readonly dataListeners: ((data: string) => void)[] = [];
  private readonly exitListeners: ((code: number | null) => void)[] = [];
  /** Output that arrived before anyone listened. */
  private pending = "";

  constructor(private readonly channel: ClientChannel) {
    let code: number | null = null;
    // Always read: a channel nobody reads never ends, so its close would never be seen.
    const onData = (d: Buffer) => this.emit(d.toString("utf8"));
    channel.on("data", onData);
    channel.stderr.on("data", onData);
    channel.on("exit", (c: number | null) => (code = c));
    channel.on("close", () => this.exitListeners.forEach((l) => l(code)));
  }

  private emit(text: string): void {
    if (this.dataListeners.length === 0) {
      this.pending = (this.pending + text).slice(-64 * 1024);
      return;
    }
    for (const listener of this.dataListeners) listener(text);
  }

  write(data: string): void {
    this.channel.write(data);
  }

  resize(cols: number, rows: number): void {
    this.channel.setWindow(rows, cols, 0, 0);
  }

  onData(listener: (data: string) => void): void {
    this.dataListeners.push(listener);
    if (this.pending) {
      const pending = this.pending;
      this.pending = "";
      listener(pending);
    }
  }

  /** Called when the program ends or the connection drops. */
  onExit(listener: (code: number | null) => void): void {
    this.exitListeners.push(listener);
  }

  close(): void {
    this.channel.close();
  }
}
