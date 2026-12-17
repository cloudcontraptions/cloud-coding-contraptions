import { describe, expect, it } from "vitest";
import { roleAssignmentName } from "../../sessions/names";
import { deleteSessionVm } from "./cleanup";
import { ACCOUNT, fakeVmClients, httpError, RG, SUB } from "./fake-clients";
import { createSessionVm, type AzureVmSpec } from "./vm";

const ID = "k7p2x9qa";
const VM_ID = `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Compute/virtualMachines/ccc-${ID}`;
const SPEC: AzureVmSpec = {
  account: ACCOUNT,
  sessionId: ID,
  vmSize: "Standard_D8as_v5",
  sessionPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample x",
  customData: "#cloud-config\n{}\n",
  subnetId: "/subnet",
  roleDefinitionId: "/role",
};
const noWait = { wait: async () => undefined };

describe("deleteSessionVm", () => {
  // Spec 0001 AC-11: ending a session deletes everything created for it
  it("deletes the role assignment, VM, NIC, IP and disk, in that order, then checks the tag", async () => {
    const f = fakeVmClients();
    await createSessionVm(f.clients, SPEC, noWait);
    f.calls.length = 0;
    await deleteSessionVm(f.clients, ACCOUNT, ID);
    expect(f.calls.map((c) => c.op)).toEqual([
      "deleteRoleAssignment",
      "deleteVm",
      "deleteNic",
      "deletePublicIp",
      "deleteDisk",
      "listTagged",
    ]);
    expect(f.calls[0]!.args).toEqual([VM_ID, roleAssignmentName(ACCOUNT.installId, ID)]);
    expect(f.calls[1]!.args).toEqual([RG, `ccc-${ID}`]);
    expect(f.calls[4]!.args).toEqual([RG, `ccc-${ID}-osdisk`]);
    expect(f.calls[5]!.args).toEqual([RG, "ccc-session", ID]);
    expect([f.vms.size, f.nics.size, f.ips.size, f.disks.size, f.assignments.size]).toEqual([
      0, 0, 0, 0, 0,
    ]);
  });

  // Spec 0001 AC-15: a start that failed part way is cleaned up
  it("cleans up a partial create, ignoring what was never made", async () => {
    const f = fakeVmClients({ fail: { createNic: () => httpError(500, "InternalServerError") } });
    await expect(createSessionVm(f.clients, SPEC, noWait)).rejects.toThrow();
    expect(f.ips.size).toBe(1);
    await deleteSessionVm(f.clients, ACCOUNT, ID);
    expect(f.ips.size).toBe(0);
  });

  it("succeeds when everything is already gone", async () => {
    const f = fakeVmClients();
    await expect(deleteSessionVm(f.clients, ACCOUNT, ID)).resolves.toBeUndefined();
  });

  // Spec 0001 AC-11: anything still tagged with the session is deleted too
  it("deletes anything still tagged with the session", async () => {
    const f = fakeVmClients();
    const leftovers = [
      {
        id: `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Compute/disks/stray`,
        type: "Microsoft.Compute/disks",
      },
      {
        id: `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Network/publicIPAddresses/stray`,
        type: "Microsoft.Network/publicIPAddresses",
      },
    ];
    f.tagged.push(...leftovers.map((l) => ({ ...l, tags: { "ccc-session": ID } })), {
      id: "/other",
      type: "Microsoft.Compute/disks",
      tags: { "ccc-session": "someone-else" },
    });
    await deleteSessionVm(f.clients, ACCOUNT, ID);
    const byId = f.calls.filter((c) => c.op === "deleteById").map((c) => c.args);
    expect(byId).toEqual([
      [leftovers[0]!.id, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)],
      [leftovers[1]!.id, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)],
    ]);
    expect(f.tagged.map((t) => t.id)).toEqual(["/other"]);
  });

  it("stops at an error other than not found, so the delete is retried later", async () => {
    const f = fakeVmClients({
      fail: { deleteVm: () => httpError(500, "InternalServerError", "Azure had a problem") },
    });
    await expect(deleteSessionVm(f.clients, ACCOUNT, ID)).rejects.toThrow("Azure had a problem");
  });

  // Spec 0001 AC-11: a sign-in that can't see the subscription deletes nothing, so the session stays
  it("fails when Azure can't find the subscription, from any delete or the tag search", async () => {
    const steps = [
      "deleteRoleAssignment",
      "deleteVm",
      "deleteNic",
      "deletePublicIp",
      "deleteDisk",
      "listTagged",
    ];
    for (const step of steps) {
      const f = fakeVmClients({
        fail: { [step]: () => httpError(404, "SubscriptionNotFound") },
      });
      await expect(deleteSessionVm(f.clients, ACCOUNT, ID), step).rejects.toThrow(
        `can't see subscription ${SUB}`,
      );
    }
  });

  it("still ignores a resource or resource group that isn't there", async () => {
    const f = fakeVmClients({
      fail: {
        deleteVm: () => httpError(404, "ResourceNotFound"),
        listTagged: () => httpError(404, "ResourceGroupNotFound"),
      },
    });
    await expect(deleteSessionVm(f.clients, ACCOUNT, ID)).resolves.toBeUndefined();
  });

  it("refuses a malformed session ID", async () => {
    const f = fakeVmClients();
    await expect(deleteSessionVm(f.clients, ACCOUNT, "*")).rejects.toThrow(/session/);
    expect(f.calls).toEqual([]);
  });
});
