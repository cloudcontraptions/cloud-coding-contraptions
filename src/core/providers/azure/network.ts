import type { NetworkSecurityGroup, SecurityRule, VirtualNetwork } from "@azure/arm-network";
import { isPublicIPv4 } from "../../net/public-ip";
import { resourceGroupName, TAG_INSTALL, TAG_OWNER } from "../../sessions/names";
import type { AccountSettings } from "../provider";
import { checkRegion, checkSubscriptionId } from "./account";
import type { NetworkClients } from "./clients";

export const VNET = "ccc-vnet";
export const VNET_RANGE = "10.80.0.0/16";
export const SUBNET = "sessions";
export const SUBNET_RANGE = "10.80.0.0/20";
export const NSG = "ccc-nsg";
export const SSH_RULE = "ssh-from-developer";

function checkIp(ip: string): void {
  if (!isPublicIPv4(ip)) throw new Error(`Not a public IPv4 address: ${JSON.stringify(ip)}`);
}

/** The only inbound allow: SSH from the Developer's computer. */
export function sshRule(ip: string): SecurityRule {
  return {
    name: SSH_RULE,
    priority: 100,
    direction: "Inbound",
    access: "Allow",
    protocol: "Tcp",
    sourceAddressPrefix: `${ip}/32`,
    sourcePortRange: "*",
    destinationAddressPrefix: SUBNET_RANGE,
    destinationPortRange: "22",
  };
}

/**
 * Sessions can't reach each other. The rules name the subnet's range: the VirtualNetwork tag also
 * covers Azure's platform address, which VMs need.
 */
const ISOLATION_RULES: SecurityRule[] = [
  {
    name: "deny-from-sessions",
    priority: 200,
    direction: "Inbound",
    access: "Deny",
    protocol: "*",
    sourceAddressPrefix: SUBNET_RANGE,
    sourcePortRange: "*",
    destinationAddressPrefix: "*",
    destinationPortRange: "*",
  },
  {
    name: "deny-to-sessions",
    priority: 200,
    direction: "Outbound",
    access: "Deny",
    protocol: "*",
    sourceAddressPrefix: "*",
    sourcePortRange: "*",
    destinationAddressPrefix: SUBNET_RANGE,
    destinationPortRange: "*",
  },
];

export function accountTags(account: AccountSettings): Record<string, string> {
  return { [TAG_OWNER]: account.ownerId, [TAG_INSTALL]: account.installId };
}

function checkAccount(account: AccountSettings): void {
  checkSubscriptionId(account.subscriptionId);
  checkRegion(account.region);
  if (!/^[a-z0-9]{8}$/.test(account.installId)) throw new Error("Invalid installation ID");
}

/**
 * The installation's network in a region: resource group `ccc-<install>-<region>`, security group
 * `ccc-nsg` and virtual network `ccc-vnet` with the `sessions` subnet. Safe to run again: an
 * existing virtual network is left alone, because sessions may be using it.
 */
export async function prepareNetwork(
  clients: NetworkClients,
  account: AccountSettings,
  ip: string,
): Promise<{ resourceGroup: string; subnetId: string }> {
  checkAccount(account);
  checkIp(ip);
  const rg = resourceGroupName(account.installId, account.region);
  const tags = accountTags(account);
  await clients.createResourceGroup(rg, account.region, tags);
  const nsg: NetworkSecurityGroup = {
    location: account.region,
    tags,
    securityRules: [sshRule(ip), ...ISOLATION_RULES],
  };
  const created = await clients.createOrUpdateNsg(rg, NSG, nsg);
  const existing = await clients.getVnet(rg, VNET);
  const existingSubnet = existing?.subnets?.find((s) => s.name === SUBNET)?.id;
  if (existingSubnet) return { resourceGroup: rg, subnetId: existingSubnet };
  const vnet: VirtualNetwork = {
    location: account.region,
    tags,
    addressSpace: { addressPrefixes: [VNET_RANGE] },
    subnets: [
      {
        name: SUBNET,
        addressPrefix: SUBNET_RANGE,
        defaultOutboundAccess: false,
        networkSecurityGroup: { id: created.id },
      },
    ],
  };
  const made = await clients.createOrUpdateVnet(rg, VNET, vnet);
  const subnetId =
    made.subnets?.find((s) => s.name === SUBNET)?.id ??
    `/subscriptions/${account.subscriptionId}/resourceGroups/${rg}/providers/Microsoft.Network/virtualNetworks/${VNET}/subnets/${SUBNET}`;
  return { resourceGroup: rg, subnetId };
}

/** Points the SSH rule at the computer's new IP, replacing the old one. */
export async function allowSshFrom(
  clients: NetworkClients,
  account: AccountSettings,
  ip: string,
): Promise<void> {
  checkAccount(account);
  checkIp(ip);
  const rg = resourceGroupName(account.installId, account.region);
  await clients.createOrUpdateSecurityRule(rg, NSG, SSH_RULE, sshRule(ip));
}
