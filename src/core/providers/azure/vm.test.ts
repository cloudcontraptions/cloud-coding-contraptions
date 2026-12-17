import type { RoleAssignmentCreateParameters } from "@azure/arm-authorization";
import type { VirtualMachine } from "@azure/arm-compute";
import type { NetworkInterface, PublicIPAddress } from "@azure/arm-network";
import { describe, expect, it } from "vitest";
import { roleAssignmentName } from "../../sessions/names";
import { ACCOUNT, fakeVmClients, httpError, RG, SUB } from "./fake-clients";
import { createSessionVm, getSessionVm, startSessionVm, type AzureVmSpec } from "./vm";

const ID = "k7p2x9qa";
const SUBNET_ID = `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Network/virtualNetworks/ccc-vnet/subnets/sessions`;
const ROLE_ID = `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/role-guid`;
const TAGS = { "ccc-session": ID, "ccc-owner": ACCOUNT.ownerId, "ccc-install": ACCOUNT.installId };
const VM_ID = `/subscriptions/${SUB}/resourceGroups/${RG}/providers/Microsoft.Compute/virtualMachines/ccc-${ID}`;

const SPEC: AzureVmSpec = {
  account: ACCOUNT,
  sessionId: ID,
  vmSize: "Standard_D8as_v5",
  sessionPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample ccc-k7p2x9qa",
  customData: "#cloud-config\n{}\n",
  subnetId: SUBNET_ID,
  roleDefinitionId: ROLE_ID,
};

const noWait = { wait: async () => undefined };

function arg<T>(calls: { op: string; args: unknown[] }[], op: string, index: number): T {
  return calls.find((c) => c.op === op)!.args[index] as T;
}

describe("createSessionVm", () => {
  it("creates the IP, NIC, VM and role assignment, in that order", async () => {
    const { clients, calls } = fakeVmClients();
    const vm = await createSessionVm(clients, SPEC, noWait);
    expect(calls.map((c) => `${c.op} ${String(c.args[1])}`)).toEqual([
      `createPublicIp ccc-${ID}-ip`,
      `createNic ccc-${ID}-nic`,
      `createVm ccc-${ID}`,
      `createRoleAssignment ${roleAssignmentName(ACCOUNT.installId, ID)}`,
    ]);
    expect(vm).toEqual({
      sessionId: ID,
      name: `ccc-${ID}`,
      resourceGroup: RG,
      publicIp: "20.1.2.3",
      powerState: "running",
    });
  });

  it("makes a static Standard IPv4 address and a NIC on the sessions subnet, tagged", async () => {
    const { clients, calls } = fakeVmClients();
    await createSessionVm(clients, SPEC, noWait);
    expect(arg<PublicIPAddress>(calls, "createPublicIp", 2)).toEqual({
      location: "eastus",
      tags: TAGS,
      sku: { name: "Standard", tier: "Regional" },
      publicIPAllocationMethod: "Static",
      publicIPAddressVersion: "IPv4",
    });
    const nic = arg<NetworkInterface>(calls, "createNic", 2);
    expect(nic).toMatchObject({ location: "eastus", tags: TAGS });
    expect(nic.ipConfigurations).toEqual([
      {
        name: "ipconfig",
        primary: true,
        privateIPAllocationMethod: "Dynamic",
        subnet: { id: SUBNET_ID },
        publicIPAddress: { id: expect.stringContaining(`/publicIPAddresses/ccc-${ID}-ip`) },
      },
    ]);
  });

  // Spec 0001 AC-6: the VM takes only the session's key, with no password
  it("makes a Trusted Launch Ubuntu 24.04 VM for dev, key only, with the custom data", async () => {
    const { clients, calls } = fakeVmClients();
    await createSessionVm(clients, SPEC, noWait);
    const vm = arg<VirtualMachine>(calls, "createVm", 2);
    expect(vm).toMatchObject({
      location: "eastus",
      tags: TAGS,
      identity: { type: "SystemAssigned" },
      hardwareProfile: { vmSize: "Standard_D8as_v5" },
      securityProfile: {
        securityType: "TrustedLaunch",
        uefiSettings: { secureBootEnabled: true, vTpmEnabled: true },
      },
      storageProfile: {
        imageReference: {
          publisher: "Canonical",
          offer: "ubuntu-24_04-lts",
          sku: "server",
          version: "latest",
        },
        osDisk: {
          name: `ccc-${ID}-osdisk`,
          createOption: "FromImage",
          diskSizeGB: 128,
          managedDisk: { storageAccountType: "Premium_LRS" },
          deleteOption: "Delete",
        },
      },
      osProfile: {
        computerName: `ccc-${ID}`,
        adminUsername: "dev",
        linuxConfiguration: {
          disablePasswordAuthentication: true,
          ssh: {
            publicKeys: [
              { path: "/home/dev/.ssh/authorized_keys", keyData: SPEC.sessionPublicKey },
            ],
          },
        },
      },
      networkProfile: {
        networkInterfaces: [
          {
            id: expect.stringContaining(`/networkInterfaces/ccc-${ID}-nic`),
            primary: true,
            deleteOption: "Delete",
          },
        ],
      },
    });
    expect(vm.osProfile?.adminPassword).toBeUndefined();
    expect(Buffer.from(vm.osProfile!.customData!, "base64").toString("utf8")).toBe(SPEC.customData);
  });

  // Spec 0001 AC-14: the VM's identity gets the self-stop role on that VM only
  it("gives the VM's identity the self-stop role, scoped to the VM", async () => {
    const { clients, calls } = fakeVmClients();
    await createSessionVm(clients, SPEC, noWait);
    const call = calls.find((c) => c.op === "createRoleAssignment")!;
    expect(call.args[0]).toBe(VM_ID);
    expect(call.args[2] as RoleAssignmentCreateParameters).toEqual({
      roleDefinitionId: ROLE_ID,
      principalId: "99999999-8888-7777-6666-555555555555",
      principalType: "ServicePrincipal",
    });
  });

  it("retries the role assignment while Entra ID catches up, for up to 2 minutes", async () => {
    const { clients, calls } = fakeVmClients();
    let attempts = 0;
    const assign = clients.createRoleAssignment;
    clients.createRoleAssignment = async (...args) => {
      if (++attempts < 4) throw httpError(400, "PrincipalNotFound");
      return assign(...args);
    };
    const waited: number[] = [];
    await createSessionVm(clients, SPEC, { wait: async (ms) => void waited.push(ms) });
    expect(attempts).toBe(4);
    expect(waited).toEqual([10_000, 10_000, 10_000]);
    expect(calls.filter((c) => c.op === "createRoleAssignment")).toHaveLength(1);
  });

  it("gives up on the role assignment after 2 minutes", async () => {
    const { clients } = fakeVmClients();
    clients.createRoleAssignment = async () => {
      throw httpError(400, "PrincipalNotFound");
    };
    let waitedMs = 0;
    await expect(
      createSessionVm(clients, SPEC, { wait: async (ms) => void (waitedMs += ms) }),
    ).rejects.toThrow(/PrincipalNotFound/);
    expect(waitedMs).toBe(120_000);
  });

  it("treats an existing role assignment as done", async () => {
    const { clients } = fakeVmClients({
      fail: { createRoleAssignment: () => httpError(409, "RoleAssignmentExists") },
    });
    await expect(createSessionVm(clients, SPEC, noWait)).resolves.toMatchObject({
      name: `ccc-${ID}`,
    });
  });

  it("refuses a malformed session ID or size before calling Azure", async () => {
    const { clients, calls } = fakeVmClients();
    await expect(createSessionVm(clients, { ...SPEC, sessionId: "../x" }, noWait)).rejects.toThrow(
      /session/,
    );
    await expect(createSessionVm(clients, { ...SPEC, vmSize: "D8; rm" }, noWait)).rejects.toThrow(
      /size/,
    );
    expect(calls).toEqual([]);
  });
});

