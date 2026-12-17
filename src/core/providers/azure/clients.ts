import {
  AuthorizationManagementClient,
  type RoleAssignmentCreateParameters,
  type RoleDefinition,
} from "@azure/arm-authorization";
import { ComputeManagementClient, type ResourceSku, type VirtualMachine } from "@azure/arm-compute";
import {
  NetworkManagementClient,
  type NetworkInterface,
  type NetworkSecurityGroup,
  type PublicIPAddress,
  type SecurityRule,
  type VirtualNetwork,
} from "@azure/arm-network";
import { ResourceManagementClient } from "@azure/arm-resources";
import {
  SubscriptionClient,
  type Location,
  type Subscription,
} from "@azure/arm-resources-subscriptions";
import { AzureCliCredential, type TokenCredential } from "@azure/identity";

/**
 * The Azure calls the provider makes, behind small interfaces so unit tests can record them. The
 * real ones wrap the Azure SDK with the Developer's Azure CLI sign-in.
 */
export interface AccountClients {
  /** An access token for the scope, from the Azure CLI. */
  getToken(scope: string): Promise<string>;
  listSubscriptions(): Promise<Subscription[]>;
  listLocations(subscriptionId: string): Promise<Location[]>;
  /** Microsoft.Compute SKUs offered to the subscription in one region. */
  listVmSkus(subscriptionId: string, region: string): Promise<ResourceSku[]>;
}

/** Creating the per-region network: resource group, security group, virtual network. */
export interface NetworkClients {
  createResourceGroup(name: string, location: string, tags: Record<string, string>): Promise<void>;
  createOrUpdateNsg(
    rg: string,
    name: string,
    nsg: NetworkSecurityGroup,
  ): Promise<NetworkSecurityGroup>;
  getVnet(rg: string, name: string): Promise<VirtualNetwork | undefined>;
  createOrUpdateVnet(rg: string, name: string, vnet: VirtualNetwork): Promise<VirtualNetwork>;
  createOrUpdateSecurityRule(
    rg: string,
    nsg: string,
    name: string,
    rule: SecurityRule,
  ): Promise<void>;
}

/** Custom role definitions, at subscription scope. */
export interface RoleClients {
  listRoleDefinitions(scope: string, filter: string): Promise<RoleDefinition[]>;
  createRoleDefinition(
    scope: string,
    id: string,
    definition: RoleDefinition,
  ): Promise<RoleDefinition>;
}

/** Session VMs: create, read, start and delete, by name, in one resource group. */
export interface VmClients {
  createPublicIp(rg: string, name: string, ip: PublicIPAddress): Promise<PublicIPAddress>;
  createNic(rg: string, name: string, nic: NetworkInterface): Promise<NetworkInterface>;
  createVm(rg: string, name: string, vm: VirtualMachine): Promise<VirtualMachine>;
  createRoleAssignment(
    scope: string,
    name: string,
    params: RoleAssignmentCreateParameters,
  ): Promise<void>;
  /** With its instance view (power state); undefined when it doesn't exist. */
  getVm(rg: string, name: string): Promise<VirtualMachine | undefined>;
  getPublicIp(rg: string, name: string): Promise<PublicIPAddress | undefined>;
  listVms(rg: string): Promise<VirtualMachine[]>;
  startVm(rg: string, name: string): Promise<void>;
  deleteRoleAssignment(scope: string, name: string): Promise<void>;
  deleteVm(rg: string, name: string): Promise<void>;
  deleteNic(rg: string, name: string): Promise<void>;
  deletePublicIp(rg: string, name: string): Promise<void>;
  deleteDisk(rg: string, name: string): Promise<void>;
  /** Resources in the group carrying a tag with a value. */
  listTagged(
    rg: string,
    tagName: string,
    tagValue: string,
  ): Promise<{ id: string; type: string }[]>;
  deleteById(id: string, apiVersion: string): Promise<void>;
}

function statusOf(err: unknown): number | undefined {
  if (err && typeof err === "object" && "statusCode" in err && typeof err.statusCode === "number") {
    return err.statusCode;
  }
  return undefined;
}

export function errorCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string")
    return err.code;
  return undefined;
}

/**
 * Azure's 404 for a subscription the signed-in account can't see. Its VMs may still be running, so
 * it never means "gone".
 */
export const isSubscriptionNotFound = (err: unknown): boolean =>
  statusOf(err) === 404 && errorCode(err) === "SubscriptionNotFound";

/** A resource, resource group or role assignment that isn't there. */
export const isNotFound = (err: unknown): boolean =>
  statusOf(err) === 404 && !isSubscriptionNotFound(err);
export const isForbidden = (err: unknown): boolean => statusOf(err) === 403;

/**
 * Runs `op` in a subscription, turning Azure's "subscription not found" into an error that says
 * what to do. A session is never forgotten on that answer: its VM may still be running.
 */
