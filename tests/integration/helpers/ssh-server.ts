import ssh2, { type Connection, type ServerChannel } from "ssh2";
import { serveSftp, type EntryKind } from "../../../src/core/providers/fake/sftp";

export interface ExecReply {
  stdout?: string;
  stderr?: string;
  code?: number;
}

export interface TestSshServerOptions {
  /** The server's host private key (OpenSSH). */
  hostPrivateKey: string;
  /** The only client public key accepted (OpenSSH). */
  authorizedKey: string;
  /** Answers an exec without a pty, given what the client wrote to stdin. */
  exec?: (command: string, stdin: string) => ExecReply | Promise<ExecReply>;
  /** A local folder served over SFTP, mapped to the remote path "/". */
  sftpRoot?: string;
  /** Extra directory entries the SFTP server lies about, by remote directory. */
  sftpExtraEntries?: Record<string, { filename: string; kind: EntryKind }[]>;
}

export interface TestSshServer {
  port: number;
  /** Every authentication method a client tried, in order. */
  authMethods: string[];
  /** Pty sizes: the first request, then every resize. */
  ptySizes: { cols: number; rows: number }[];
  close(): Promise<void>;
}

/** A real SSH server on localhost, standing in for a session VM in integration tests. */
export async function startTestSshServer(options: TestSshServerOptions): Promise<TestSshServer> {
  const authorized = ssh2.utils.parseKey(options.authorizedKey);
  if (authorized instanceof Error) throw authorized;
  const allowed = Array.isArray(authorized) ? authorized[0]! : authorized;
  const authMethods: string[] = [];
  const ptySizes: { cols: number; rows: number }[] = [];
  const clients = new Set<Connection>();

  const server = new ssh2.Server({ hostKeys: [options.hostPrivateKey] }, (client) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
    client.on("error", () => undefined);
    client.on("authentication", (ctx) => {
      authMethods.push(ctx.method);
      if (ctx.method !== "publickey") return ctx.reject(["publickey"]);
      const sameKey = ctx.key.algo === allowed.type && ctx.key.data.equals(allowed.getPublicSSH());
      if (!sameKey) return ctx.reject(["publickey"]);
      if (!ctx.signature) return ctx.accept();
      return allowed.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) ? ctx.accept() : ctx.reject();
    });
    client.on("ready", () => {
      client.on("session", (acceptSession) => {
        const session = acceptSession();
        let hasPty = false;
        let channel: ServerChannel | undefined;
        session.on("pty", (accept, _reject, info) => {
          hasPty = true;
          ptySizes.push({ cols: info.cols, rows: info.rows });
          accept?.();
        });
        session.on("window-change", (accept, _reject, info) => {
          ptySizes.push({ cols: info.cols, rows: info.rows });
          accept?.();
        });
        session.on("exec", (accept, _reject, info) => {
          channel = accept();
          const stream = channel;
          if (hasPty) {
            // An interactive echo, like a terminal program.
            stream.write(`$ ${info.command}\r\n`);
            stream.on("data", (d: Buffer) => stream.write(d));
            return;
          }
          let stdin = "";
          stream.on("data", (d: Buffer) => (stdin += d.toString("utf8")));
          stream.on("end", async () => {
            const reply = (await options.exec?.(info.command, stdin)) ?? { code: 127 };
            if (reply.stdout) stream.write(reply.stdout);
            if (reply.stderr) stream.stderr.write(reply.stderr);
            stream.exit(reply.code ?? 0);
            stream.end();
          });
        });
        session.on("sftp", (accept) => {
          serveSftp(accept(), options.sftpRoot ?? "", options.sftpExtraEntries);
        });
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    authMethods,
    ptySizes,
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of clients) c.end();
        server.close(() => resolve());
      }),
  };
}
