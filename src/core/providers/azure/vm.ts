import type { VirtualMachine } from "@azure/arm-compute";
import {
  azureNames,
  resourceGroupName,
  roleAssignmentName,
  sessionTags,
} from "../../sessions/names";
import { encodeCustomData, VM_USER } from "../../vm/custom-data";
import type { AccountSettings, SessionVm, SessionVmSpec, VmPowerState } from "../provider";
import { errorCode, inSubscription, type VmClients } from "./clients";

export interface AzureVmSpec extends SessionVmSpec {
  /** The `sessions` subnet in the installation's network. */
  subnetId: string;
  /** The self-stop role's full ID. */
  roleDefinitionId: string;
}

export interface CreateOptions {
  /** Waits between role assignment attempts. Tests pass one that returns at once. */
  wait?: (ms: number) => Promise<void>;
}

const ROLE_RETRY_MS = 10_000;
const ROLE_RETRY_LIMIT_MS = 120_000;

export function checkSessionId(id: string): void {
  if (!/^[a-z0-9]{8}$/.test(id)) throw new Error(`Invalid session ID: ${JSON.stringify(id)}`);
}

export function vmResourceId(account: AccountSettings, rg: string, name: string): string {
  return `/subscriptions/${account.subscriptionId}/resourceGroups/${rg}/providers/Microsoft.Compute/virtualMachines/${name}`;
}

export function powerState(vm: VirtualMachine | undefined): VmPowerState {
  const code = vm?.instanceView?.statuses?.find((s) => s.code?.startsWith("PowerState/"))?.code;
  switch (code) {
    case "PowerState/running":
      return "running";
    case "PowerState/starting":
      return "starting";
    case "PowerState/deallocating":
      return "stopping";
    // Stopping without deallocating ends in `PowerState/stopped`: still allocated, still billed.
    case "PowerState/stopping":
    case "PowerState/stopped":
      return "off";
    case "PowerState/deallocated":
      return "stopped";
    default:
      return "unknown";
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Creates a session's public IP, NIC and VM, then gives the VM's identity the self-stop role on
 * that VM. If any step fails, the caller deletes the session (cleanup.ts), which removes whatever
 * was made.
 */
export async function createSessionVm(
  clients: VmClients,
  spec: AzureVmSpec,
  options: CreateOptions = {},
): Promise<SessionVm> {
  const { account, sessionId } = spec;
  checkSessionId(sessionId);
  if (!/^[A-Za-z0-9_]+$/.test(spec.vmSize))
    throw new Error(`Invalid VM size: ${JSON.stringify(spec.vmSize)}`);
  const rg = resourceGroupName(account.installId, account.region);
  const names = azureNames(sessionId);
  const tags = sessionTags({ sessionId, ownerId: account.ownerId, installId: account.installId });
  const location = account.region;

  const ip = await clients.createPublicIp(rg, names.publicIp, {
    location,
    tags,
    sku: { name: "Standard", tier: "Regional" },
    publicIPAllocationMethod: "Static",
    publicIPAddressVersion: "IPv4",
  });

  const nic = await clients.createNic(rg, names.nic, {
    location,
    tags,
    ipConfigurations: [
      {
        name: "ipconfig",
        primary: true,
        privateIPAllocationMethod: "Dynamic",
        subnet: { id: spec.subnetId },
        publicIPAddress: { id: ip.id },
      },
    ],
  });

  const vm = await clients.createVm(rg, names.vm, {
    location,
    tags,
    identity: { type: "SystemAssigned" },
    hardwareProfile: { vmSize: spec.vmSize },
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
        name: names.osDisk,
        createOption: "FromImage",
        diskSizeGB: 128,
        caching: "ReadWrite",
        managedDisk: { storageAccountType: "Premium_LRS" },
        deleteOption: "Delete",
      },
    },
    osProfile: {
      computerName: names.computerName,
      adminUsername: VM_USER,
      customData: encodeCustomData(spec.customData),
      linuxConfiguration: {
        disablePasswordAuthentication: true,
        ssh: {
          publicKeys: [
            { path: `/home/${VM_USER}/.ssh/authorized_keys`, keyData: spec.sessionPublicKey },
          ],
        },
        provisionVMAgent: true,
      },
    },
    networkProfile: { networkInterfaces: [{ id: nic.id, primary: true, deleteOption: "Delete" }] },
  });

  const principalId = vm.identity?.principalId;
  if (!principalId) throw new Error("Azure didn't return the VM's identity");
  const scope = vm.id ?? vmResourceId(account, rg, names.vm);
  const wait = options.wait ?? sleep;
  for (let waited = 0; ; waited += ROLE_RETRY_MS) {
    try {
      await clients.createRoleAssignment(scope, roleAssignmentName(account.installId, sessionId), {
        roleDefinitionId: spec.roleDefinitionId,
        principalId,
        // Without this, Azure looks the new identity up in Entra ID, which may not have it yet.
        principalType: "ServicePrincipal",
      });
      break;
    } catch (err) {
      if (errorCode(err) === "RoleAssignmentExists") break;
      if (errorCode(err) !== "PrincipalNotFound" || waited >= ROLE_RETRY_LIMIT_MS) throw err;
      await wait(ROLE_RETRY_MS);
    }
  }

  return {
    sessionId,
    name: names.vm,
    resourceGroup: rg,
    publicIp: ip.ipAddress ?? null,
    powerState: "running",
  };
}

export async function getSessionVm(
  clients: VmClients,
  account: AccountSettings,
  sessionId: string,
): Promise<SessionVm | undefined> {
  checkSessionId(sessionId);
  const rg = resourceGroupName(account.installId, account.region);
  const names = azureNames(sessionId);
  const vm = await inSubscription(account.subscriptionId, () => clients.getVm(rg, names.vm));
  if (!vm) return undefined;
  const ip = await inSubscription(account.subscriptionId, () =>
    clients.getPublicIp(rg, names.publicIp),
  );
  return {
    sessionId,
    name: names.vm,
    resourceGroup: rg,
    publicIp: ip?.ipAddress ?? null,
    powerState: powerState(vm),
  };
}

/** Resume: starts a stopped VM. Its static IP is unchanged. */
export async function startSessionVm(
  clients: VmClients,
  account: AccountSettings,
  sessionId: string,
): Promise<SessionVm> {
  checkSessionId(sessionId);
  const rg = resourceGroupName(account.installId, account.region);
  await inSubscription(account.subscriptionId, () => clients.startVm(rg, azureNames(sessionId).vm));
  const vm = await getSessionVm(clients, account, sessionId);
  if (!vm) throw new Error("The VM is gone");
  return vm;
}
