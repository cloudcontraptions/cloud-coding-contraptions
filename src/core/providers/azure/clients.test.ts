import { describe, expect, it } from "vitest";
import { isNotFound } from "./clients";
import { httpError } from "./fake-clients";

describe("isNotFound", () => {
  it("is true for a resource, resource group or role assignment that isn't there", () => {
    for (const code of [
      "ResourceNotFound",
      "ResourceGroupNotFound",
      "RoleAssignmentNotFound",
      "",
    ]) {
      expect(isNotFound(httpError(404, code)), code).toBe(true);
    }
  });

  // Spec 0001 AC-12: a subscription the sign-in can't see may still hold running VMs
  it("is false for a subscription Azure can't find for this sign-in", () => {
    expect(isNotFound(httpError(404, "SubscriptionNotFound"))).toBe(false);
  });

  it("is false for other errors", () => {
    expect(isNotFound(httpError(403, "AuthorizationFailed"))).toBe(false);
    expect(isNotFound(new Error("offline"))).toBe(false);
  });
});
