import {
  azureNames,
  resourceGroupName,
  TAG_INSTALL,
  TAG_OWNER,
  TAG_SESSION,
} from "../../sessions/names";
import type { AccountSettings, SessionVm } from "../provider";
import { inSubscription, isNotFound, type VmClients } from "./clients";
import { powerState } from "./vm";

/**
 * This installation's sessions: VMs in its own resource group carrying the session tag, this
 * owner's object ID and this installation's ID, and named after the session.
 */
export async function listSessionVms(
  clients: VmClients,
  account: AccountSettings,
): Promise<SessionVm[]> {
  const rg = resourceGroupName(account.installId, account.region);
  let vms;
  try {
    vms = await inSubscription(account.subscriptionId, () => clients.listVms(rg));
  } catch (err) {
    if (isNotFound(err)) return [];
    throw err;
  }
  const mine = vms.filter((vm) => {
    const tags = vm.tags ?? {};
    const sessionId = tags[TAG_SESSION];
    return (
      sessionId !== undefined &&
      /^[a-z0-9]{8}$/.test(sessionId) &&
      vm.name === azureNames(sessionId).vm &&
      tags[TAG_OWNER] === account.ownerId &&
      tags[TAG_INSTALL] === account.installId
    );
  });
  const out: SessionVm[] = [];
  for (const listed of mine) {
    const sessionId = listed.tags![TAG_SESSION]!;
    const names = azureNames(sessionId);
    // A list has no power state; the instance view does.
    const vm = listed.instanceView ? listed : await clients.getVm(rg, names.vm);
    const ip = await clients.getPublicIp(rg, names.publicIp);
    out.push({
      sessionId,
      name: names.vm,
      resourceGroup: rg,
      publicIp: ip?.ipAddress ?? null,
      powerState: powerState(vm),
    });
  }
  return out.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
}
