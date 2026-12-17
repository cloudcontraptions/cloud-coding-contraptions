import type { TokenCredential } from "@azure/identity";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_ACTIONS,
  appRoleActions,
  NETWORK_ACTIONS,
  OWNER_ONLY_ACTIONS,
  ROLE_ACTIONS,
  VM_ACTIONS,
} from "./actions";
import { API_VERSIONS } from "./cleanup";
import {
  createAccountClients,
  createNetworkClients,
  createRoleClients,
  createVmClients,
} from "./clients";
import { adminCommand, SELF_STOP_ACTIONS, selfStopRoleDefinition } from "./roles";

const SUB = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";

interface RoleFile {
  Name: string;
  Description: string;
  Actions: string[];
  NotActions: string[];
  AssignableScopes: string[];
}

function roleFile(name: string): RoleFile {
  const path = fileURLToPath(new URL(`../../../../roles/azure/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as RoleFile;
}

/** The files' placeholders, filled in for one subscription. */
function filledIn(role: RoleFile, subscriptionId: string): RoleFile {
  return JSON.parse(
    JSON.stringify(role)
      .replaceAll("<subscription-id>", subscriptionId)
      .replaceAll("<first 8 characters of the subscription ID>", subscriptionId.slice(0, 8)),
  ) as RoleFile;
}

describe("the app's role, roles/azure/ccc-app.json", () => {
  const credential: TokenCredential = { getToken: async () => null };
  const clients = {
    account: createAccountClients(credential),
    network: createNetworkClients(credential, SUB),
    role: createRoleClients(credential, SUB),
    vm: createVmClients(credential, SUB),
  };

  it("lists the actions for every Azure call the provider makes", () => {
    expect(Object.keys(ACCOUNT_ACTIONS).sort()).toEqual(Object.keys(clients.account).sort());
    expect(Object.keys(NETWORK_ACTIONS).sort()).toEqual(Object.keys(clients.network).sort());
    expect(Object.keys(ROLE_ACTIONS).sort()).toEqual(Object.keys(clients.role).sort());
    expect(Object.keys(VM_ACTIONS).sort()).toEqual(Object.keys(clients.vm).sort());
  });

  it("can delete every kind of leftover the cleanup deletes by its tag", () => {
    const deletable = VM_ACTIONS.deleteById
      .filter((a) => a.endsWith("/delete"))
      .map((a) => a.replace(/\/delete$/, "").toLowerCase());
    expect(deletable.sort()).toEqual(Object.keys(API_VERSIONS).sort());
  });

  it("allows exactly those actions, less the Owner's one-off, and nothing else", () => {
    const role = roleFile("ccc-app.json");
    expect(role.Actions).toEqual(appRoleActions());
    expect(role.NotActions).toEqual([]);
    expect(role.AssignableScopes).toEqual(["/subscriptions/<subscription-id>"]);
    for (const action of OWNER_ONLY_ACTIONS) expect(role.Actions).not.toContain(action);
    // Least privilege: no wildcards, and only the four providers the app uses.
    for (const action of role.Actions) {
      expect(action).toMatch(/^Microsoft\.(Authorization|Compute|Network|Resources)\/[\w/]+$/);
    }
  });

  it("can't stop a VM: only the VM itself does that", () => {
    expect(roleFile("ccc-app.json").Actions).not.toContain(
      "Microsoft.Compute/virtualMachines/deallocate/action",
    );
  });
});

describe("the self-stop role, roles/azure/ccc-session-stop.json", () => {
  // Spec 0001 AC-14: the VM's identity can read and deallocate, and nothing else
  it("has exactly read and deallocate", () => {
    expect(roleFile("ccc-session-stop.json").Actions).toEqual([
      "Microsoft.Compute/virtualMachines/read",
      "Microsoft.Compute/virtualMachines/deallocate/action",
    ]);
    expect(roleFile("ccc-session-stop.json").Actions).toEqual(SELF_STOP_ACTIONS);
  });

  it("is the role the app creates, and the command an admin runs", () => {
    const role = filledIn(roleFile("ccc-session-stop.json"), SUB);
    expect(role).toEqual(selfStopRoleDefinition(SUB));
    const command = adminCommand(SUB);
    expect(JSON.parse(command.slice(command.indexOf("'") + 1, -1))).toEqual(role);
  });
});
