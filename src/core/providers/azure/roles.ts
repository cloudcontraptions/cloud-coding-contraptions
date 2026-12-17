import type { RoleDefinition } from "@azure/arm-authorization";
import { derivedGuid } from "../../sessions/names";
import { checkSubscriptionId } from "./account";
import { isForbidden, type RoleClients } from "./clients";

/** All a session VM's identity may do, and only on its own VM. */
export const SELF_STOP_ACTIONS = [
  "Microsoft.Compute/virtualMachines/read",
  "Microsoft.Compute/virtualMachines/deallocate/action",
];

const DESCRIPTION =
  "Lets a Cloud Coding Contraptions session VM read and deallocate itself. Assigned on each session VM only.";

/** Role names are unique per tenant, so the name includes the subscription. */
export function selfStopRoleName(subscriptionId: string): string {
  return `Cloud Coding Contraptions session self-stop (${subscriptionId.slice(0, 8)})`;
}

export type RoleResult =
  { ok: true; roleDefinitionId: string } | { ok: false; reason: "forbidden"; adminCommand: string };

/** The self-stop role, as `az role definition create` takes it (and roles/azure/ccc-session-stop.json). */
export function selfStopRoleDefinition(subscriptionId: string) {
  return {
    Name: selfStopRoleName(subscriptionId),
    Description: DESCRIPTION,
    Actions: SELF_STOP_ACTIONS,
    NotActions: [],
    AssignableScopes: [`/subscriptions/${subscriptionId}`],
  };
}

/** The command an Owner runs once when the Developer can't create the role. */
export function adminCommand(subscriptionId: string): string {
  const definition = JSON.stringify(selfStopRoleDefinition(subscriptionId));
  return `az role definition create --role-definition '${definition}'`;
}

/** Finds the self-stop role in the subscription, or creates it. */
export async function ensureSelfStopRole(
  clients: RoleClients,
  subscriptionId: string,
): Promise<RoleResult> {
  checkSubscriptionId(subscriptionId);
  const scope = `/subscriptions/${subscriptionId}`;
  const name = selfStopRoleName(subscriptionId);
  const found = (await clients.listRoleDefinitions(scope, `roleName eq '${name}'`)).find(
    (r) => r.roleName === name && r.id,
  );
  if (found?.id) return { ok: true, roleDefinitionId: found.id };
  const definition: RoleDefinition = {
    roleName: name,
    description: DESCRIPTION,
    roleType: "CustomRole",
    permissions: [
      { actions: SELF_STOP_ACTIONS, notActions: [], dataActions: [], notDataActions: [] },
    ],
    assignableScopes: [scope],
  };
  try {
    const created = await clients.createRoleDefinition(
      scope,
      derivedGuid(`ccc-self-stop-role:${subscriptionId}`),
      definition,
    );
    if (!created.id) throw new Error("Azure didn't return the new role's ID");
    return { ok: true, roleDefinitionId: created.id };
  } catch (err) {
    if (isForbidden(err))
      return { ok: false, reason: "forbidden", adminCommand: adminCommand(subscriptionId) };
    throw err;
  }
}
