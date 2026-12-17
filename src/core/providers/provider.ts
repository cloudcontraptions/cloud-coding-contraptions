// One interface per cloud (docs/design.md, "Cloud providers"). The session manager only talks to
// this, so the fake provider runs the same session code as Azure.

export type SignInStatus =
  | { signedIn: true; account: CloudAccount }
  | {
      signedIn: false;
      reason: "not-installed" | "not-signed-in" | "unavailable";
      /** What to do, in a sentence or two. Always names the CLI's sign-in command. */
      help: string;
    };

/** The identity the cloud's CLI is signed in as. */
export interface CloudAccount {
  /** Azure: the Entra object ID. Resources are tagged with it. */
  objectId: string;
  tenantId: string;
  displayName: string;
}

export interface Subscription {
  id: string;
  name: string;
  tenantId: string;
}

export interface Region {
  name: string;
  displayName: string;
}

export interface VmSize {
  name: string;
  vcpus: number;
  memoryGb: number;
  /** The size Settings suggests: 8 vCPUs and 32 GB. */
  suggested: boolean;
}

/** Where sessions go: what Settings holds for the cloud. */
export interface AccountSettings {
  subscriptionId: string;
  region: string;
  /** This installation's ID (names the resource group). */
  installId: string;
  /** The signed-in identity's object ID (tags every resource). */
  ownerId: string;
}

/** Choosing an account: sign-in, subscriptions, regions and sizes. */
export interface AccountProvider {
  readonly id: "azure" | "fake";
  checkSignIn(): Promise<SignInStatus>;
  listSubscriptions(): Promise<Subscription[]>;
  listRegions(subscriptionId: string): Promise<Region[]>;
  listSizes(subscriptionId: string, region: string): Promise<VmSize[]>;
}

/** What a new session VM needs. */
export interface SessionVmSpec {
  account: AccountSettings;
  /** 8 lowercase letters and digits; every resource is named from it. */
  sessionId: string;
  vmSize: string;
  /** The session's login key (OpenSSH public key line). */
  sessionPublicKey: string;
  /** The cloud-init custom data (src/core/vm/custom-data.ts), as text. */
  customData: string;
}

/**
 * `stopped`: deallocated, so its compute is no longer billed (AC-14); `stopping`: on its way
 * there. `off`: shut down, or shutting down, but still allocated, as when its OS shut down or
 * `az vm stop` stopped it: Azure still bills its compute.
 */
export type VmPowerState = "running" | "starting" | "stopping" | "stopped" | "off" | "unknown";

export interface SessionVm {
  sessionId: string;
  name: string;
  resourceGroup: string;
  publicIp: string | null;
  /** 22 unless set: a fake VM listens on another port. */
  sshPort?: number;
  powerState: VmPowerState;
}

export type PrepareResult = { ok: true } | { ok: false; reason: "forbidden"; adminCommand: string };

/** Everything the session manager asks of a cloud. */
export interface CloudProvider extends AccountProvider {
  /** The region's network, the SSH rule for this IP, and the self-stop role. Safe to run again. */
  prepareAccount(account: AccountSettings, ip: string): Promise<PrepareResult>;
  /** Points the SSH rule at the computer's new IP. */
  allowSshFrom(account: AccountSettings, ip: string): Promise<void>;
  createSessionVm(spec: SessionVmSpec): Promise<SessionVm>;
  /**
   * The session's VM, by its name in this installation's resource group, whichever sign-in made
   * it: only the list checks the owner. So a change of sign-in never hides a session the app has
   * a record of. Start and delete find it the same way.
   */
  getSessionVm(account: AccountSettings, sessionId: string): Promise<SessionVm | undefined>;
  /** This installation's sessions for this owner, by tag. */
  listSessionVms(account: AccountSettings): Promise<SessionVm[]>;
  startSessionVm(account: AccountSettings, sessionId: string): Promise<SessionVm>;
  /** The VM and everything created for it. "Not found" is success. */
  deleteSessionVm(account: AccountSettings, sessionId: string): Promise<void>;
}
