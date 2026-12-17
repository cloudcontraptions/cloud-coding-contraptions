import type { AccountClients, NetworkClients, RoleClients, VmClients } from "./clients";

// The Azure RBAC actions behind each call in ./clients.ts: the source of the app's minimal role,
// roles/azure/ccc-app.json (role-actions.test.ts keeps the two in step).
//
// A long-running call (a PUT or DELETE the SDK polls) also needs its provider's operation status,
// and a PUT reads the resource back when it finishes. Linking one resource to another needs the
// linked one's join action.

const COMPUTE_POLL = ["Microsoft.Compute/locations/operations/read"];
const NETWORK_POLL = [
  "Microsoft.Network/locations/operations/read",
  "Microsoft.Network/locations/operationResults/read",
];

export const ACCOUNT_ACTIONS: Record<keyof AccountClients, readonly string[]> = {
  // The Azure CLI's token, not an Azure call.
  getToken: [],
  listSubscriptions: ["Microsoft.Resources/subscriptions/read"],
  listLocations: ["Microsoft.Resources/subscriptions/locations/read"],
  listVmSkus: ["Microsoft.Compute/skus/read"],
};

export const NETWORK_ACTIONS: Record<keyof NetworkClients, readonly string[]> = {
  createResourceGroup: ["Microsoft.Resources/subscriptions/resourceGroups/write"],
  createOrUpdateNsg: [
    "Microsoft.Network/networkSecurityGroups/write",
    "Microsoft.Network/networkSecurityGroups/read",
    ...NETWORK_POLL,
  ],
  getVnet: ["Microsoft.Network/virtualNetworks/read"],
  // The subnet is in the request, with the security group on it.
  createOrUpdateVnet: [
    "Microsoft.Network/virtualNetworks/write",
    "Microsoft.Network/virtualNetworks/read",
    "Microsoft.Network/virtualNetworks/subnets/write",
    "Microsoft.Network/networkSecurityGroups/join/action",
    ...NETWORK_POLL,
  ],
  createOrUpdateSecurityRule: [
    "Microsoft.Network/networkSecurityGroups/securityRules/write",
    "Microsoft.Network/networkSecurityGroups/securityRules/read",
    ...NETWORK_POLL,
  ],
};

export const ROLE_ACTIONS: Record<keyof RoleClients, readonly string[]> = {
  listRoleDefinitions: ["Microsoft.Authorization/roleDefinitions/read"],
  createRoleDefinition: ["Microsoft.Authorization/roleDefinitions/write"],
};

export const VM_ACTIONS: Record<keyof VmClients, readonly string[]> = {
  createPublicIp: [
    "Microsoft.Network/publicIPAddresses/write",
    "Microsoft.Network/publicIPAddresses/read",
    ...NETWORK_POLL,
  ],
  createNic: [
    "Microsoft.Network/networkInterfaces/write",
    "Microsoft.Network/networkInterfaces/read",
    "Microsoft.Network/virtualNetworks/subnets/join/action",
    "Microsoft.Network/publicIPAddresses/join/action",
    ...NETWORK_POLL,
  ],
  // Creates the OS disk with the VM, and links the NIC.
  createVm: [
    "Microsoft.Compute/virtualMachines/write",
    "Microsoft.Compute/virtualMachines/read",
    "Microsoft.Compute/disks/write",
    "Microsoft.Network/networkInterfaces/join/action",
    ...COMPUTE_POLL,
  ],
  // Gives the VM's identity the self-stop role. The README's assignment limits this, with a
  // condition, to that one role.
  createRoleAssignment: ["Microsoft.Authorization/roleAssignments/write"],
  getVm: ["Microsoft.Compute/virtualMachines/read"],
  getPublicIp: ["Microsoft.Network/publicIPAddresses/read"],
  listVms: ["Microsoft.Compute/virtualMachines/read"],
  startVm: ["Microsoft.Compute/virtualMachines/start/action", ...COMPUTE_POLL],
  deleteRoleAssignment: ["Microsoft.Authorization/roleAssignments/delete"],
  deleteVm: ["Microsoft.Compute/virtualMachines/delete", ...COMPUTE_POLL],
  deleteNic: ["Microsoft.Network/networkInterfaces/delete", ...NETWORK_POLL],
  deletePublicIp: ["Microsoft.Network/publicIPAddresses/delete", ...NETWORK_POLL],
  deleteDisk: ["Microsoft.Compute/disks/delete", ...COMPUTE_POLL],
  listTagged: ["Microsoft.Resources/subscriptions/resourceGroups/resources/read"],
  // A leftover found by its tag: each kind in cleanup.ts's API_VERSIONS.
  deleteById: [
    "Microsoft.Compute/virtualMachines/delete",
    "Microsoft.Compute/disks/delete",
    "Microsoft.Network/networkInterfaces/delete",
    "Microsoft.Network/publicIPAddresses/delete",
    ...COMPUTE_POLL,
    ...NETWORK_POLL,
  ],
};

/**
 * Needed once per subscription, to create the self-stop role. The app tries it, and without it
 * Settings shows the command for an Owner to run, so the app's role leaves it out.
 */
export const OWNER_ONLY_ACTIONS: readonly string[] = [
  "Microsoft.Authorization/roleDefinitions/write",
];

/** The app's role: every call's actions, less the Owner's one-off, sorted. */
export function appRoleActions(): string[] {
  const all = [ACCOUNT_ACTIONS, NETWORK_ACTIONS, ROLE_ACTIONS, VM_ACTIONS].flatMap((map) =>
    Object.values(map).flat(),
  );
  return [...new Set(all)].filter((a) => !OWNER_ONLY_ACTIONS.includes(a)).sort();
}