export async function inSubscription<T>(subscriptionId: string, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (err) {
    if (!isSubscriptionNotFound(err)) throw err;
    throw new Error(
      `Your Azure sign-in can't see subscription ${subscriptionId}. Run \`az login\` as an account that can use it.`,
      { cause: err },
    );
  }
}

async function orUndefined<T>(get: Promise<T>): Promise<T | undefined> {
  try {
    return await get;
  } catch (err) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** The Developer's `az login`. The app never asks for an Azure password, key or secret. */
export function azureCliCredential(): TokenCredential {
  // A cold `az` on Windows can take well over the default 10 seconds.
  return new AzureCliCredential({ processTimeoutInMs: 30_000 });
}

export function createAccountClients(credential: TokenCredential): AccountClients {
  const subscriptions = new SubscriptionClient(credential);
  return {
    async getToken(scope) {
      const token = await credential.getToken(scope);
      if (!token) throw new Error("The Azure CLI gave no token");
      return token.token;
    },
    listSubscriptions: () => collect(subscriptions.subscriptions.list()),
    listLocations: (subscriptionId) =>
      collect(subscriptions.subscriptions.listLocations(subscriptionId)),
    listVmSkus: (subscriptionId, region) =>
      collect(
        new ComputeManagementClient(credential, subscriptionId).resourceSkus.list({
          filter: `location eq '${region}'`,
        }),
      ),
  };
}

export function createNetworkClients(
  credential: TokenCredential,
  subscriptionId: string,
): NetworkClients {
  const resources = new ResourceManagementClient(credential, subscriptionId);
  const network = new NetworkManagementClient(credential, subscriptionId);
  return {
    async createResourceGroup(name, location, tags) {
      await resources.resourceGroups.createOrUpdate(name, { location, tags });
    },
    createOrUpdateNsg: (rg, name, nsg) =>
      network.networkSecurityGroups.createOrUpdate(rg, name, nsg),
    async getVnet(rg, name) {
      try {
        return await network.virtualNetworks.get(rg, name);
      } catch (err) {
        if (isNotFound(err)) return undefined;
        throw err;
      }
    },
    createOrUpdateVnet: (rg, name, vnet) => network.virtualNetworks.createOrUpdate(rg, name, vnet),
    async createOrUpdateSecurityRule(rg, nsg, name, rule) {
      await network.securityRules.createOrUpdate(rg, nsg, name, rule);
    },
  };
}

export function createRoleClients(
  credential: TokenCredential,
  subscriptionId: string,
): RoleClients {
  const authorization = new AuthorizationManagementClient(credential, subscriptionId);
  return {
    listRoleDefinitions: (scope, filter) =>
      collect(authorization.roleDefinitions.list(scope, { filter })),
    createRoleDefinition: (scope, id, definition) =>
      authorization.roleDefinitions.createOrUpdate(scope, id, definition),
  };
}

export function createVmClients(credential: TokenCredential, subscriptionId: string): VmClients {
  const compute = new ComputeManagementClient(credential, subscriptionId);
  const network = new NetworkManagementClient(credential, subscriptionId);
  const resources = new ResourceManagementClient(credential, subscriptionId);
  const authorization = new AuthorizationManagementClient(credential, subscriptionId);
  return {
    createPublicIp: (rg, name, ip) => network.publicIPAddresses.createOrUpdate(rg, name, ip),
    createNic: (rg, name, nic) => network.networkInterfaces.createOrUpdate(rg, name, nic),
    createVm: (rg, name, vm) => compute.virtualMachines.createOrUpdate(rg, name, vm),
    async createRoleAssignment(scope, name, params) {
      await authorization.roleAssignments.create(scope, name, params);
    },
    getVm: (rg, name) =>
      orUndefined(compute.virtualMachines.get(rg, name, { expand: "instanceView" })),
    getPublicIp: (rg, name) => orUndefined(network.publicIPAddresses.get(rg, name)),
    listVms: (rg) => collect(compute.virtualMachines.list(rg)),
    async startVm(rg, name) {
      await compute.virtualMachines.start(rg, name);
    },
    async deleteRoleAssignment(scope, name) {
      await authorization.roleAssignments.delete(scope, name);
    },
    async deleteVm(rg, name) {
      await compute.virtualMachines.delete(rg, name);
    },
    async deleteNic(rg, name) {
      await network.networkInterfaces.delete(rg, name);
    },
    async deletePublicIp(rg, name) {
      await network.publicIPAddresses.delete(rg, name);
    },
    async deleteDisk(rg, name) {
      await compute.disks.delete(rg, name);
    },
    async listTagged(rg, tagName, tagValue) {
      const found = await collect(
        resources.resources.listByResourceGroup(rg, {
          filter: `tagName eq '${tagName}' and tagValue eq '${tagValue}'`,
        }),
      );
      return found.filter((r) => r.id && r.type).map((r) => ({ id: r.id!, type: r.type! }));
    },
    async deleteById(id, apiVersion) {
      await resources.resources.deleteById(id, apiVersion);
    },
  };
}
