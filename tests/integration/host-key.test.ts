import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectSsh,
  HostKeyMismatchError,
  type SshConnection,
} from "../../src/core/ssh/connection";
import { generateKeyPair, type KeyPair } from "../../src/core/ssh/keys";
import { startTestSshServer, type TestSshServer } from "./helpers/ssh-server";

let hostKey: KeyPair;
let sessionKey: KeyPair;
let server: TestSshServer;
let dirs: string[] = [];
let connection: SshConnection | undefined;

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "ccc-ssh-"));
  dirs.push(d);
  return d;
}

beforeEach(() => {
  hostKey = generateKeyPair("host");
  sessionKey = generateKeyPair("session");
});

afterEach(async () => {
  connection?.close();
  connection = undefined;
  await server?.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

async function start(extra: Partial<Parameters<typeof startTestSshServer>[0]> = {}) {
  server = await startTestSshServer({
    hostPrivateKey: hostKey.privateKey,
    authorizedKey: sessionKey.publicKey,
    ...extra,
  });
}

function connect(overrides: { hostKey?: string; privateKey?: string } = {}) {
  return connectSsh({
    host: "127.0.0.1",
    port: server.port,
    username: "dev",
    privateKey: overrides.privateKey ?? sessionKey.privateKey,
    hostKey: overrides.hostKey ?? hostKey.publicKey,
    readyTimeoutMs: 5_000,
  });
}

describe("SSH connections", () => {
  // Spec 0001 AC-6: the app connects only to the host key it made for that session
  it("connects when the server presents the expected host key", async () => {
    await start({ exec: () => ({ stdout: "ok" }) });
    connection = await connect();
    expect((await connection.exec("true")).stdout).toBe("ok");
  });

  // Spec 0001 AC-6: the app refuses to connect if the VM's host key isn't the one it made
  it("refuses a server presenting a different host key", async () => {
    await start();
    const other = generateKeyPair("impostor");
    await expect(connect({ hostKey: other.publicKey })).rejects.toBeInstanceOf(
      HostKeyMismatchError,
    );
  });

  // Spec 0001 AC-6: only the session's key is offered, never a password
  it("authenticates with the session key only, never a password", async () => {
    await start({ exec: () => ({ stdout: "" }) });
    connection = await connect();
    expect(server.authMethods.length).toBeGreaterThan(0);
    expect(new Set(server.authMethods)).toEqual(new Set(["publickey"]));
  });

  it("fails when the server doesn't accept the key", async () => {
    await start();
    await expect(connect({ privateKey: generateKeyPair("other").privateKey })).rejects.toThrow();
  });

  // A VM whose sshd drops the connection before the handshake (while it restarts on first boot,
  // say): the connect fails at once, so the caller tries again, instead of waiting forever.
  it("fails at once when the server closes the connection before the handshake", async () => {
    // Like sshd that refuses a connection: its version line, then the connection closes. ssh2
    // reports no error for that.
    const sockets: Socket[] = [];
    const dropper = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => undefined);
      socket.end("SSH-2.0-OpenSSH_9.6\r\n");
    });
    await new Promise<void>((resolve) => dropper.listen(0, "127.0.0.1", resolve));
    try {
      const started = Date.now();
      await expect(
        connectSsh({
          host: "127.0.0.1",
          port: (dropper.address() as AddressInfo).port,
          username: "dev",
          privateKey: sessionKey.privateKey,
          hostKey: hostKey.publicKey,
          readyTimeoutMs: 5_000,
        }),
      ).rejects.toThrow(/closed the connection/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => dropper.close(resolve));
    }
  }, 8_000);

  it("runs commands, returning output and exit codes, and passes stdin", async () => {
    await start({
      exec: (command, stdin) =>
        command === "echo-json"
          ? { stdout: JSON.stringify({ got: stdin }) }
          : { stderr: "no such command", code: 3 },
    });
    connection = await connect();
    expect(await connection.execJson("echo-json", "secret-in-stdin")).toEqual({
      got: "secret-in-stdin",
    });
    const failed = await connection.exec("nope");
    expect(failed).toEqual({ code: 3, stdout: "", stderr: "no such command" });
    await expect(connection.execJson("nope")).rejects.toThrow(/no such command/);
  });

  // Spec 0001 AC-12: a terminal attaches over a pty, carries data both ways and resizes
  it("opens a pty terminal that carries data and resizes", async () => {
    await start();
    connection = await connect();
    const terminal = await connection.openTerminal("tmux attach -t claude", {
      cols: 100,
      rows: 30,
    });
    let received = "";
    terminal.onData((d) => (received += d));
    terminal.write("hello");
    terminal.resize(120, 40);
    await expect.poll(() => received, { timeout: 5_000 }).toContain("hello");
    expect(received).toContain("$ tmux attach -t claude");
    await expect
      .poll(() => server.ptySizes.at(-1), { timeout: 5_000 })
      .toEqual({ cols: 120, rows: 40 });
    expect(server.ptySizes[0]).toEqual({ cols: 100, rows: 30 });
    terminal.close();
  });

  it("downloads a folder over SFTP, refusing unsafe names and links", async () => {
    const remote = tempDir();
    const projects = join(remote, "home", "dev", ".claude", "projects", "-home-dev-work-o-r");
    mkdirSync(join(projects, "subagents"), { recursive: true });
    writeFileSync(join(projects, "a.jsonl"), '{"type":"user"}\n');
    writeFileSync(join(projects, "subagents", "b.jsonl"), '{"type":"assistant"}\n');
    await start({
      sftpRoot: remote,
      sftpExtraEntries: {
        "/home/dev/.claude/projects/-home-dev-work-o-r": [
          { filename: "../escape.jsonl", kind: "file" },
          { filename: "link.jsonl", kind: "link" },
          { filename: "..", kind: "dir" },
        ],
      },
    });
    connection = await connect();
    const local = tempDir();
    const result = await connection.download(
      "/home/dev/.claude/projects/-home-dev-work-o-r",
      local,
    );
    expect(readFileSync(join(local, "a.jsonl"), "utf8")).toBe('{"type":"user"}\n');
    expect(readFileSync(join(local, "subagents", "b.jsonl"), "utf8")).toBe(
      '{"type":"assistant"}\n',
    );
    expect(result.files.sort()).toEqual(["a.jsonl", "subagents/b.jsonl"]);
    expect(result.refused.sort()).toEqual(["../escape.jsonl", "link.jsonl"]);
    expect(existsSync(join(local, "..", "escape.jsonl"))).toBe(false);
  });
});
