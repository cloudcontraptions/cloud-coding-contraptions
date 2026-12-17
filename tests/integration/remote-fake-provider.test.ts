import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/core/providers/fake/fake-provider";
import {
  RemoteFakeProvider,
  serveFakeCloud,
  type FakeCloudServer,
} from "../../src/core/providers/fake/remote";
import type { AccountSettings, SessionVmSpec } from "../../src/core/providers/provider";
import { generateKeyPair } from "../../src/core/ssh/keys";
import { buildCustomData } from "../../src/core/vm/custom-data";
import { removeTree } from "../support/remove-tree";
import { checkProviderContract } from "./provider-contract";

const ACCOUNT: AccountSettings = {
  subscriptionId: "00000000-0000-0000-0000-00000000fa6e",
  region: "local",
  installId: "ab12cd34",
  ownerId: "11111111-2222-3333-4444-555555555555",
};

let root: string;
let fake: FakeProvider;
let server: FakeCloudServer;
let remote: RemoteFakeProvider;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ccc-remote-cloud-"));
  fake = new FakeProvider({
    root,
    githubBase: "file:///nowhere",
    account: { objectId: ACCOUNT.ownerId, tenantId: "t", displayName: "ada@example.com" },
    setupStepMs: 1,
    claudeTickMs: 20,
  });
  server = await serveFakeCloud(fake);
  remote = new RemoteFakeProvider(server.url);
});

afterEach(async () => {
  await server.close();
  await fake.shutdown();
  removeTree(root);
});

function spec(sessionId: string): SessionVmSpec {
  const hostKey = generateKeyPair("host");
  const sessionKey = generateKeyPair("session");
  return {
    account: ACCOUNT,
    sessionId,
    vmSize: "Standard_D8as_v5",
    sessionPublicKey: sessionKey.publicKey,
    customData: buildCustomData({ hostKey, sessionPublicKey: sessionKey.publicKey, agent: "//" }),
  };
}

describe("the fake cloud in another process", () => {
  // The end-to-end tests' fake cloud, which outlives the app (AC-12), behind the same interface
  it("runs the provider contract through the remote client", async () => {
    await checkProviderContract(
      {
        provider: remote,
        account: ACCOUNT,
        ip: "203.0.113.7",
        spec,
        stop: (id) => fake.stopVm(id),
      },
      "k7p2x9qa",
    );
  });

  it("passes on the fake's errors and sign-in state", async () => {
    fake.failures.createSessionVm = "QuotaExceeded: no cores left (injected)";
    await expect(remote.createSessionVm(spec("aaaa1111"))).rejects.toThrow(/QuotaExceeded/);
    fake.signIn = "not-signed-in";
    expect(await remote.checkSignIn()).toMatchObject({ signedIn: false, reason: "not-signed-in" });
    expect(await remote.getSessionVm(ACCOUNT, "zzzz9999")).toBeUndefined();
  });

  it("answers only the URL with its token, and only provider methods", async () => {
    const base = server.url.replace(/\/[^/]+$/, "");
    expect((await fetch(`${base}/wrong-token/rpc`, { method: "POST", body: "{}" })).status).toBe(
      404,
    );
    const unknown = await fetch(`${server.url}/rpc`, {
      method: "POST",
      body: JSON.stringify({ method: "shutdown", args: [] }),
    });
    expect(unknown.status).toBe(400);
  });

  it("refuses a fake cloud anywhere but this computer", () => {
    expect(() => new RemoteFakeProvider("http://example.com/x")).toThrow(/127\.0\.0\.1/);
    expect(() => new RemoteFakeProvider("https://127.0.0.1:1/x")).toThrow(/127\.0\.0\.1/);
  });
});
