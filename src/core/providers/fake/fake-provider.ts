import { join } from "node:path";
import { azureNames, resourceGroupName } from "../../sessions/names";
import type {
  AccountSettings,
  CloudAccount,
  CloudProvider,
  PrepareResult,
  Region,
  SessionVm,
  SessionVmSpec,
  SignInStatus,
  Subscription,
  VmPowerState,
  VmSize,
} from "../provider";
import { FakeVm, type FakeFailures, type FakeHolds } from "./fake-vm";

export const FAKE_SUBSCRIPTION: Subscription = {
  id: "00000000-0000-0000-0000-00000000fa6e",
  name: "Fake subscription",
  tenantId: "fake-tenant",
};
export const FAKE_REGION: Region = { name: "local", displayName: "This computer" };

export interface FakeProviderOptions {
  /** Where the fake VMs' disks go. */
  root: string;
  /** The local stand-in for GitHub (a file: URL to a folder of bare repos). */
  githubBase: string;
  account?: CloudAccount;
  /** How long each setup step takes. */
  setupStepMs?: number;
  /** How often the fake Claude Code prints a line on its own. */
  claudeTickMs?: number;
  /**
   * The computer's public IP as the fake cloud sees it. When set, a VM's SSH accepts connections
   * only while the SSH rule names it, like the security group (AC-16).
   */
  clientIp?: () => string;
}

interface FakeRecord {
  sessionId: string;
  subscriptionId: string;
  region: string;
  installId: string;
  ownerId: string;
  powerState: VmPowerState;
  customData?: string;
  vm?: FakeVm;
}

/**
 * A cloud on this computer, for tests and the app's test mode: each VM is a FakeVm. Tests can sign
 * it out, make any step fail, stop a VM as its idle check would, and seed VMs the app has no record
 * of, or that belong to another owner or installation.
 */
export class FakeProvider implements CloudProvider {
  readonly id = "fake" as const;
  signIn: "signed-in" | "not-installed" | "not-signed-in" = "signed-in";
  failures: FakeFailures = {};
  /** The IP the SSH rule allows, once the account is prepared. */
  sshAllowedFrom: string | undefined;
  /** The account the app prepared last: tests seed this installation's VMs with it. */
  lastPrepared: AccountSettings | undefined;
  /** The identity the fake CLI is signed in as. Tests change it to switch Azure accounts. */
  identity: CloudAccount;
  /** Subscriptions the signed-in identity can't see: every call in them fails, as on Azure. */
  readonly hiddenSubscriptions = new Set<string>();
  private readonly records = new Map<string, FakeRecord>();
  private readonly held: FakeHolds = {};
  private readonly releases = new Set<() => void>();

  constructor(private readonly options: FakeProviderOptions) {
    this.identity = options.account ?? {
      objectId: "00000000-0000-0000-0000-0000000000a1",
      tenantId: "fake-tenant",
      displayName: "developer@example.com",
    };
  }

  private fail(step: keyof FakeFailures): void {
    const message = this.failures[step];
    if (message) throw new Error(message);
  }

  /** Azure's provider fails, rather than answering "not found", in a subscription it can't see. */
  private see(account: AccountSettings): void {
    if (this.hiddenSubscriptions.has(account.subscriptionId)) {
      throw new Error(
        `Your Azure sign-in can't see subscription ${account.subscriptionId}. Run \`az login\` as an account that can use it.`,
      );
    }
  }

  private summary(record: FakeRecord): SessionVm {
    return {
      sessionId: record.sessionId,
      name: azureNames(record.sessionId).vm,
      resourceGroup: resourceGroupName(record.installId, record.region),
      publicIp: "127.0.0.1",
      sshPort: record.vm?.port,
      powerState: record.powerState,
    };
  }

  /** In this installation's resource group: what Azure's get, start and delete reach by name. */
  private inGroup(record: FakeRecord, account: AccountSettings): boolean {
    return (
      record.subscriptionId === account.subscriptionId &&
      record.region === account.region &&
      record.installId === account.installId
    );
  }

