import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../shared/ipc";
import { QuitGuard, quitCount, type QuitCount } from "./quit";

const session = (
  state: SessionSummary["state"],
  orphan = false,
  leftover = false,
  name = "r-k7p2",
): SessionSummary => ({
  id: "k7p2x9qa",
  name,
  repo: "o/r",
  state,
  step: null,
  error: null,
  // Updated: a summary counts its errors, so a dismissed one shows again (T45).
  errorSeq: 0,
  work: null,
  // Updated: a summary says whether the wip push runs (T35), whether a failed session's VM
  // is still there (T36), whether the last close couldn't save the transcript (T40), whether a
  // stopped session's VM is still allocated (T41), and whether the last close couldn't check the
  // work (T44).
  pushing: false,
  leftover,
  saveFailed: false,
  stillBilled: false,
  checkFailed: false,
  orphan,
  // Updated: a summary says how its Claude Code signs in (spec 0002).
  claudeAuth: orphan ? null : "api-key",
});

// Updated: the count names the orphan tabs too (T36), and counts VMs shut down but still
// allocated (T41).
function guard(running: number, unfinished = 0, orphans: string[] = [], allocated = 0) {
  const asked: QuitCount[] = [];
  let quits = 0;
  const g = new QuitGuard({
    count: () => ({ running, unfinished, orphans, allocated }),
    ask: (n) => void asked.push(n),
    quit: () => void quits++,
  });
  return { g, asked, quits: () => quits };
}

describe("quitting", () => {
  // Spec 0001 AC-17: the message counts the sessions that keep running and costing money
  // Updated: sessions still starting, closing or being deleted keep their VMs too (T29)
  // Updated: so do failed sessions whose VM is still there, and orphan tabs, named (T36)
  // Updated: the count has a place for stopped VMs still allocated, none here (T41)
  it("counts running and closing sessions as running, starting, deleting or failed ones left apart, and names orphans", () => {
    const sessions = [
      session("running"),
      session("running"),
      session("closing"),
      session("creating"),
      session("preparing"),
      session("deleting"),
      session("failed", false, true),
      session("stopped"),
      session("failed"),
      session("deleted"),
      session("running", true, false, "ccc-orphan01"),
    ];
    expect(quitCount(sessions)).toEqual({
      running: 3,
      unfinished: 4,
      orphans: ["ccc-orphan01"],
      allocated: 0,
    });
  });

  it("counts nothing when no VM is running for a session", () => {
    const sessions = [
      session("stopped"),
      session("failed"),
      session("creating", true),
      session("stopped", true),
    ];
    expect(quitCount(sessions)).toEqual({ running: 0, unfinished: 0, orphans: [], allocated: 0 });
  });

  // Spec 0001 AC-17: a stopped session whose VM is shut down but still allocated keeps costing
  // money, and so does such an orphan
  it("counts stopped sessions whose VM is still allocated, and names such orphans", () => {
    const sessions = [
      { ...session("stopped"), stillBilled: true },
      session("stopped"),
      { ...session("stopped", true, false, "ccc-orphan02"), stillBilled: true },
    ];
    expect(quitCount(sessions)).toEqual({
      running: 0,
      unfinished: 0,
      orphans: ["ccc-orphan02"],
      allocated: 1,
    });
    const { g, asked } = guard(0, 0, [], 1);
    expect(g.beforeQuit()).toBe(false);
    expect(asked).toEqual([{ running: 0, unfinished: 0, orphans: [], allocated: 1 }]);
  });

  // Spec 0001 AC-17: an orphan's VM keeps costing money until its tab is closed, so the app asks
  it("asks when the only VMs running are orphan tabs", () => {
    const { g, asked } = guard(0, 0, ["ccc-orphan01"]);
    expect(g.beforeQuit()).toBe(false);
    expect(asked).toEqual([{ running: 0, unfinished: 0, orphans: ["ccc-orphan01"], allocated: 0 }]);
  });

  it("quits straight away with no session running", () => {
    const { g, asked } = guard(0);
    expect(g.beforeQuit()).toBe(true);
    expect(asked).toEqual([]);
  });

  // Spec 0001 AC-17: with sessions running, the app asks first
  it("asks once with the count, and holds the quit", () => {
    const { g, asked } = guard(2);
    expect(g.beforeQuit()).toBe(false);
    expect(g.beforeQuit()).toBe(false);
    expect(asked).toEqual([{ running: 2, unfinished: 0, orphans: [], allocated: 0 }]);
  });

  // Spec 0001 AC-17: a session still starting keeps its VM, and costing money, so the app asks
  it("asks when the only sessions are still starting or being deleted", () => {
    const { g, asked } = guard(0, 1);
    expect(g.beforeQuit()).toBe(false);
    expect(asked).toEqual([{ running: 0, unfinished: 1, orphans: [], allocated: 0 }]);
  });

  // Spec 0001 AC-17: Cancel keeps the app open; asking again works
  it("stays open on Cancel, and asks again next time", () => {
    const { g, asked, quits } = guard(1);
    g.beforeQuit();
    g.answer(false);
    expect(quits()).toBe(0);
    expect(g.beforeQuit()).toBe(false);
    expect(asked).toEqual([
      { running: 1, unfinished: 0, orphans: [], allocated: 0 },
      { running: 1, unfinished: 0, orphans: [], allocated: 0 },
    ]);
  });

  // Spec 0001 AC-17: Quit lets the app exit
  it("quits on Quit, and lets the quit through", () => {
    const { g, quits } = guard(3);
    g.beforeQuit();
    g.answer(true);
    expect(quits()).toBe(1);
    expect(g.beforeQuit()).toBe(true);
  });

  it("ignores an answer nobody asked for", () => {
    const { g, quits } = guard(1);
    g.answer(true);
    expect(quits()).toBe(0);
    expect(g.beforeQuit()).toBe(false);
  });

  it("quits without asking when there's no window to ask in", () => {
    const asked: QuitCount[] = [];
    const g = new QuitGuard({
      count: () => ({ running: 2, unfinished: 0, orphans: [], allocated: 0 }),
      ask: (n) => (asked.push(n), false),
      quit: () => undefined,
    });
    expect(g.beforeQuit()).toBe(true);
  });
});
