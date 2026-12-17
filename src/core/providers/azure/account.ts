import type { ResourceSku } from "@azure/arm-compute";
import type { Region, SignInStatus, Subscription, VmSize } from "../provider";
import type { AccountClients } from "./clients";

export const ARM_SCOPE = "https://management.azure.com/.default";

/** The size Settings suggests: 8 vCPUs, 32 GB, AMD, no local disk. */
export const SUGGESTED_SIZE = "Standard_D8as_v5";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z0-9]+$/;

export function checkSubscriptionId(id: string): void {
  if (!GUID.test(id)) throw new Error("Invalid subscription ID");
}

export function checkRegion(region: string): void {
  if (!REGION.test(region)) throw new Error("Invalid region name");
}

/** The claims of a JWT, without checking its signature: it's our own token, from the Azure CLI. */
function claims(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

const INSTALL_HELP =
  "Install the Azure CLI (https://aka.ms/azure-cli), then run `az login` in a terminal and try again.";
const LOGIN_HELP = "Run `az login` in a terminal, then try again.";

/** Signed in when the Azure CLI gives a token; the identity comes from the token's claims. */
export async function checkSignIn(clients: AccountClients): Promise<SignInStatus> {
  let token: string;
  try {
    token = await clients.getToken(ARM_SCOPE);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/could not be found|not installed|ENOENT/i.test(message)) {
      return { signedIn: false, reason: "not-installed", help: INSTALL_HELP };
    }
    if (/az login/i.test(message)) {
      return { signedIn: false, reason: "not-signed-in", help: LOGIN_HELP };
    }
    const firstLine = message.split("\n")[0]!.slice(0, 300);
    return {
      signedIn: false,
      reason: "unavailable",
      help: `The Azure CLI couldn't give a token: ${firstLine}. Check that \`az login\` works in a terminal.`,
    };
  }
  const c = claims(token);
  const objectId = str(c.oid);
  const tenantId = str(c.tid);
  if (!objectId || !tenantId) {
    return {
      signedIn: false,
      reason: "unavailable",
      help: `The Azure CLI's token has no user identity. ${LOGIN_HELP}`,
    };
  }
  const displayName =
    str(c.upn) ?? str(c.unique_name) ?? str(c.preferred_username) ?? str(c.name) ?? objectId;
  return { signedIn: true, account: { objectId, tenantId, displayName } };
}

export async function listSubscriptions(clients: AccountClients): Promise<Subscription[]> {
  const all = await clients.listSubscriptions();
  return all
    .filter((s) => s.subscriptionId && (s.state === "Enabled" || s.state === "Warned"))
    .map((s) => ({
      id: s.subscriptionId!,
      name: s.displayName ?? s.subscriptionId!,
      tenantId: s.tenantId ?? "",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function listRegions(
  clients: AccountClients,
  subscriptionId: string,
): Promise<Region[]> {
  checkSubscriptionId(subscriptionId);
  const locations = await clients.listLocations(subscriptionId);
  return locations
    .filter((l) => l.name && l.metadata?.regionType === "Physical")
    .map((l) => ({ name: l.name!, displayName: l.displayName ?? l.name! }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function capability(sku: ResourceSku, name: string): string | undefined {
  return sku.capabilities?.find((c) => c.name === name)?.value;
}

/** A size a session VM can use: Gen 2 (Trusted Launch), x64, Premium SSD, and offered here. */
function usable(sku: ResourceSku, region: string): boolean {
  const here = (list?: string[]) => (list ?? []).some((l) => l.toLowerCase() === region);
  if (sku.resourceType !== "virtualMachines" || !sku.name || !here(sku.locations)) return false;
  const blocked = (sku.restrictions ?? []).some(
    (r) => r.type === "Location" && (here(r.values) || here(r.restrictionInfo?.locations)),
  );
  if (blocked) return false;
  if (!(capability(sku, "HyperVGenerations") ?? "").split(",").includes("V2")) return false;
  if ((capability(sku, "CpuArchitectureType") ?? "x64") !== "x64") return false;
  if (capability(sku, "PremiumIO") !== "True") return false;
  if (capability(sku, "TrustedLaunchDisabled") === "True") return false;
  return true;
}

/** Sizes the subscription can use in the region, smallest first, with one suggested. */
export async function listSizes(
  clients: AccountClients,
  subscriptionId: string,
  region: string,
): Promise<VmSize[]> {
  checkSubscriptionId(subscriptionId);
  checkRegion(region);
  const skus = await clients.listVmSkus(subscriptionId, region);
  const sizes = skus
    .filter((sku) => usable(sku, region))
    .map((sku) => ({
      name: sku.name!,
      vcpus: Number(capability(sku, "vCPUs")),
      memoryGb: Number(capability(sku, "MemoryGB")),
      suggested: false,
    }))
    .filter((s) => s.vcpus > 0 && s.memoryGb > 0)
    .sort((a, b) => a.vcpus - b.vcpus || a.memoryGb - b.memoryGb || a.name.localeCompare(b.name));
  const suggested =
    sizes.find((s) => s.name === SUGGESTED_SIZE) ??
    sizes.find((s) => s.vcpus === 8 && s.memoryGb === 32);
  if (suggested) suggested.suggested = true;
  return sizes;
}
