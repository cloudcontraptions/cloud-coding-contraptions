import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  AccountSettings,
  CloudProvider,
  PrepareResult,
  Region,
  SessionVm,
  SessionVmSpec,
  SignInStatus,
  Subscription,
  VmSize,
} from "../provider";

// The end-to-end tests' fake cloud lives in the test process, so it outlives the app they kill
// and start again (AC-12, AC-17). The app reaches it through RemoteFakeProvider, a CloudProvider
// over HTTP on 127.0.0.1. Test mode only (src/main/test-fakes.ts).

/** The provider methods the fake cloud answers: CloudProvider, and nothing else. */
const METHODS = [
  "checkSignIn",
  "listSubscriptions",
  "listRegions",
  "listSizes",
  "prepareAccount",
  "allowSshFrom",
  "createSessionVm",
  "getSessionVm",
  "listSessionVms",
  "startSessionVm",
  "deleteSessionVm",
] as const satisfies readonly (keyof CloudProvider)[];

type Method = (typeof METHODS)[number];

/** Custom data carries the agent bundle: allow plenty. */
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export interface FakeCloudServer {
  /** `http://127.0.0.1:<port>/<token>`: the token keeps other local programs out. */
  url: string;
  close(): Promise<void>;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) request.destroy(new Error("The request is too large."));
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** Serves a provider's CloudProvider methods on 127.0.0.1, on a free port. */
export async function serveFakeCloud(provider: CloudProvider): Promise<FakeCloudServer> {
  const token = randomBytes(16).toString("hex");
  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method !== "POST" || request.url !== `/${token}/rpc`) {
      reply(404, { ok: false, error: "Not found" });
      return;
    }
    void (async () => {
      let call: { method?: unknown; args?: unknown };
      try {
        call = JSON.parse(await readBody(request)) as typeof call;
      } catch {
        reply(400, { ok: false, error: "Not JSON" });
        return;
      }
      const { method, args } = call;
      if (!METHODS.includes(method as Method) || !Array.isArray(args)) {
        reply(400, { ok: false, error: `Not a provider method: ${String(method)}` });
        return;
      }
      try {
        const fn = provider[method as Method] as (...a: unknown[]) => Promise<unknown>;
        reply(200, { ok: true, result: await fn.apply(provider, args) });
      } catch (err) {
        reply(200, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/${token}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A CloudProvider whose every call goes to a fake cloud served by serveFakeCloud. */
export class RemoteFakeProvider implements CloudProvider {
  readonly id = "fake" as const;

  constructor(
    private readonly url: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    if (!url.startsWith("http://127.0.0.1:")) {
      throw new Error("The fake cloud must be on this computer, at http://127.0.0.1.");
    }
  }

  private async call<T>(method: Method, ...args: unknown[]): Promise<T> {
    const response = await this.fetchFn(`${this.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, args }),
    });
    const body = (await response.json()) as { ok: boolean; result?: T; error?: string };
    if (!body.ok) throw new Error(body.error ?? `The fake cloud answered ${response.status}.`);
    return body.result as T;
  }

  checkSignIn() {
    return this.call<SignInStatus>("checkSignIn");
  }
  listSubscriptions() {
    return this.call<Subscription[]>("listSubscriptions");
  }
  listRegions(subscriptionId: string) {
    return this.call<Region[]>("listRegions", subscriptionId);
  }
  listSizes(subscriptionId: string, region: string) {
    return this.call<VmSize[]>("listSizes", subscriptionId, region);
  }
  prepareAccount(account: AccountSettings, ip: string) {
    return this.call<PrepareResult>("prepareAccount", account, ip);
  }
  allowSshFrom(account: AccountSettings, ip: string) {
    return this.call<void>("allowSshFrom", account, ip);
  }
  createSessionVm(spec: SessionVmSpec) {
    return this.call<SessionVm>("createSessionVm", spec);
  }
  getSessionVm(account: AccountSettings, sessionId: string) {
    // JSON has no undefined: a missing VM arrives without a result.
    return this.call<SessionVm | undefined>("getSessionVm", account, sessionId);
  }
  listSessionVms(account: AccountSettings) {
    return this.call<SessionVm[]>("listSessionVms", account);
  }
  startSessionVm(account: AccountSettings, sessionId: string) {
    return this.call<SessionVm>("startSessionVm", account, sessionId);
  }
  deleteSessionVm(account: AccountSettings, sessionId: string) {
    return this.call<void>("deleteSessionVm", account, sessionId);
  }
}
