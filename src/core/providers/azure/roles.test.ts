import type { RoleDefinition } from "@azure/arm-authorization";
import { describe, expect, it } from "vitest";
import type { RoleClients } from "./clients";
import { ensureSelfStopRole, SELF_STOP_ACTIONS, selfStopRoleName } from "./roles";

const SUB = "0f1e2d3c-0000-0000-0000-000000000001";
const SCOPE = `/subscriptions/${SUB}`;

function recorder(existing: RoleDefinition[] = [], createError?: Error) {
  const calls: { op: string; args: unknown[] }[] = [];
  const clients: RoleClients = {
    async listRoleDefinitions(scope, filter) {
      calls.push({ op: "list", args: [scope, filter] });
      return existing;
    },
    async createRoleDefinition(scope, id, definition) {
      calls.push({ op: "create", args: [scope, id, definition] });
      if (createError) throw createError;
      return {
        ...definition,
        id: `${scope}/providers/Microsoft.Authorization/roleDefinitions/${id}`,
      };
    },
  };
  return { clients, calls };
}

describe("the self-stop role", () => {
  // Spec 0001 AC-14: a VM can stop itself, and do nothing else
  it("is created when missing, with only read and deallocate", async () => {
    const { clients, calls } = recorder();
    const result = await ensureSelfStopRole(clients, SUB);
    expect(calls.map((c) => c.op)).toEqual(["list", "create"]);
    expect(calls[0]!.args).toEqual([SCOPE, `roleName eq '${selfStopRoleName(SUB)}'`]);
    const [scope, id, definition] = calls[1]!.args as [string, string, RoleDefinition];
    expect(scope).toBe(SCOPE);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(definition).toMatchObject({
      roleName: "Cloud Coding Contraptions session self-stop (0f1e2d3c)",
      roleType: "CustomRole",
      permissions: [
        { actions: SELF_STOP_ACTIONS, notActions: [], dataActions: [], notDataActions: [] },
      ],
      assignableScopes: [SCOPE],
    });
    expect(SELF_STOP_ACTIONS).toEqual([
      "Microsoft.Compute/virtualMachines/read",
      "Microsoft.Compute/virtualMachines/deallocate/action",
    ]);
    expect(result).toEqual({
      ok: true,
      roleDefinitionId: `${SCOPE}/providers/Microsoft.Authorization/roleDefinitions/${id}`,
    });
  });

  it("is reused when it exists", async () => {
    const existingId = `${SCOPE}/providers/Microsoft.Authorization/roleDefinitions/abc`;
    const { clients, calls } = recorder([{ id: existingId, roleName: selfStopRoleName(SUB) }]);
    expect(await ensureSelfStopRole(clients, SUB)).toEqual({
      ok: true,
      roleDefinitionId: existingId,
    });
    expect(calls.map((c) => c.op)).toEqual(["list"]);
  });

  it("gives the admin command when the Developer can't create roles", async () => {
    const forbidden = Object.assign(
      new Error(
        "The client does not have authorization to perform action 'Microsoft.Authorization/roleDefinitions/write'",
      ),
      {
        statusCode: 403,
        code: "AuthorizationFailed",
      },
    );
    const { clients } = recorder([], forbidden);
    const result = await ensureSelfStopRole(clients, SUB);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("forbidden");
    expect(result.adminCommand).toMatch(/^az role definition create --role-definition '/);
    const json = JSON.parse(result.adminCommand.slice(result.adminCommand.indexOf("'") + 1, -1));
    expect(json).toEqual({
      Name: selfStopRoleName(SUB),
      Description: expect.any(String),
      Actions: SELF_STOP_ACTIONS,
      NotActions: [],
      AssignableScopes: [SCOPE],
    });
  });

  it("passes other errors on", async () => {
    const { clients } = recorder([], Object.assign(new Error("boom"), { statusCode: 500 }));
    await expect(ensureSelfStopRole(clients, SUB)).rejects.toThrow("boom");
  });
});