describe("getSessionVm and startSessionVm", () => {
  it("maps the power state and reads the IP", async () => {
    const { clients, vms } = fakeVmClients();
    await createSessionVm(clients, SPEC, noWait);
    for (const [code, state] of [
      ["PowerState/running", "running"],
      ["PowerState/deallocated", "stopped"],
      // Updated: a VM shut down but not deallocated is still allocated and billed (T41).
      ["PowerState/stopped", "off"],
      ["PowerState/stopping", "off"],
      ["PowerState/deallocating", "stopping"],
      ["PowerState/starting", "starting"],
      ["ProvisioningState/succeeded", "unknown"],
    ] as const) {
      // instanceView is read-only in the SDK types; Azure fills it in.
      Object.assign(vms.get(`ccc-${ID}`)!, {
        instanceView: {
          statuses: [{ code: "ProvisioningState/succeeded" }, { code }],
        } as VirtualMachine["instanceView"],
      });
      expect(await getSessionVm(clients, ACCOUNT, ID)).toMatchObject({
        powerState: state,
        publicIp: "20.1.2.3",
      });
    }
  });

  it("gives undefined for a VM that's gone", async () => {
    const { clients } = fakeVmClients();
    expect(await getSessionVm(clients, ACCOUNT, ID)).toBeUndefined();
  });

  // Spec 0001 AC-12: a VM the sign-in can't see isn't a VM that's gone
  it("fails when Azure can't find the subscription", async () => {
    const { clients } = fakeVmClients({
      fail: { getVm: () => httpError(404, "SubscriptionNotFound") },
    });
    await expect(getSessionVm(clients, ACCOUNT, ID)).rejects.toThrow(
      `can't see subscription ${ACCOUNT.subscriptionId}`,
    );
  });

  // Spec 0001 AC-14: Resume starts the stopped VM
  it("starts a stopped VM", async () => {
    const { clients, calls } = fakeVmClients();
    await createSessionVm(clients, SPEC, noWait);
    await startSessionVm(clients, ACCOUNT, ID);
    expect(calls.find((c) => c.op === "startVm")!.args).toEqual([RG, `ccc-${ID}`]);
  });
});
