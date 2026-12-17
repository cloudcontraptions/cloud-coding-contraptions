import { AuthorizationManagementClient } from "@azure/arm-authorization";
import { ComputeManagementClient } from "@azure/arm-compute";
import { NetworkManagementClient, type EffectiveNetworkSecurityRule } from "@azure/arm-network";
import { ResourceManagementClient } from "@azure/arm-resources";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ssh2 from "ssh2";
import { expect } from "vitest";
import { getIdentity, type GitHubIdentity } from "../../src/core/github/github";
import { createLog } from "../../src/core/log";
import { PublicIpLookup } from "../../src/core/net/public-ip";
import { AzureProvider } from "../../src/core/providers/azure/azure-provider";
import {
  azureCliCredential,
  collect,
  createVmClients,
} from "../../src/core/providers/azure/clients";
import { NSG, SSH_RULE } from "../../src/core/providers/azure/network";
import type { AccountSettings } from "../../src/core/providers/provider";
import { MemorySecrets } from "../../src/core/secrets/memory";
import { SECRET_NAMES } from "../../src/core/secrets/secret-store";
import {
  azureNames,
  resourceGroupName,
  TAG_INSTALL,
  TAG_SESSION,
} from "../../src/core/sessions/names";
import { SessionManager, type SessionSummary } from "../../src/core/sessions/session-manager";
import type { SessionState } from "../../src/core/sessions/types";
import { connectSsh, type SshConnection } from "../../src/core/ssh/connection";
import { publicKeyBlob } from "../../src/core/ssh/keys";
import { openDb, type Db } from "../../src/core/store/db";
import { getSession } from "../../src/core/store/sessions";
import { getInstallationId, loadSettings, saveSettings } from "../../src/core/store/settings";
import type { Settings } from "../../src/core/settings/settings";
import { SUGGESTED_SIZE } from "../../src/core/providers/azure/account";
import { VM_USER } from "../../src/core/vm/custom-data";
import { removeTree } from "../support/remove-tree";

/** The region the live test uses: the plan's cost figures are for East US. */
export const REGION = "eastus";
/** A documentation address (RFC 5737): never a real client. */
export const DOC_IP = "198.51.100.7";

export interface LiveConfig {
  subscriptionId: string;
  anthropicApiKey: string;
  githubToken: string;
  /** A scratch repo, owner/name, that the token can push to. */
  repo: string;
}

