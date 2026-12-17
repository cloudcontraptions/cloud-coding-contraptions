import type { ResourceSku } from "@azure/arm-compute";
import type { Location, Subscription } from "@azure/arm-resources-subscriptions";
import { CredentialUnavailableError } from "@azure/identity";
import { describe, expect, it } from "vitest";
import { checkSignIn, listRegions, listSizes, listSubscriptions } from "./account";
import type { AccountClients } from "./clients";

const SUB = "00000000-0000-0000-0000-000000000001";
const OID = "11111111-2222-3333-4444-555555555555";

function jwt(claims: Record<string, unknown>): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}.signature`;
}

function fakeClients(overrides: Partial<AccountClients> = {}) {
  const calls: string[] = [];
  const clients: AccountClients = {
    async getToken(scope) {
      calls.push(`token ${scope}`);
      return jwt({ oid: OID, tid: "tenant-1", upn: "ada@example.com" });
    },
    async listSubscriptions() {
      calls.push("subscriptions");
      return [
        { subscriptionId: SUB, displayName: "Prod", state: "Enabled", tenantId: "tenant-1" },
        {
          subscriptionId: "00000000-0000-0000-0000-000000000002",
          displayName: "Old",
          state: "Disabled",
          tenantId: "tenant-1",
        },
        {
          subscriptionId: "00000000-0000-0000-0000-000000000003",
          displayName: "Dev",
          state: "Enabled",
          tenantId: "tenant-1",
        },
      ] as Subscription[];
    },
    async listLocations(subscriptionId) {
      calls.push(`locations ${subscriptionId}`);
      return [
        { name: "westus2", displayName: "West US 2", metadata: { regionType: "Physical" } },
        { name: "eastus", displayName: "East US", metadata: { regionType: "Physical" } },
        { name: "unitedstates", displayName: "United States", metadata: { regionType: "Logical" } },
      ] as Location[];
    },
    async listVmSkus(subscriptionId, region) {
      calls.push(`skus ${subscriptionId} ${region}`);
      return SKUS;
    },
    ...overrides,
  };
  return { clients, calls };
}

function sku(
  name: string,
  caps: Record<string, string>,
  extra: Partial<ResourceSku> = {},
): ResourceSku {
  return {
    resourceType: "virtualMachines",
    name,
    locations: ["eastus"],
    capabilities: Object.entries({
      HyperVGenerations: "V1,V2",
      CpuArchitectureType: "x64",
      PremiumIO: "True",
      ...caps,
    }).map(([n, value]) => ({ name: n, value })),
    restrictions: [],
    ...extra,
  } as ResourceSku;
}

const SKUS: ResourceSku[] = [
  sku("Standard_D16as_v5", { vCPUs: "16", MemoryGB: "64" }),
  sku("Standard_D8as_v5", { vCPUs: "8", MemoryGB: "32" }),
  sku("Standard_D4s_v3", { vCPUs: "4", MemoryGB: "16" }, {
    restrictions: [
      {
        type: "Location",
        values: ["eastus"],
        reasonCode: "NotAvailableForSubscription",
        restrictionInfo: { locations: ["eastus"] },
      },
    ],
  } as Partial<ResourceSku>),
  sku("Standard_D4as_v5", { vCPUs: "4", MemoryGB: "16" }, {
    restrictions: [
      {
        type: "Zone",
        values: ["eastus"],
        restrictionInfo: { locations: ["eastus"], zones: ["2"] },
      },
    ],
  } as Partial<ResourceSku>),
  sku("Standard_A2", { vCPUs: "2", MemoryGB: "3.5", HyperVGenerations: "V1" }),
  sku("Standard_D8ps_v5", { vCPUs: "8", MemoryGB: "32", CpuArchitectureType: "Arm64" }),
  sku("Standard_D8_v5_noPremium", { vCPUs: "8", MemoryGB: "32", PremiumIO: "False" }),
  sku("Standard_NoTrusted", { vCPUs: "8", MemoryGB: "32", TrustedLaunchDisabled: "True" }),
  sku("Standard_Elsewhere", { vCPUs: "8", MemoryGB: "32" }, { locations: ["westus2"] }),
  { resourceType: "disks", name: "Premium_LRS", locations: ["eastus"] } as ResourceSku,
];

describe("Azure sign-in", () => {
  // Spec 0001 AC-1: the app uses the Azure CLI sign-in and never asks for a password, key or secret
  it("reads the signed-in identity from the Azure CLI's token", async () => {
    const { clients, calls } = fakeClients();
    expect(await checkSignIn(clients)).toEqual({
      signedIn: true,
      account: { objectId: OID, tenantId: "tenant-1", displayName: "ada@example.com" },
    });
    expect(calls).toEqual(["token https://management.azure.com/.default"]);
  });

  // Spec 0001 AC-2: no Azure CLI gives the sign-in help, and nothing is created
  it("says how to install and sign in when the Azure CLI isn't installed", async () => {
    const { clients, calls } = fakeClients({
      getToken: async () => {
        throw new CredentialUnavailableError(
          "Azure CLI could not be found. Please visit https://aka.ms/azure-cli for installation instructions and then, once installed, authenticate to your Azure account using 'az login'.",
        );
      },
    });
    const status = await checkSignIn(clients);
    expect(status).toMatchObject({ signedIn: false, reason: "not-installed" });
    expect(status.signedIn === false && status.help).toMatch(/az login/);
    expect(status.signedIn === false && status.help).toMatch(/aka\.ms\/azure-cli/);
    expect(calls).toEqual([]);
  });

  // Spec 0001 AC-2: no sign-in gives "az login"
  it("says to run az login when the Azure CLI isn't signed in", async () => {
    const { clients } = fakeClients({
      getToken: async () => {
        throw new CredentialUnavailableError(
          "Please run 'az login' from a command prompt to authenticate before using this credential.",
        );
      },
    });
    const status = await checkSignIn(clients);
    expect(status).toMatchObject({ signedIn: false, reason: "not-signed-in" });
    expect(status.signedIn === false && status.help).toMatch(/az login/);
  });

  it("reports other failures with the sign-in help", async () => {
    const { clients } = fakeClients({
      getToken: async () => {
        throw new Error("getaddrinfo ENOTFOUND login.microsoftonline.com");
      },
    });
    const status = await checkSignIn(clients);
    expect(status).toMatchObject({ signedIn: false, reason: "unavailable" });
    expect(status.signedIn === false && status.help).toMatch(/ENOTFOUND/);
    expect(status.signedIn === false && status.help).toMatch(/az login/);
  });

  it("refuses a token without an object ID", async () => {
    const { clients } = fakeClients({ getToken: async () => jwt({ tid: "t" }) });
    expect(await checkSignIn(clients)).toMatchObject({ signedIn: false, reason: "unavailable" });
  });
});

describe("Azure subscriptions, regions and sizes", () => {
  // Spec 0001 AC-1: subscriptions come with their names
  it("lists the enabled subscriptions by name", async () => {
    const { clients } = fakeClients();
    expect(await listSubscriptions(clients)).toEqual([
      { id: "00000000-0000-0000-0000-000000000003", name: "Dev", tenantId: "tenant-1" },
      { id: SUB, name: "Prod", tenantId: "tenant-1" },
    ]);
  });

  it("lists physical regions by display name", async () => {
    const { clients, calls } = fakeClients();
    expect(await listRegions(clients, SUB)).toEqual([
      { name: "eastus", displayName: "East US" },
      { name: "westus2", displayName: "West US 2" },
    ]);
    expect(calls).toContain(`locations ${SUB}`);
  });

  // Spec 0001 AC-1: only sizes the subscription can use in the region, with 8 vCPUs and 32 GB suggested
  it("lists the sizes a session can use there, and suggests 8 vCPUs and 32 GB", async () => {
    const { clients, calls } = fakeClients();
    expect(await listSizes(clients, SUB, "eastus")).toEqual([
      { name: "Standard_D4as_v5", vcpus: 4, memoryGb: 16, suggested: false },
      { name: "Standard_D8as_v5", vcpus: 8, memoryGb: 32, suggested: true },
      { name: "Standard_D16as_v5", vcpus: 16, memoryGb: 64, suggested: false },
    ]);
    expect(calls).toContain(`skus ${SUB} eastus`);
  });

  it("suggests another 8 vCPU, 32 GB size when the default isn't offered", async () => {
    const { clients } = fakeClients({
      listVmSkus: async () => [
        sku("Standard_D4s_v5", { vCPUs: "4", MemoryGB: "16" }),
        sku("Standard_D8s_v5", { vCPUs: "8", MemoryGB: "32" }),
      ],
    });
    const sizes = await listSizes(clients, SUB, "eastus");
    expect(sizes.filter((s) => s.suggested).map((s) => s.name)).toEqual(["Standard_D8s_v5"]);
  });

  it("refuses a malformed region or subscription before calling Azure", async () => {
    const { clients, calls } = fakeClients();
    await expect(listSizes(clients, SUB, "east us' or '1")).rejects.toThrow(/region/);
    await expect(listRegions(clients, "not-a-guid")).rejects.toThrow(/subscription/);
    expect(calls).toEqual([]);
  });
});
