import type { VirtualMachine } from "@azure/arm-compute";
import { describe, expect, it } from "vitest";
import { ACCOUNT, fakeVmClients, httpError, RG, SUB } from "./fake-clients";
import { listSessionVms } from "./sessions";

function vm(
  name: string,
  tags: Record<string, string>,
  power = "PowerState/running",
): VirtualMachine {
  return { name, tags, instanceView: { statuses: [{ code: power }] } } as VirtualMachine;
}

const MINE = { "ccc-owner": ACCOUNT.ownerId, "ccc-install": ACCOUNT.installId };

describe("listSessionVms", () => {
  // Spec 0001 AC-13: a computer sees only its own sessions
  it("reads only this installation's resource group, and needs the session, owner and install tags", async () => {
    const { clients, calls, vms } = fakeVmClients();
    vms.set("ccc-aaaa1111", vm("ccc-aaaa1111", { ...MINE, "ccc-session": "aaaa1111" }));
    vms.set(
      "ccc-bbbb2222",
      vm("ccc-bbbb2222", { ...MINE, "ccc-session": "bbbb2222" }, "PowerState/deallocated"),
    );
    vms.set(
      "ccc-other-owner",
      vm("ccc-other-owner", { ...MINE, "ccc-owner": "someone-else", "ccc-session": "cccc3333" }),
    );
    vms.set(
      "ccc-other-install",
      vm("ccc-other-install", { ...MINE, "ccc-install": "zz99yy88", "ccc-session": "dddd4444" }),
    );
    vms.set("not-a-session", vm("not-a-session", MINE));
    vms.set("ccc-mismatch", vm("ccc-mismatch", { ...MINE, "ccc-session": "eeee5555" }));
    const listed = await listSessionVms(clients, ACCOUNT);
    expect(calls.filter((c) => c.op === "listVms").map((c) => c.args)).toEqual([[RG]]);
    expect(listed).toEqual([
      {
        sessionId: "aaaa1111",
        name: "ccc-aaaa1111",
        resourceGroup: RG,
        publicIp: null,
        powerState: "running",
      },
      {
        sessionId: "bbbb2222",
        name: "ccc-bbbb2222",
        resourceGroup: RG,
        publicIp: null,
        powerState: "stopped",
      },
    ]);
  });

  it("gives an empty list when the resource group doesn't exist yet", async () => {
    const { clients } = fakeVmClients({
      fail: { listVms: () => httpError(404, "ResourceGroupNotFound") },
    });
    expect(await listSessionVms(clients, ACCOUNT)).toEqual([]);
  });

  // Spec 0001 AC-12: an empty list would make the app forget sessions whose VMs still run
  it("fails, rather than giving an empty list, when Azure can't find the subscription", async () => {
    const { clients } = fakeVmClients({
      fail: { listVms: () => httpError(404, "SubscriptionNotFound") },
    });
    await expect(listSessionVms(clients, ACCOUNT)).rejects.toThrow(
      new RegExp(`can't see subscription ${SUB}.*az login`),
    );
  });
});
