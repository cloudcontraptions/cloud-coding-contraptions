import { describe, expect, it } from "vitest";
import {
  IDLE_MINUTES_DEFAULT,
  defaultSettings,
  validateSessionEnv,
  validateSettings,
} from "./settings";

const SUB = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("settings", () => {
  // Spec 0001 AC-14: the idle limit is 2 hours unless changed in Settings
  it("defaults the idle limit to 2 hours", () => {
    expect(IDLE_MINUTES_DEFAULT).toBe(120);
    expect(defaultSettings.idleMinutes).toBe(120);
  });

  // Spec 0001 AC-14: the idle limit can be changed in Settings, within sensible bounds
  it("accepts an idle limit from 10 minutes to 24 hours", () => {
    expect(validateSettings({ idleMinutes: 10 }).ok).toBe(true);
    expect(validateSettings({ idleMinutes: 1440 }).ok).toBe(true);
    const low = validateSettings({ idleMinutes: 5 });
    expect(low.ok).toBe(false);
    if (!low.ok) expect(low.errors.idleMinutes).toBeTruthy();
    expect(validateSettings({ idleMinutes: 1441 }).ok).toBe(false);
    expect(validateSettings({ idleMinutes: 30.5 }).ok).toBe(false);
  });

  // Spec 0001 AC-1: Settings keep the chosen subscription, region and default VM size
  it("keeps a subscription, region and VM size", () => {
    const result = validateSettings({
      subscriptionId: SUB,
      region: "eastus",
      vmSize: "Standard_D8as_v5",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.settings).toMatchObject({
        subscriptionId: SUB,
        region: "eastus",
        vmSize: "Standard_D8as_v5",
        idleMinutes: 120,
        githubAuth: "token",
      });
    }
  });

  it("refuses malformed subscription, region and size values", () => {
    const bad = validateSettings({
      subscriptionId: "not-a-guid",
      region: "East US",
      vmSize: "D8;rm",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(Object.keys(bad.errors).sort()).toEqual(["region", "subscriptionId", "vmSize"]);
  });

  // Spec 0002 AC-1: the choice is stored only once made, so an older profile is told apart
  it("keeps how Claude Code signs in, with no default", () => {
    expect(defaultSettings.claudeAuth).toBeUndefined();
    for (const claudeAuth of ["subscription", "api-key"]) {
      const result = validateSettings({ claudeAuth });
      expect(result.ok && result.settings.claudeAuth).toBe(claudeAuth);
    }
    expect(validateSettings({ claudeAuth: "oauth-token" }).ok).toBe(false);
  });

  // Spec 0001 AC-18: session environment variables need valid names and bounded values
  it("validates session environment variable names and values", () => {
    expect(validateSessionEnv({ FOO_BAR: "1", _x9: "two" }).ok).toBe(true);
    for (const name of ["1ABC", "A-B", "", "A B", "Ä"]) {
      expect(validateSessionEnv({ [name]: "v" }).ok, name).toBe(false);
    }
    expect(validateSessionEnv({ BIG: "x".repeat(32 * 1024 + 1) }).ok).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`V${i}`, "x"]));
    expect(validateSessionEnv(many).ok).toBe(false);
  });
});
