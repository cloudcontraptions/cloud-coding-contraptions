import { describe, expect, it } from "vitest";
import {
  canTransition,
  failedAt,
  InvalidTransitionError,
  STEPS,
  transition,
} from "./state-machine";
import type { SessionState } from "./types";

describe("session state machine", () => {
  it("allows the lifecycle in docs/design.md", () => {
    const allowed: [SessionState, SessionState][] = [
      ["creating", "preparing"],
      ["preparing", "running"],
      ["running", "stopped"],
      ["stopped", "running"],
      ["running", "closing"],
      ["stopped", "closing"],
      ["closing", "running"],
      ["closing", "deleting"],
      ["creating", "failed"],
      ["preparing", "failed"],
      ["failed", "deleting"],
    ];
    for (const [from, to] of allowed) expect(canTransition(from, to), `${from} → ${to}`).toBe(true);
  });

  it("refuses everything else", () => {
    const refused: [SessionState, SessionState][] = [
      ["creating", "running"],
      ["running", "failed"],
      ["running", "creating"],
      ["deleting", "running"],
      ["failed", "running"],
      ["stopped", "preparing"],
    ];
    for (const [from, to] of refused)
      expect(canTransition(from, to), `${from} → ${to}`).toBe(false);
    expect(() => transition("deleting", "running")).toThrow(InvalidTransitionError);
    expect(transition("creating", "preparing")).toBe("preparing");
  });

  // Spec 0001 AC-4: the steps a new session's tab shows, in order
  it("has the four steps in order", () => {
    expect(STEPS).toEqual(["create-vm", "install-tools", "clone", "start-claude"]);
  });

  // Spec 0001 AC-15: any step's failure goes to Failed with the step and reason
  it("fails from every step with the step and reason", () => {
    for (const step of STEPS) {
      const state: SessionState = step === "create-vm" ? "creating" : "preparing";
      expect(failedAt(state, step, "no quota")).toEqual({
        state: "failed",
        step,
        error: "no quota",
      });
    }
    expect(() => failedAt("running", "clone", "x")).toThrow(InvalidTransitionError);
  });
});
