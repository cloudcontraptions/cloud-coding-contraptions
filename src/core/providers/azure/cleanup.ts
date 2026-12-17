import {
  azureNames,
  resourceGroupName,
  roleAssignmentName,
  TAG_SESSION,
} from "../../sessions/names";
import type { AccountSettings } from "../provider";
import { inSubscription, isNotFound, type VmClients } from "./clients";
import { checkSessionId, vmResourceId } from "./vm";

/** API versions for deleting a leftover found by its tag. */
export const API_VERSIONS: Record<string, string> = {
  "microsoft.compute/virtualmachines": "2024-07-01",
  "microsoft.compute/disks": "2024-03-02",
  "microsoft.network/networkinterfaces": "2024-05-01",
  "microsoft.network/publicipaddresses": "2024-05-01",
};

async function ignoreNotFound(op: Promise<void>): Promise<void> {
  try {
    await op;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

/**
 * The one routine that deletes a session from Azure: the role assignment, VM, NIC, public IP and
 * any leftover disk, ignoring "not found", then anything still tagged with the session. It works
 * on a session that was only partly created. Any other error stops it, so it's retried later.
 */
export async function deleteSessionVm(
  clients: VmClients,
  account: AccountSettings,
  sessionId: string,
): Promise<void> {
  checkSessionId(sessionId);
  // A subscription the sign-in can't see deletes nothing, and must not look like success (C1).
  return inSubscription(account.subscriptionId, () => deleteAll(clients, account, sessionId));
}

async function deleteAll(
  clients: VmClients,
  account: AccountSettings,
  sessionId: string,
): Promise<void> {
  const rg = resourceGroupName(account.installId, account.region);
  const names = azureNames(sessionId);
  await ignoreNotFound(
    clients.deleteRoleAssignment(
      vmResourceId(account, rg, names.vm),
      roleAssignmentName(account.installId, sessionId),
    ),
  );
  await ignoreNotFound(clients.deleteVm(rg, names.vm));
  await ignoreNotFound(clients.deleteNic(rg, names.nic));
  await ignoreNotFound(clients.deletePublicIp(rg, names.publicIp));
  await ignoreNotFound(clients.deleteDisk(rg, names.osDisk));
  let leftovers: { id: string; type: string }[];
  try {
    leftovers = await clients.listTagged(rg, TAG_SESSION, sessionId);
  } catch (err) {
    if (isNotFound(err)) return;
    throw err;
  }
  for (const leftover of leftovers) {
    const apiVersion = API_VERSIONS[leftover.type.toLowerCase()];
    if (!apiVersion)
      throw new Error(`An unexpected resource is tagged with this session: ${leftover.id}`);
    await ignoreNotFound(clients.deleteById(leftover.id, apiVersion));
  }
}
