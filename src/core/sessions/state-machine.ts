import type { SessionState, SessionStep } from "./types";

/** The steps a new session's tab shows (AC-4). The first is `creating`; the rest `preparing`. */
export const STEPS: readonly SessionStep[] = [
  "create-vm",
  "install-tools",
  "clone",
  "start-claude",
];

/**
 * The session lifecycle (docs/design.md, "Session lifecycle"). "Detached" isn't a state: it's a
 * running session no window is attached to.
 */
const TRANSITIONS: Record<SessionState, readonly SessionState[]> = {
  creating: ["preparing", "failed", "deleting"],
  preparing: ["running", "failed", "deleting"],
  running: ["stopped", "closing", "deleting"],
  stopped: ["running", "closing", "deleting"],
  // A push that fails, or "Keep running", goes back to running.
  closing: ["running", "deleting"],
  failed: ["deleting"],
  deleting: [],
};

export class InvalidTransitionError extends Error {
  constructor(from: SessionState, to: SessionState) {
    super(`A session can't go from ${from} to ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function canTransition(from: SessionState, to: SessionState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function transition(from: SessionState, to: SessionState): SessionState {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
  return to;
}

/** A start that failed: the step it failed at and why (AC-15). */
export function failedAt(
  from: SessionState,
  step: SessionStep,
  error: string,
): { state: "failed"; step: SessionStep; error: string } {
  return { state: transition(from, "failed") as "failed", step, error };
}
