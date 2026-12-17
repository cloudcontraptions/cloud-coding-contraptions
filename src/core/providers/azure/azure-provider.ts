import type { TokenCredential } from "@azure/identity";
import { resourceGroupName } from "../../sessions/names";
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
import { checkSignIn, listRegions, listSizes, listSubscriptions } from "./account";
import { deleteSessionVm } from "./cleanup";
import {
  azureCliCredential,
  createAccountClients,
  createNetworkClients,
  createRoleClients,
  createVmClients,
  type AccountClients,
  type NetworkClients,
  type RoleClients,
  type VmClients,
} from "./clients";
import { allowSshFrom, prepareNetwork, SUBNET, VNET } from "./network";
import { ensureSelfStopRole } from "./roles";
import { listSessionVms } from "./sessions";
import { createSessionVm, getSessionVm, startSessionVm } from "./vm";

/** Azure, through the Developer's Azure CLI sign-in. */
export class AzureProvider implements CloudProvider {
  readonly id = "azure" as const;
  private readonly account: AccountClients;
  private readonly perSubscription = new Map<
    string,
    { network: NetworkClients; roles: RoleClients; vms: VmClients }
  >();

  constructor(private readonly credential: TokenCredential = azureCliCredential()) {
    this.account = createAccountClients(credential);
  }

  private clients(subscriptionId: string) {
    let clients = this.perSubscription.get(subscriptionId);
    if (!clients) {
      clients = {
        network: createNetworkClients(this.credential, subscriptionId),
        roles: createRoleClients(this.credential, subscriptionId),
        vms: createVmClients(this.credential, subscriptionId),
      };
      this.perSubscription.set(subscriptionId, clients);
    }
    return clients;
  }

  checkSignIn(): Promise<SignInStatus> {
    return checkSignIn(this.account);
  }

  listSubscriptions(): Promise<Subscription[]> {
    return listSubscriptions(this.account);
  }

  listRegions(subscriptionId: string): Promise<Region[]> {
    return listRegions(this.account, subscriptionId);
  }

  listSizes(subscriptionId: string, region: string): Promise<VmSize[]> {
    return listSizes(this.account, subscriptionId, region);
  }

  async prepareAccount(account: AccountSettings, ip: string): Promise<PrepareResult> {
    const { network, roles } = this.clients(account.subscriptionId);
    await prepareNetwork(network, account, ip);
    const role = await ensureSelfStopRole(roles, account.subscriptionId);
    return role.ok ? { ok: true } : role;
  }

  allowSshFrom(account: AccountSettings, ip: string): Promise<void> {
    return allowSshFrom(this.clients(account.subscriptionId).network, account, ip);
  }

  async createSessionVm(spec: SessionVmSpec): Promise<SessionVm> {
    const { account } = spec;
    const { roles, vms } = this.clients(account.subscriptionId);
    // Without the self-stop role, a VM couldn't stop itself when idle: create nothing.
    const role = await ensureSelfStopRole(roles, account.subscriptionId);
    if (!role.ok) {
      throw new Error(
        `The session self-stop role is missing, and you can't create it. Ask an Owner of the subscription to run: ${role.adminCommand}`,
      );
    }
    const rg = resourceGroupName(account.installId, account.region);
    const subnetId = `/subscriptions/${account.subscriptionId}/resourceGroups/${rg}/providers/Microsoft.Network/virtualNetworks/${VNET}/subnets/${SUBNET}`;
    return createSessionVm(vms, { ...spec, subnetId, roleDefinitionId: role.roleDefinitionId });
  }

  getSessionVm(account: AccountSettings, sessionId: string): Promise<SessionVm | undefined> {
    return getSessionVm(this.clients(account.subscriptionId).vms, account, sessionId);
  }

  listSessionVms(account: AccountSettings): Promise<SessionVm[]> {
    return listSessionVms(this.clients(account.subscriptionId).vms, account);
  }

  startSessionVm(account: AccountSettings, sessionId: string): Promise<SessionVm> {
    return startSessionVm(this.clients(account.subscriptionId).vms, account, sessionId);
  }

  deleteSessionVm(account: AccountSettings, sessionId: string): Promise<void> {
    return deleteSessionVm(this.clients(account.subscriptionId).vms, account, sessionId);
  }
}