  /** Also tagged with this owner: what Azure's list returns. */
  private mine(record: FakeRecord, account: AccountSettings): boolean {
    return this.inGroup(record, account) && record.ownerId === account.ownerId;
  }

  async checkSignIn(): Promise<SignInStatus> {
    if (this.signIn === "not-installed") {
      return {
        signedIn: false,
        reason: "not-installed",
        help: "Install the Azure CLI, then run `az login`.",
      };
    }
    if (this.signIn === "not-signed-in") {
      return {
        signedIn: false,
        reason: "not-signed-in",
        help: "Run `az login` in a terminal, then try again.",
      };
    }
    return { signedIn: true, account: this.identity };
  }

  async listSubscriptions(): Promise<Subscription[]> {
    return [FAKE_SUBSCRIPTION];
  }

  async listRegions(): Promise<Region[]> {
    return [FAKE_REGION];
  }

  async listSizes(): Promise<VmSize[]> {
    return [
      { name: "Standard_D4as_v5", vcpus: 4, memoryGb: 16, suggested: false },
      { name: "Standard_D8as_v5", vcpus: 8, memoryGb: 32, suggested: true },
      { name: "Standard_D16as_v5", vcpus: 16, memoryGb: 64, suggested: false },
    ];
  }

  async prepareAccount(account: AccountSettings, ip: string): Promise<PrepareResult> {
    this.fail("prepareAccount");
    this.lastPrepared = account;
    this.sshAllowedFrom = ip;
    return { ok: true };
  }

  async allowSshFrom(_account: AccountSettings, ip: string): Promise<void> {
    this.sshAllowedFrom = ip;
  }

  async createSessionVm(spec: SessionVmSpec): Promise<SessionVm> {
    this.fail("createSessionVm");
    const { account, sessionId } = spec;
    const { hostPrivateKey, sessionPublicKey } = parseCustomData(spec.customData);
    if (sessionPublicKey !== spec.sessionPublicKey)
      throw new Error("The custom data has another session key");
    const rg = resourceGroupName(account.installId, account.region);
    const record: FakeRecord = {
      ...account,
      sessionId,
      powerState: "running",
      customData: spec.customData,
    };
    record.vm = new FakeVm({
      root: join(this.options.root, "vms", sessionId),
      hostPrivateKey,
      sessionPublicKey,
      githubBase: this.options.githubBase,
      resourceId: `/subscriptions/${account.subscriptionId}/resourceGroups/${rg}/providers/Microsoft.Compute/virtualMachines/${azureNames(sessionId).vm}`,
      setupStepMs: this.options.setupStepMs ?? 300,
      claudeTickMs: this.options.claudeTickMs ?? 5_000,
      failures: this.failures,
      held: this.held,
      onDeallocate: () => this.stopVm(sessionId),
      admit: () => !this.options.clientIp || this.sshAllowedFrom === this.options.clientIp(),
    });
    this.records.set(sessionId, record);
    await record.vm.create();
    return this.summary(record);
  }

  async getSessionVm(account: AccountSettings, sessionId: string): Promise<SessionVm | undefined> {
    this.see(account);
    const record = this.records.get(sessionId);
    return record && this.inGroup(record, account) ? this.summary(record) : undefined;
  }

  async listSessionVms(account: AccountSettings): Promise<SessionVm[]> {
    this.see(account);
    return [...this.records.values()]
      .filter((r) => this.mine(r, account))
      .map((r) => this.summary(r))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  }

  async startSessionVm(account: AccountSettings, sessionId: string): Promise<SessionVm> {
    this.fail("startSessionVm");
    this.see(account);
    const record = this.records.get(sessionId);
    if (!record || !this.inGroup(record, account)) throw new Error("The VM is gone");
    if (record.vm && !record.vm.running) await record.vm.boot();
    record.powerState = "running";
    return this.summary(record);
  }

