// ssh2 is CommonJS: the ESM main process sees its exports only through the default import.
import ssh2, { type Client, type PublicKeyAuthMethod, type SFTPWrapper } from "ssh2";
import { downloadFolder, type DownloadOptions, type DownloadResult } from "./download";
import { publicKeyBlob } from "./keys";
import { Terminal, type TerminalSize } from "./terminal";

export class HostKeyMismatchError extends Error {
  constructor(host: string) {
    super(
      `The VM at ${host} presented a host key that isn't the one the app made for this session. ` +
        "The app won't connect: the connection may be intercepted.",
    );
    this.name = "HostKeyMismatchError";
  }
}

export class CommandError extends Error {
  constructor(
    readonly command: string,
    readonly code: number,
    readonly stderr: string,
  ) {
    super(
      `"${command.split(" ")[0]}" failed (exit ${code}): ${stderr.trim() || "no error output"}`,
    );
    this.name = "CommandError";
  }
}

export interface ConnectOptions {
  host: string;
  port?: number;
  username: string;
  /** The session's private key (OpenSSH). */
  privateKey: string;
  /** The host key the app generated for this VM (OpenSSH public key line). */
  hostKey: string;
  readyTimeoutMs?: number;
}

/** The most output `exec` keeps. */
export const EXEC_MAX_BYTES = 4 * 1024 * 1024;

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Opens an SSH connection that accepts only the pinned host key and offers only the session key. */
export async function connectSsh(options: ConnectOptions): Promise<SshConnection> {
  const expected = publicKeyBlob(options.hostKey);
  let mismatch = false;
  const publicKeyOnly: PublicKeyAuthMethod = {
    type: "publickey",
    username: options.username,
    key: options.privateKey,
  };
  const client = new ssh2.Client();
  await new Promise<void>((resolve, reject) => {
    client.once("ready", () => resolve());
    client.once("error", (err) => {
      reject(mismatch ? new HostKeyMismatchError(options.host) : err);
    });
    // A server that closes the connection before the handshake gives no error, and ssh2 stops its
    // ready timer: without this the connect would never end. After an error or "ready" it does
    // nothing, because a promise settles once.
    client.once("close", () => {
      reject(new Error(`${options.host} closed the connection before the SSH handshake.`));
    });
    client.connect({
      host: options.host,
      port: options.port ?? 22,
      username: options.username,
      readyTimeout: options.readyTimeoutMs ?? 20_000,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 4,
      // Never trust on first use: the app made this VM's host key and put it there itself.
      hostVerifier: (key: Buffer) => {
        const ok = key.equals(expected);
        if (!ok) mismatch = true;
        return ok;
      },
      // The session key only: no password, no keyboard-interactive, no agent.
      authHandler: [publicKeyOnly],
    });
  });
  return new SshConnection(client);
}

export class SshConnection {
  private closed = false;
  private closeListeners: (() => void)[] = [];

  constructor(private readonly client: Client) {
    client.on("close", () => {
      this.closed = true;
      this.closeListeners.forEach((l) => l());
    });
    client.on("error", () => undefined);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  /**
   * Runs a command. Input goes on stdin (never in the command line), then stdin is closed. The VM
   * is untrusted, so output past `maxBytes` (4 MB) ends the command with an error.
   */
  exec(command: string, stdin?: string, maxBytes = EXEC_MAX_BYTES): Promise<ExecResult> {
    return new Promise((resolve, reject) => {
      this.client.exec(command, (err, channel) => {
        if (err) return reject(err);
        let stdout = "";
        let stderr = "";
        let bytes = 0;
        let code = -1;
        let tooLong = false;
        const take = (d: Buffer, add: (text: string) => void) => {
          bytes += d.length;
          if (bytes > maxBytes) {
            if (!tooLong) channel.close();
            tooLong = true;
            return;
          }
          add(d.toString("utf8"));
        };
        channel.on("data", (d: Buffer) => take(d, (t) => (stdout += t)));
        channel.stderr.on("data", (d: Buffer) => take(d, (t) => (stderr += t)));
        channel.on("exit", (c: number | null) => (code = c ?? -1));
        channel.on("close", () => {
          if (tooLong)
            reject(new CommandError(command, code, `more than ${maxBytes} bytes of output`));
          else resolve({ code, stdout, stderr });
        });
        channel.end(stdin);
      });
    });
  }

  /** Runs a command that prints JSON, and returns the parsed value. */
  async execJson<T = unknown>(command: string, stdin?: string): Promise<T> {
    const result = await this.exec(command, stdin);
    if (result.code !== 0)
      throw new CommandError(command, result.code, result.stderr || result.stdout);
    try {
      return JSON.parse(result.stdout) as T;
    } catch {
      throw new CommandError(command, result.code, `not JSON: ${result.stdout.slice(0, 200)}`);
    }
  }

  /** Starts an interactive program with a pty. */
  openTerminal(command: string, size: TerminalSize): Promise<Terminal> {
    return new Promise((resolve, reject) => {
      this.client.exec(
        command,
        { pty: { term: "xterm-256color", cols: size.cols, rows: size.rows } },
        (err, channel) => (err ? reject(err) : resolve(new Terminal(channel))),
      );
    });
  }

  private sftp(): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) =>
      this.client.sftp((err, sftp) => (err ? reject(err) : resolve(sftp))),
    );
  }

  /** Copies a folder from the VM to the computer, refusing unsafe names and links. */
  async download(
    remoteDir: string,
    localDir: string,
    options?: DownloadOptions,
  ): Promise<DownloadResult> {
    const sftp = await this.sftp();
    try {
      return await downloadFolder(sftp, remoteDir, localDir, options);
    } finally {
      sftp.end();
    }
  }

  close(): void {
    this.client.end();
  }
}
