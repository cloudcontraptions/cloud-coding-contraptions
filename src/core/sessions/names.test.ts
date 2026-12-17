import { describe, expect, it } from "vitest";
import {
  azureNames,
  newSessionId,
  resourceGroupName,
  roleAssignmentName,
  sessionName,
  sessionTags,
  wipBranch,
  wipBranchFor,
} from "./names";

describe("session names", () => {
  it("makes 8-character IDs of lowercase letters and digits", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newSessionId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{8}$/);
  });

  // Spec 0001 AC-4: the tab is titled with the repo's name and a short random suffix
  it("names a session after its repo, with a 4-character suffix", () => {
    expect(sessionName("cloudcontraptions/cc-app-files", "k7p2x9qa")).toBe("cc-app-files-k7p2");
    expect(sessionName("Owner/My_Repo.JS", "abcd1234")).toBe("my-repo-js-abcd");
    expect(sessionName("o/---", "abcd1234")).toBe("session-abcd");
    expect(sessionName(`o/${"x".repeat(80)}`, "abcd1234")).toMatch(/^x{40}-abcd$/);
    expect(sessionName("o/r", "abcd1234")).toMatch(/^[a-z0-9-]+$/);
  });

  // Spec 0001 AC-10: work is pushed to wip/<session name>
  it("names the wip branches", () => {
    expect(wipBranch("cc-app-files-k7p2")).toBe("wip/cc-app-files-k7p2");
    expect(wipBranchFor("cc-app-files-k7p2", "feature/upload")).toBe(
      "wip/cc-app-files-k7p2--feature/upload",
    );
  });

  it("names the Azure resources from the session ID", () => {
    expect(azureNames("k7p2x9qa")).toEqual({
      vm: "ccc-k7p2x9qa",
      computerName: "ccc-k7p2x9qa",
      nic: "ccc-k7p2x9qa-nic",
      publicIp: "ccc-k7p2x9qa-ip",
      osDisk: "ccc-k7p2x9qa-osdisk",
    });
  });

  it("derives the same role assignment GUID for the same session, and different ones otherwise", () => {
    const a = roleAssignmentName("ab12cd34", "k7p2x9qa");
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(roleAssignmentName("ab12cd34", "k7p2x9qa")).toBe(a);
    expect(roleAssignmentName("ab12cd34", "m3n4b5v6")).not.toBe(a);
    expect(roleAssignmentName("zz99yy88", "k7p2x9qa")).not.toBe(a);
  });

  it("names the resource group after the installation and region", () => {
    expect(resourceGroupName("ab12cd34", "eastus")).toBe("ccc-ab12cd34-eastus");
  });

  it("tags resources with the session, owner and installation", () => {
    expect(sessionTags({ sessionId: "k7p2x9qa", ownerId: "oid-1", installId: "ab12cd34" })).toEqual(
      {
        "ccc-session": "k7p2x9qa",
        "ccc-owner": "oid-1",
        "ccc-install": "ab12cd34",
      },
    );
  });
});