  async deleteSessionVm(account: AccountSettings, sessionId: string): Promise<void> {
    this.fail("deleteSessionVm");
    this.see(account);
    const record = this.records.get(sessionId);
    if (!record || !this.inGroup(record, account)) return;
    await record.vm?.destroy();
    this.records.delete(sessionId);
  }

  /** Stops a VM, as its idle check or the portal would. */
  async stopVm(
    sessionId: string,
    { deallocate = true }: { deallocate?: boolean } = {},
  ): Promise<void> {
    const record = this.records.get(sessionId);
    if (!record) return;
    // Without deallocating, as when its OS shuts down or `az vm stop` stops it: still billed.
    record.powerState = deallocate ? "stopping" : "off";
    await record.vm?.stop();
    record.powerState = deallocate ? "stopped" : "off";
  }

  /** Drops a VM's SSH connections, as a network change would. */
  dropConnections(sessionId: string): void {
    this.records.get(sessionId)?.vm?.dropConnections();
  }

  /** Ends a VM's Claude Code, as if it exited while no app was connected. */
  killClaude(sessionId: string): void {
    this.records.get(sessionId)?.vm?.killClaude();
  }

  /** A VM's power state, whoever's it is. */
  powerState(sessionId: string): VmPowerState | undefined {
    return this.records.get(sessionId)?.powerState;
  }

  /** The VM asks its IMDS to deallocate it, as its idle check does. */
  async deallocateFromVm(sessionId: string): Promise<void> {
    const vm = this.records.get(sessionId)?.vm;
    if (!vm) throw new Error("No such VM");
    const { deallocateSelf } = await import("../../../agent/idle");
    await deallocateSelf(vm.system(""));
  }

  /** A VM the app didn't create here: an orphan of this installation, or someone else's. */
  seedVm(record: AccountSettings & { sessionId: string }): void {
    this.records.set(record.sessionId, { ...record, powerState: "running" });
  }

  /** A path on a VM as a local path, so tests can change files on the VM. */
  vmPath(sessionId: string, remote: string): string {
    const local = this.records.get(sessionId)?.vm?.local(remote);
    if (!local) throw new Error("No such VM or path");
    return local;
  }

  /** Every VM in the fake cloud, whoever's it is. */
  sessionIds(): string[] {
    return [...this.records.keys()].sort();
  }

  /** The commands a VM ran without a terminal, with their stdin. */
  vmCommands(sessionId: string): { command: string; stdin: string }[] {
    return this.records.get(sessionId)?.vm?.commands ?? [];
  }

  /** The custom data a VM was created with. */
  customData(sessionId: string): string | undefined {
    return this.records.get(sessionId)?.customData;
  }

  /** Stops every VM's SSH server. */
  /** Holds a step on every VM until the returned function is called, as a slow network would. */
  hold(step: keyof FakeHolds): () => void {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    this.held[step] = gate;
    const done = () => {
      if (this.held[step] === gate) delete this.held[step];
      this.releases.delete(done);
      release();
    };
    this.releases.add(done);
    return done;
  }

  async shutdown(): Promise<void> {
    for (const release of [...this.releases]) release();
    for (const record of this.records.values()) await record.vm?.stop();
  }
}

function parseCustomData(text: string): { hostPrivateKey: string; sessionPublicKey: string } {
  const header = "#cloud-config\n";
  if (!text.startsWith(header)) throw new Error("The custom data isn't cloud-config");
  const config = JSON.parse(text.slice(header.length)) as {
    ssh_keys?: { ed25519_private?: string };
    ssh_authorized_keys?: string[];
  };
  const hostPrivateKey = config.ssh_keys?.ed25519_private;
  const sessionPublicKey = config.ssh_authorized_keys?.[0];
  if (!hostPrivateKey || !sessionPublicKey) throw new Error("The custom data has no keys");
  return { hostPrivateKey, sessionPublicKey };
}
