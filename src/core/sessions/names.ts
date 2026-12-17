import { createHash } from "node:crypto";
import { randomId } from "../random";

/** A new session's ID: 8 lowercase letters and digits. Azure resource names are built from it. */
export function newSessionId(): string {
  return randomId(8);
}

/** The session's name: the repo's name and the ID's first 4 characters, e.g. "cc-app-files-k7p2". */
export function sessionName(repo: string, sessionId: string): string {
  const repoName = repo.split("/").pop() ?? "";
  const slug =
    repoName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "session";
  return `${slug}-${sessionId.slice(0, 4)}`;
}

/** Where a closing session's current work is pushed. */
export function wipBranch(name: string): string {
  return `wip/${name}`;
}

/** Where another local branch's unpushed commits are pushed. */
export function wipBranchFor(name: string, branch: string): string {
  return `wip/${name}--${branch}`;
}

export interface AzureNames {
  vm: string;
  computerName: string;
  nic: string;
  publicIp: string;
  osDisk: string;
}

/** Every per-session Azure resource is named from the session ID, so a leftover can be found. */
export function azureNames(sessionId: string): AzureNames {
  const base = `ccc-${sessionId}`;
  return {
    vm: base,
    computerName: base,
    nic: `${base}-nic`,
    publicIp: `${base}-ip`,
    osDisk: `${base}-osdisk`,
  };
}

/** One resource group per installation of the app per region. */
export function resourceGroupName(installId: string, region: string): string {
  return `ccc-${installId}-${region}`;
}

/**
 * The name (a GUID) of the role assignment that lets a session's VM stop itself. Derived from the
 * installation and session, so cleanup can find it without listing.
 */
export function roleAssignmentName(installId: string, sessionId: string): string {
  return derivedGuid(`ccc-session-stop:${installId}:${sessionId}`);
}

/** A GUID made from a seed: the same seed always gives the same GUID. */
export function derivedGuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  // Version 8 (custom) and the RFC 9562 variant, so it's a well-formed GUID.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const TAG_SESSION = "ccc-session";
export const TAG_OWNER = "ccc-owner";
export const TAG_INSTALL = "ccc-install";

/** The tags on every resource a session creates. */
export function sessionTags(ids: {
  sessionId: string;
  ownerId: string;
  installId: string;
}): Record<string, string> {
  return {
    [TAG_SESSION]: ids.sessionId,
    [TAG_OWNER]: ids.ownerId,
    [TAG_INSTALL]: ids.installId,
  };
}
