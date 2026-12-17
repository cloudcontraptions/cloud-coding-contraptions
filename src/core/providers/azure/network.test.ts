import type { NetworkSecurityGroup, SecurityRule, VirtualNetwork } from "@azure/arm-network";
import { describe, expect, it } from "vitest";
import type { NetworkClients } from "./clients";
import { allowSshFrom, NSG, prepareNetwork, SSH_RULE, SUBNET, SUBNET_RANGE, VNET } from "./network";

const ACCOUNT = {
  subscriptionId: "00000000-0000-0000-0000-000000000001",
  region: "eastus",
  installId: "ab12cd34",
  ownerId: "11111111-2222-3333-4444-555555555555",
};
const RG = "ccc-ab12cd34-eastus";
const TAGS = { "ccc-owner": ACCOUNT.ownerId, "ccc-install": "ab12cd34" };

function recorder(existingVnet?: VirtualNetwork) {
  const calls: { op: string; args: unknown[] }[] = [];
  const clients: NetworkClients = {
    async createResourceGroup(...args) {
      calls.push({ op: "resourceGroup", args });
    },
    async createOrUpdateNsg(rg, name, nsg) {
      calls.push({ op: "nsg", args: [rg, name, nsg] });
      return {
        ...nsg,
        id: `/subscriptions/x/resourceGroups/${rg}/providers/Microsoft.Network/networkSecurityGroups/${name}`,
      };
    },
    async getVnet(rg, name) {
      calls.push({ op: "getVnet", args: [rg, name] });
      return existingVnet;
    },
    async createOrUpdateVnet(rg, name, vnet) {
      calls.push({ op: "vnet", args: [rg, name, vnet] });
      return vnet;
    },
    async createOrUpdateSecurityRule(...args) {
      calls.push({ op: "rule", args });
    },
  };
  return { clients, calls };
}

function nsgOf(calls: { op: string; args: unknown[] }[]): NetworkSecurityGroup {
  return calls.find((c) => c.op === "nsg")!.args[2] as NetworkSecurityGroup;
}

describe("prepareNetwork", () => {
  it("creates the installation's resource group, security group and network, tagged", async () => {
    const { clients, calls } = recorder();
    const result = await prepareNetwork(clients, ACCOUNT, "203.0.113.7");
    expect(calls.map((c) => c.op)).toEqual(["resourceGroup", "nsg", "getVnet", "vnet"]);
    expect(calls[0]!.args).toEqual([RG, "eastus", TAGS]);
    expect(nsgOf(calls)).toMatchObject({ location: "eastus", tags: TAGS });
    const [rg, name, vnet] = calls[3]!.args as [string, string, VirtualNetwork];
    expect([rg, name]).toEqual([RG, VNET]);
    expect(vnet).toMatchObject({
      location: "eastus",
      tags: TAGS,
      addressSpace: { addressPrefixes: ["10.80.0.0/16"] },
      subnets: [
        {
          name: SUBNET,
          addressPrefix: SUBNET_RANGE,
          defaultOutboundAccess: false,
          networkSecurityGroup: { id: expect.stringContaining(`/networkSecurityGroups/${NSG}`) },
        },
      ],
    });
    expect(result).toEqual({
      resourceGroup: RG,
      subnetId: expect.stringContaining(`/virtualNetworks/${VNET}/subnets/${SUBNET}`),
    });
  });

  // Spec 0001 AC-6: SSH is open only to the Developer's IP, and it's the only inbound allow
  it("allows SSH from the Developer's IP/32 only", async () => {
    const { clients, calls } = recorder();
    await prepareNetwork(clients, ACCOUNT, "203.0.113.7");
    const rules = nsgOf(calls).securityRules!;
    const inboundAllows = rules.filter((r) => r.direction === "Inbound" && r.access === "Allow");
    expect(inboundAllows).toEqual([
      {
        name: SSH_RULE,
        priority: 100,
        direction: "Inbound",
        access: "Allow",
        protocol: "Tcp",
        sourceAddressPrefix: "203.0.113.7/32",
        sourcePortRange: "*",
        destinationAddressPrefix: SUBNET_RANGE,
        destinationPortRange: "22",
      },
    ]);
  });

  // Spec 0001 AC-8: sessions can't reach each other
  it("denies traffic from and to the sessions subnet, by its range", async () => {
    const { clients, calls } = recorder();
    await prepareNetwork(clients, ACCOUNT, "203.0.113.7");
    const rules = nsgOf(calls).securityRules!;
    expect(rules).toContainEqual(
      expect.objectContaining({
        name: "deny-from-sessions",
        priority: 200,
        direction: "Inbound",
        access: "Deny",
        protocol: "*",
        sourceAddressPrefix: SUBNET_RANGE,
        destinationAddressPrefix: "*",
      }),
    );
    expect(rules).toContainEqual(
      expect.objectContaining({
        name: "deny-to-sessions",
        priority: 200,
        direction: "Outbound",
        access: "Deny",
        protocol: "*",
        sourceAddressPrefix: "*",
        destinationAddressPrefix: SUBNET_RANGE,
      }),
    );
    expect(JSON.stringify(rules)).not.toContain("VirtualNetwork");
    expect(rules).toHaveLength(3);
  });

  it("leaves an existing network alone, since sessions may be using it", async () => {
    const existing: VirtualNetwork = {
      subnets: [
        {
          name: SUBNET,
          id: `/subscriptions/x/resourceGroups/${RG}/providers/Microsoft.Network/virtualNetworks/${VNET}/subnets/${SUBNET}`,
        },
      ],
    };
    const { clients, calls } = recorder(existing);
    const result = await prepareNetwork(clients, ACCOUNT, "203.0.113.7");
    expect(calls.map((c) => c.op)).toEqual(["resourceGroup", "nsg", "getVnet"]);
    expect(result.subnetId).toBe(existing.subnets![0]!.id);
  });

  it("refuses an address that isn't a public IPv4 address", async () => {
    const { clients, calls } = recorder();
    for (const ip of [
      "0.0.0.0",
      "10.0.0.1",
      "192.168.1.2",
      "203.0.113.7/24",
      "*",
      "not-an-ip",
      "::1",
    ]) {
      await expect(prepareNetwork(clients, ACCOUNT, ip), ip).rejects.toThrow(/IP/);
    }
    expect(calls).toEqual([]);
  });
});

describe("allowSshFrom", () => {
  // Spec 0001 AC-16: when the Developer's IP changes, the rule's source is replaced, not added to
  it("replaces the SSH rule's source with the new IP", async () => {
    const { clients, calls } = recorder();
    await allowSshFrom(clients, ACCOUNT, "198.51.100.23");
    expect(calls).toHaveLength(1);
    const [rg, nsg, name, rule] = calls[0]!.args as [string, string, string, SecurityRule];
    expect([rg, nsg, name]).toEqual([RG, NSG, SSH_RULE]);
    expect(rule).toMatchObject({
      sourceAddressPrefix: "198.51.100.23/32",
      destinationPortRange: "22",
      access: "Allow",
      priority: 100,
    });
    expect(rule.sourceAddressPrefixes).toBeUndefined();
  });
});