/** The live test's settings, or undefined when any is missing (the test then skips). */
export function liveConfig(): LiveConfig | undefined {
  const {
    CCC_LIVE_AZURE_SUBSCRIPTION: subscriptionId,
    CCC_LIVE_ANTHROPIC_API_KEY: anthropicApiKey,
    CCC_LIVE_GITHUB_TOKEN: githubToken,
    CCC_LIVE_GITHUB_REPO: repo,
  } = process.env;
  if (!subscriptionId || !anthropicApiKey || !githubToken || !repo) return undefined;
  return { subscriptionId, anthropicApiKey, githubToken, repo };
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI = new RegExp(
  [
    `${ESC}\\[[0-?]*[ -/]*[@-~]`,
    `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`,
    `${ESC}[()][A-Za-z0-9]`,
    `${ESC}[=>78]`,
  ].join("|"),
  "g",
);

const CURSOR_FORWARD = new RegExp(`${ESC}\\[(\\d*)C`, "g");

/**
 * What a terminal showed, without its escape sequences. Claude Code draws some spaces as
 * cursor-forward moves, which become spaces here, so "Claude Code" reads as it shows.
 */
export function plainText(raw: string): string {
  return raw
    .replace(CURSOR_FORWARD, (_, n: string) => " ".repeat(Math.min(Number(n || "1"), 500)))
    .replace(ANSI, "");
}

/**
 * Fails, with the screen, when Claude Code waits on a question instead of its prompt: typed keys
 * would answer it. The first live run typed into the folder-trust prompt, which ended Claude Code,
 * and the app then closed the session.
 */
export function expectNoQuestion(screen: Screen): void {
  const text = screen.text();
  expect(text, "Claude Code asked whether to trust the repo's folder").not.toMatch(
    /trust this folder/i,
  );
  expect(text, "Claude Code is waiting on a question").not.toMatch(/enter to confirm/i);
}

export interface Screen {
  raw: string;
  text(): string;
}

export interface LiveEnv {
  config: LiveConfig;
  dir: string;
  db: Db;
  provider: AzureProvider;
  manager: SessionManager;
  identity: GitHubIdentity;
  events: SessionSummary[];
  logLines: string[];
  /** When set, the computer's public IP as the app sees it. */
  ip: { override: string | undefined };
  account: AccountSettings;
  resourceGroup: string;
  azure: {
    compute: ComputeManagementClient;
    network: NetworkManagementClient;
    authorization: AuthorizationManagementClient;
    resources: ResourceManagementClient;
  };
  /** The computer's real public IP. */
  realIp(): Promise<string>;
  /** Changes Settings, as the dialog would. */
  setSettings(patch: Partial<Settings>): void;
  /** Opens a session and remembers it, so cleanup deletes it whatever happens. */
  open(repo: string): Promise<string>;
  /** Shuts the manager down and starts another on the same data: the app restarting. */
  restart(): Promise<void>;
  waitFor(id: string, states: SessionState[], timeoutMs: number): Promise<SessionSummary>;
  waitForGone(id: string, timeoutMs: number): Promise<void>;
  attach(id: string): Promise<Screen>;
  /** Types into Claude Code like a person: the text, then Enter on its own. */
  type(id: string, text: string): Promise<void>;
  /** A new SSH connection to the session's VM, as the app makes them. */
  shell(id: string): Promise<SshConnection>;
  hostKey(id: string): string;
  publicIp(id: string): string;
  vm(id: string): Promise<{ id: string; privateIp: string; principalId: string }>;
  /** Azure's power state code, such as "PowerState/deallocated". */
  powerState(id: string): Promise<string | undefined>;
  /** Resources in the resource group tagged with the session. */
  tagged(id: string): Promise<string[]>;
  /** Role assignments anywhere in the subscription for an identity. */
  roleAssignments(principalId: string): Promise<string[]>;
  /** Whether Azure lets TCP to port 22 of the session's VM in from an address. */
  sshFlow(id: string, from: string): Promise<"Allow" | "Deny">;
  /** The SSH rule's source. */
  sshRuleSource(): Promise<string | undefined>;
  cleanup(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function agentBundle(): string {
  const path = join(import.meta.dirname, "../../out/agent/ccc-agent.mjs");
  if (!existsSync(path)) throw new Error(`No agent bundle at ${path}: run pnpm build first.`);
  return readFileSync(path, "utf8");
}

export async function makeLiveEnv(config: LiveConfig): Promise<LiveEnv> {
  const dir = mkdtempSync(join(tmpdir(), "ccc-live-"));
  const db = openDb(join(dir, "ccc.sqlite"));
  saveSettings(db, {
    subscriptionId: config.subscriptionId,
    region: REGION,
    vmSize: SUGGESTED_SIZE,
    idleMinutes: 120,
    githubAuth: "token",
  });
  const secrets = new MemorySecrets();
  secrets.set(SECRET_NAMES.anthropicApiKey, config.anthropicApiKey);
  secrets.set(SECRET_NAMES.githubToken, config.githubToken);

  const provider = new AzureProvider();
  const signIn = await provider.checkSignIn();
  if (!signIn.signedIn) throw new Error(`The Azure CLI isn't signed in: ${signIn.help}`);
  const identity = await getIdentity(config.githubToken);
  const account: AccountSettings = {
    subscriptionId: config.subscriptionId,
    region: REGION,
    installId: getInstallationId(db),
    ownerId: signIn.account.objectId,
  };
  const rg = resourceGroupName(account.installId, REGION);
  const credential = azureCliCredential();
  const azure = {
    compute: new ComputeManagementClient(credential, config.subscriptionId),
    network: new NetworkManagementClient(credential, config.subscriptionId),
    authorization: new AuthorizationManagementClient(credential, config.subscriptionId),
    resources: new ResourceManagementClient(credential, config.subscriptionId),
  };
  const vmClients = createVmClients(credential, config.subscriptionId);
  const lookup = new PublicIpLookup();
  const agent = agentBundle();
  const created = new Set<string>();

  const newManager = () => {
    const manager = new SessionManager({
      db,
      secrets,
      provider,
      log: createLog((line) => env.logLines.push(line)),
      publicIp: {
        get: (options) =>
          env.ip.override !== undefined ? Promise.resolve(env.ip.override) : lookup.get(options),
      },
      github: {
        identity: (token) => getIdentity(token),
        // Settings say "a token": the live test never asks gh.
        cliToken: async () => ({ ok: false, reason: "not-installed", help: "Not used" }),
      },
      agent,
      transcriptsDir: join(dir, "transcripts"),
    });
    manager.onChanged((s) => env.events.push(s));
    return manager;
  };

  const env: LiveEnv = {
    config,
    dir,
    db,
    provider,
    manager: undefined as unknown as SessionManager,
    identity,
    events: [],
    logLines: [],
    ip: { override: undefined },
    account,
    resourceGroup: rg,
    azure,
    realIp: () => lookup.get({ fresh: true }),
    setSettings(patch) {
      saveSettings(db, { ...loadSettings(db), ...patch });
    },
    async open(repo) {
      const { sessionId } = await env.manager.open(repo);
      created.add(sessionId);
      return sessionId;
    },
    async restart() {
      await env.manager.shutdown();
      env.manager = newManager();
      await env.manager.start();
    },
    async waitFor(id, states, timeoutMs) {
      await expect
        .poll(() => env.manager.get(id)?.state, { timeout: timeoutMs, interval: 5_000 })
        .toSatisfy((s) => states.includes(s as SessionState));
      return env.manager.get(id)!;
    },
    async waitForGone(id, timeoutMs) {
      await expect
        .poll(() => env.manager.get(id), { timeout: timeoutMs, interval: 5_000 })
        .toBeUndefined();
    },
    async attach(id) {
      const screen: Screen = { raw: "", text: () => plainText(screen.raw) };
      await env.manager.attach(id, { cols: 120, rows: 40 }, (data) => (screen.raw += data));
      return screen;
    },
    async type(id, text) {
      for (const ch of text) {
        env.manager.input(id, ch);
        await sleep(15);
      }
      await sleep(500);
      env.manager.input(id, "\r");
    },
    shell(id) {
      const privateKey = secrets.get(`session-key-${id}`);
      if (!privateKey) throw new Error(`No session key for ${id}`);
      return connectSsh({
        host: env.publicIp(id),
        username: VM_USER,
        privateKey,
        hostKey: env.hostKey(id),
      });
    },
    hostKey: (id) => getSession(db, id)!.hostKeyPublic,
    publicIp(id) {
      const ip = getSession(db, id)?.publicIp;
      if (!ip) throw new Error(`Session ${id} has no public IP`);
      return ip;
    },
    async vm(id) {
      const names = azureNames(id);
      const vm = await azure.compute.virtualMachines.get(rg, names.vm);
      const nic = await azure.network.networkInterfaces.get(rg, names.nic);
      return {
        id: vm.id!,
        privateIp: nic.ipConfigurations![0]!.privateIPAddress!,
        principalId: vm.identity!.principalId!,
      };
    },
    async powerState(id) {
      const view = await azure.compute.virtualMachines.instanceView(rg, azureNames(id).vm);
      return view.statuses?.find((s) => s.code?.startsWith("PowerState/"))?.code;
    },
    async tagged(id) {
      const found = await vmClients.listTagged(rg, TAG_SESSION, id);
      return found.map((r) => r.id);
    },
    async roleAssignments(principalId) {
      const found = await collect(
        azure.authorization.roleAssignments.listForSubscription({
          filter: `principalId eq '${principalId}'`,
        }),
      );
      return found.map((a) => a.id!);
    },
    async sshFlow(id, from) {
      const vm = await env.vm(id);
      const watchers = await collect(azure.network.networkWatchers.listAll());
      const watcher = watchers.find((w) => w.location?.toLowerCase() === REGION);
      if (watcher?.id && watcher.name) {
        const result = await azure.network.networkWatchers.verifyIPFlow(
          watcher.id.split("/")[4]!,
          watcher.name,
          {
            targetResourceId: vm.id,
            direction: "Inbound",
            protocol: "TCP",
            localPort: "22",
            remotePort: "50000",
            localIPAddress: vm.privateIp,
            remoteIPAddress: from,
          },
        );
        return result.access === "Allow" ? "Allow" : "Deny";
      }
      // Network Watcher is off in this region: work it out from the effective rules.
      const groups = await azure.network.networkInterfaces.listEffectiveNetworkSecurityGroups(
        rg,
        azureNames(id).nic,
      );
      const allowed = groups.value.every((group) => {
        const rule = (group.effectiveSecurityRules ?? [])
          .filter((r) => r.direction === "Inbound")
          .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
          .find((r) => ruleMatches(r, from, vm.privateIp, 22));
        return rule?.access === "Allow";
      });
      return allowed ? "Allow" : "Deny";
    },
    async sshRuleSource() {
      const rule = await azure.network.securityRules.get(rg, NSG, SSH_RULE);
      return rule.sourceAddressPrefix;
    },
    async cleanup() {
      await env.manager.shutdown().catch(() => undefined);
      // Whatever a check left: every session's resources, then the test's own resource group.
      for (const id of created) {
        await provider.deleteSessionVm(account, id).catch((err: unknown) => {
          console.error(`Deleting session ${id} failed:`, err);
        });
      }
      try {
        const group = await azure.resources.resourceGroups.get(rg);
        // Only the group this run made: named for, and tagged with, its new installation.
        if (group.tags?.[TAG_INSTALL] === account.installId) {
          await azure.resources.resourceGroups.delete(rg);
        }
      } catch (err) {
        if ((err as { statusCode?: number }).statusCode !== 404) {
          console.error(`Deleting resource group ${rg} failed:`, err);
        }
      }
      db.close();
      removeTree(dir);
    },
  };
  env.manager = newManager();
  await env.manager.start();
  return env;
}

function ipToNumber(ip: string): number {
  return ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
}

function cidrContains(cidr: string, ip: string): boolean {
  const [base, bits] = cidr.split("/");
  if (!base || !/^\d+\.\d+\.\d+\.\d+$/.test(base)) return false;
  const size = bits === undefined ? 32 : Number(bits);
  const mask = size === 0 ? 0 : (0xffffffff << (32 - size)) >>> 0;
  return (ipToNumber(base) & mask) >>> 0 === (ipToNumber(ip) & mask) >>> 0;
}

function prefixesMatch(prefixes: string[], ip: string): boolean {
  return prefixes.some((p) => p === "*" || p === "Internet" || cidrContains(p, ip));
}

function portsMatch(ranges: string[], port: number): boolean {
  return ranges.some((r) => {
    if (r === "*") return true;
    const [low, high] = r.split("-").map(Number);
    return port >= low! && port <= (high ?? low!);
  });
}

/** Whether an effective rule applies to TCP from `from` to `to`:`port`. */
function ruleMatches(rule: EffectiveNetworkSecurityRule, from: string, to: string, port: number) {
  const sources = rule.expandedSourceAddressPrefix?.length
    ? rule.expandedSourceAddressPrefix
    : [rule.sourceAddressPrefix, ...(rule.sourceAddressPrefixes ?? [])].filter(
        (p): p is string => !!p,
      );
  const destinations = rule.expandedDestinationAddressPrefix?.length
    ? rule.expandedDestinationAddressPrefix
    : [rule.destinationAddressPrefix, ...(rule.destinationAddressPrefixes ?? [])].filter(
        (p): p is string => !!p,
      );
  const ports = [rule.destinationPortRange, ...(rule.destinationPortRanges ?? [])].filter(
    (p): p is string => !!p,
  );
  return (
    (rule.protocol === "All" || rule.protocol === "Tcp") &&
    prefixesMatch(sources, from) &&
    (destinations.includes("VirtualNetwork") || prefixesMatch(destinations, to)) &&
    portsMatch(ports, port)
  );
}

/** Tries to sign in to the VM some other way than the session key. */
export function tryLogin(
  host: string,
  hostKey: string,
  auth: { password: string } | { privateKey: string },
): Promise<"accepted" | "refused"> {
  const expected = publicKeyBlob(hostKey);
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    client.once("ready", () => {
      client.end();
      resolve("accepted");
    });
    client.once("error", (err: Error & { level?: string }) => {
      if (err.level === "client-authentication") resolve("refused");
      else reject(err);
    });
    client.connect({
      host,
      port: 22,
      username: VM_USER,
      readyTimeout: 20_000,
      hostVerifier: (key: Buffer) => key.equals(expected),
      ...("password" in auth
        ? { password: auth.password, tryKeyboard: true }
        : { privateKey: auth.privateKey }),
    });
  });
}

/** GitHub's REST API with the live test's token. */
export async function github(
  config: LiveConfig,
  method: "GET" | "DELETE",
  path: string,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.githubToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "cloud-coding-contraptions-live-test",
    },
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as unknown) : null };
}
