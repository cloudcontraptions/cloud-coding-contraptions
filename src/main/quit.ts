import type { SessionSummary } from "../shared/ipc";

/** The sessions whose VMs keep running, and costing money, after the app quits (AC-17). */
export interface QuitCount {
  /** Running sessions, and sessions being closed: they keep running, and reopen next time. */
  running: number;
  /**
   * Sessions still starting or being deleted, and failed ones whose VM is still there. Starting
   * and deleting stop with the app, and the app's next start deletes their VMs.
   */
  unfinished: number;
  /**
   * The names of running orphan tabs: VMs this computer has no record of. They keep running until
   * their tabs are closed.
   */
  orphans: string[];
  /**
   * Stopped sessions whose VM is shut down but still allocated: Azure bills them until they're
   * resumed or closed (T41).
   */
  allocated: number;
}

export function quitCount(sessions: SessionSummary[]): QuitCount {
  const mine = sessions.filter((s) => !s.orphan);
  const count = (states: SessionSummary["state"][]) =>
    mine.filter((s) => states.includes(s.state)).length;
  return {
    running: count(["running", "closing"]),
    unfinished:
      count(["creating", "preparing", "deleting"]) +
      mine.filter((s) => s.state === "failed" && s.leftover).length,
    orphans: sessions
      .filter((s) => s.orphan && (s.state === "running" || s.stillBilled))
      .map((s) => s.name),
    allocated: mine.filter((s) => s.state === "stopped" && s.stillBilled).length,
  };
}

/** How many sessions the quit question is about. */
export function quitTotal(count: QuitCount): number {
  return count.running + count.unfinished + count.orphans.length + count.allocated;
}

export interface QuitGuardDeps {
  count(): QuitCount;
  /** Shows the question in the window. Returns false when there's no window to ask in. */
  ask(count: QuitCount): boolean | void;
  quit(): void;
}

/**
 * Holds a quit while sessions have VMs running, until the Developer answers "Quit" or "Cancel" (AC-17).
 * The sessions keep running either way, and reopen next time.
 */
export class QuitGuard {
  private allowed = false;
  private asking = false;

  constructor(private readonly deps: QuitGuardDeps) {}

  /** Called when the app is about to quit or its window to close. False holds it. */
  beforeQuit(): boolean {
    if (this.allowed) return true;
    const count = this.deps.count();
    if (quitTotal(count) === 0) return (this.allowed = true);
    if (this.asking) return false;
    if (this.deps.ask(count) === false) return (this.allowed = true);
    this.asking = true;
    return false;
  }

  answer(quit: boolean): void {
    if (!this.asking) return;
    this.asking = false;
    if (!quit) return;
    this.allowed = true;
    this.deps.quit();
  }
}
