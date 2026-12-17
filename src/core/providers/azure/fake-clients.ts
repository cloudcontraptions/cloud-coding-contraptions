import type { RoleAssignmentCreateParameters } from "@azure/arm-authorization";
import type { VirtualMachine } from "@azure/arm-compute";
import type { NetworkInterface, PublicIPAddress } from "@azure/arm-network";
import type { VmClients } from "./clients";

export const SUB = "00000000-0000-0000-0000-000000000001";
export const ACCOUNT = {
  subscriptionId: SUB,
  region: "eastus",
  installId: "ab12cd34",
  ownerId: "11111111-2222-3333-4444-555555555555",
};
export const RG = "ccc-ab12cd34-eastus";

export function httpError(statusCode: number, code = "", message = code || `HTTP ${statusCode}`) {
  return Object.assign(new Error(message), { statusCode, code });
}

export interface Call {
  op: string;
  args: unknown[];
}

/**
 * Records every Azure call a test makes. Resources it "creates" are kept, so later gets, lists and
 * deletes see them; `fail` makes one operation throw.
 */
export function fakeVmClients(options: { fail?: Record<string, () => Error> } = {}) {
  const calls: Call[] = [];
  const vms = new Map<string, VirtualMachine>();
  const ips = new Map<string, PublicIPAddress>();
  const nics = new Map<string, NetworkInterface>();
  const disks = new Set<string>();
  const assignments = new Map<string, RoleAssignmentCreateParameters>();
  const tagged: { id: string; type: string; tags: Record<string, string> }[] = [];
  const base = `/subscriptions/${SUB}/resourceGroups/${RG}/providers`;

  function record(op: string, ...args: unknown[]) {
    calls.push({ op, args });
    const fail = options.fail?.[op];
    if (fail) throw fail();
  }

  const clients: VmClients = {
    async createPublicIp(rg, name, ip) {
      record("createPublicIp", rg, name, ip);
      const made = {
        ...ip,
        name,
        id: `${base}/Microsoft.Network/publicIPAddresses/${name}`,
        ipAddress: "20.1.2.3",
      };
      ips.set(name, made);
      return made;
    },
    async createNic(rg, name, nic) {
      record("createNic", rg, name, nic);
      const made = { ...nic, name, id: `${base}/Microsoft.Network/networkInterfaces/${name}` };
      nics.set(name, made);
      return made;
    },
    async createVm(rg, name, vm) {
      record("createVm", rg, name, vm);
      const made: VirtualMachine = {
        ...vm,
        name,
        id: `${base}/Microsoft.Compute/virtualMachines/${name}`,
        identity: {
          type: "SystemAssigned",
          principalId: "99999999-8888-7777-6666-555555555555",
        } as VirtualMachine["identity"],
      };
      vms.set(name, made);
      disks.add(vm.storageProfile?.osDisk?.name ?? "");
      return made;
    },
    async createRoleAssignment(scope, name, params) {
      record("createRoleAssignment", scope, name, params);
      assignments.set(`${scope}|${name}`, params);
    },
    async getVm(rg, name) {
      record("getVm", rg, name);
      return vms.get(name);
    },
    async getPublicIp(rg, name) {
      record("getPublicIp", rg, name);
      return ips.get(name);
    },
    async listVms(rg) {
      record("listVms", rg);
      return [...vms.values()];
    },
    async startVm(rg, name) {
      record("startVm", rg, name);
    },
    async deleteRoleAssignment(scope, name) {
      record("deleteRoleAssignment", scope, name);
      if (!assignments.delete(`${scope}|${name}`)) throw httpError(404, "RoleAssignmentNotFound");
    },
    async deleteVm(rg, name) {
      record("deleteVm", rg, name);
      if (!vms.delete(name)) throw httpError(404, "ResourceNotFound");
    },
    async deleteNic(rg, name) {
      record("deleteNic", rg, name);
      if (!nics.delete(name)) throw httpError(404, "ResourceNotFound");
    },
    async deletePublicIp(rg, name) {
      record("deletePublicIp", rg, name);
      if (!ips.delete(name)) throw httpError(404, "ResourceNotFound");
    },
    async deleteDisk(rg, name) {
      record("deleteDisk", rg, name);
      if (!disks.delete(name)) throw httpError(404, "ResourceNotFound");
    },
    async listTagged(rg, tagName, tagValue) {
      record("listTagged", rg, tagName, tagValue);
      return tagged
        .filter((t) => t.tags[tagName] === tagValue)
        .map(({ id, type }) => ({ id, type }));
    },
    async deleteById(id, apiVersion) {
      record("deleteById", id, apiVersion);
      const i = tagged.findIndex((t) => t.id === id);
      if (i < 0) throw httpError(404, "ResourceNotFound");
      tagged.splice(i, 1);
    },
  };
  return { clients, calls, vms, ips, nics, disks, assignments, tagged };
}
