import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configureClaude } from "./claude";
import { runCommand } from "./commands";
import { idleCheck } from "./idle";
import { parseSshConnections } from "./system";
import { testSystem, type TestSystem } from "./test-system";

let claudeUp = true;

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);
const RESOURCE_ID =
  "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/ccc-ab12cd34-eastus/providers/Microsoft.Compute/virtualMachines/ccc-k7p2x9qa";

let sys: TestSystem;
let now: number;
let load15: number;
let connections: number;
let bootedAt: number;
let requests: { url: string; method: string; headers: Record<string, string> }[];
let deallocateStatus: number;

beforeEach(async () => {
  now = T0;
  load15 = 0.1;
  connections = 0;
  bootedAt = T0 - 10 * MIN;
  requests = [];
  deallocateStatus = 202;
  // Claude Code is running in tmux.
  claudeUp = true;
  sys = testSystem({ tmux: () => ({ code: claudeUp ? 0 : 1, stdout: "", stderr: "" }) });
  sys.now = () => now;
  sys.loadAverage = () => [0, 0, load15];
  sys.sshConnections = () => connections;
  sys.uptimeSeconds = () => (now - bootedAt) / 1000;
  sys.fetch = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    requests.push({ url, method: init?.method ?? "GET", headers });
    if (url.startsWith("http://169.254.169.254/metadata/instance")) {
      return Response.json({ compute: { resourceId: RESOURCE_ID } });
    }
    if (url.startsWith("http://169.254.169.254/metadata/identity/oauth2/token")) {
      return Response.json({ access_token: "imds-token-EXAMPLE" });
    }
    return new Response(deallocateStatus === 202 ? null : "Forbidden", {
      status: deallocateStatus,
    });
  };
  sys.stdin = JSON.stringify({
    repo: "o/r",
    sessionName: "r-k7p2",
    gitName: "Ada",
    gitEmail: "a@e",
    idleMinutes: 120,
  });
  await configureClaude(sys);
});
afterEach(() => sys.cleanup());

async function hook(event: "prompt" | "stop") {
  const result = await runCommand(sys, ["hook", event]);
  // A hook's output would be added to Claude Code's prompt, so it prints nothing.
  expect(result).toEqual({ output: "", code: 0 });
}

async function checkAt(minutes: number) {
  now = T0 + minutes * MIN;
  return idleCheck(sys);
}

describe("idle check", () => {
  // Spec 0001 AC-14: after the idle limit with no connection and Claude Code waiting, the VM stops itself
  it("deallocates the VM through IMDS once every condition has held for the limit", async () => {
    await hook("stop");
    expect(await checkAt(0)).toMatchObject({ idle: false });
    expect(await checkAt(119)).toMatchObject({ idle: false });
    expect(requests).toEqual([]);
    expect(await checkAt(121)).toMatchObject({ idle: true, stopping: true });
    expect(requests.map((r) => `${r.method} ${r.url.split("?")[0]}`)).toEqual([
      "GET http://169.254.169.254/metadata/instance",
      "GET http://169.254.169.254/metadata/identity/oauth2/token",
      `POST https://management.azure.com${RESOURCE_ID}/deallocate`,
    ]);
    expect(requests[0]!.headers.metadata).toBe("true");
    expect(requests[1]!.url).toContain("resource=https%3A%2F%2Fmanagement.azure.com%2F");
    expect(requests[2]!.headers.authorization).toBe("Bearer imds-token-EXAMPLE");
  });

  // Spec 0001 AC-14: an SSH connection resets the idle time
  it("waits for the limit after the last SSH connection", async () => {
    await hook("stop");
    await checkAt(0);
    connections = 1;
    await checkAt(100);
    connections = 0;
    expect(await checkAt(121)).toMatchObject({ idle: false });
    expect(await checkAt(219)).toMatchObject({ idle: false });
    expect(await checkAt(221)).toMatchObject({ idle: true });
  });

  // Spec 0001 AC-14: Claude Code working on a prompt keeps the VM running
  it("waits while Claude Code works, then for the limit after it stops", async () => {
    await checkAt(0);
    now = T0 + 60 * MIN;
    await hook("prompt");
    expect(await checkAt(300)).toMatchObject({ idle: false });
    await hook("stop");
    expect(await checkAt(419)).toMatchObject({ idle: false });
    expect(await checkAt(421)).toMatchObject({ idle: true });
  });

  // Spec 0001 AC-14: a busy machine (a build or tests) isn't idle
  it("isn't idle while the 15-minute load is 0.5 or more", async () => {
    await hook("stop");
    await checkAt(0);
    load15 = 0.5;
    expect(await checkAt(200)).toMatchObject({ idle: false });
    load15 = 0.49;
    expect(await checkAt(202)).toMatchObject({ idle: true });
  });

  it("gives a VM that was just started the full limit", async () => {
    await hook("stop");
    await checkAt(0);
    bootedAt = T0 + 500 * MIN;
    expect(await checkAt(501)).toMatchObject({ idle: false });
    expect(await checkAt(619)).toMatchObject({ idle: false });
    expect(await checkAt(621)).toMatchObject({ idle: true });
  });

  it("asks to stop only once", async () => {
    await hook("stop");
    await checkAt(0);
    await checkAt(121);
    expect(await checkAt(123)).toMatchObject({ idle: true, stopping: true });
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("reports a failed deallocation", async () => {
    deallocateStatus = 403;
    await hook("stop");
    await checkAt(0);
    now = T0 + 121 * MIN;
    await expect(idleCheck(sys)).rejects.toThrow(/403/);
  });

  it("counts Claude Code as waiting from the last check that saw it running", async () => {
    await checkAt(0);
    now = T0 + 10 * MIN;
    await hook("prompt");
    await checkAt(50);
    claudeUp = false;
    expect(await checkAt(169)).toMatchObject({ idle: false, minutesClaudeWaiting: 119 });
    expect(await checkAt(171)).toMatchObject({ idle: true });
  });
});

describe("idle check on a VM that was never configured", () => {
  it("stops after the default 2 hours", async () => {
    const fresh = testSystem({ tmux: () => ({ code: 1, stdout: "", stderr: "" }) });
    try {
      Object.assign(fresh, {
        now: () => now,
        loadAverage: () => [0, 0, 0.1],
        sshConnections: () => 0,
        uptimeSeconds: () => (now - bootedAt) / 1000,
        fetch: sys.fetch,
      });
      now = T0;
      expect(await idleCheck(fresh)).toMatchObject({ idle: false, limitMinutes: 120 });
      now = T0 + 121 * MIN;
      expect(await idleCheck(fresh)).toMatchObject({ idle: true, stopping: true });
    } finally {
      fresh.cleanup();
    }
  });
});

describe("SSH connections", () => {
  it("counts established connections to port 22 only", () => {
    const table = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid",
      "   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0",
      "   1: 0400500A:0016 2A01A8C0:D431 01 00000000:00000000 02:000A7B2E 00000000     0",
      "   2: 0400500A:0016 2A01A8C0:D432 06 00000000:00000000 03:00000F7C 00000000     0",
      "   3: 0400500A:C350 10FE3FA8:01BB 01 00000000:00000000 00:00000000 00000000  1000",
    ].join("\n");
    expect(parseSshConnections(table)).toBe(1);
    expect(parseSshConnections("")).toBe(0);
  });
});
