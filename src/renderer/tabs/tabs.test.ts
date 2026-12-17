import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../../shared/ipc";
import { noTabs, shownTab, tabsReducer, type TabsState } from "./tabs";

const session = (
  id: string,
  state: SessionSummary["state"] = "running",
  claudeAuth: SessionSummary["claudeAuth"] = "api-key",
): SessionSummary => ({
  id,
  name: `r-${id.slice(0, 4)}`,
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
  leftover: false,
  saveFailed: false,
  stillBilled: false,
  checkFailed: false,
  orphan: false,
  // Updated: a summary says how its Claude Code signs in (spec 0002).
  claudeAuth,
});

function withTabs(...ids: string[]): TabsState {
  return ids.reduce(
    (state, id) => tabsReducer(state, { type: "changed", session: session(id) }),
    noTabs,
  );
}

describe("the tabs", () => {
  // Spec 0001 AC-4: each new session gets a tab, in the order they opened
  it("adds a tab per new session and shows the first", () => {
    const state = withTabs("aaaa1111", "bbbb2222");
    expect(state.sessions.map((s) => s.id)).toEqual(["aaaa1111", "bbbb2222"]);
    expect(state.activeId).toBe("aaaa1111");
  });

  it("updates a session in place", () => {
    const state = tabsReducer(withTabs("aaaa1111", "bbbb2222"), {
      type: "changed",
      session: session("aaaa1111", "failed"),
    });
    expect(state.sessions.map((s) => [s.id, s.state])).toEqual([
      ["aaaa1111", "failed"],
      ["bbbb2222", "running"],
    ]);
  });

  // Spec 0001 AC-4: Ctrl+Tab and Ctrl+Shift+Tab go round
  it("moves to the next and previous tab, round the ends", () => {
    let state = withTabs("aaaa1111", "bbbb2222", "cccc3333");
    state = tabsReducer(state, { type: "move", by: -1 });
    expect(state.activeId).toBe("cccc3333");
    state = tabsReducer(state, { type: "move", by: 1 });
    expect(state.activeId).toBe("aaaa1111");
  });

  it("shows the tab that takes a closed tab's place, or the one before it", () => {
    let state = tabsReducer(withTabs("aaaa1111", "bbbb2222", "cccc3333"), {
      type: "select",
      id: "bbbb2222",
    });
    state = tabsReducer(state, { type: "changed", session: session("bbbb2222", "deleted") });
    expect(state.activeId).toBe("cccc3333");
    state = tabsReducer(state, { type: "changed", session: session("cccc3333", "deleted") });
    expect(state.activeId).toBe("aaaa1111");
    state = tabsReducer(state, { type: "changed", session: session("aaaa1111", "deleted") });
    expect(state).toEqual(noTabs);
  });

  it("keeps the shown tab when another closes, and ignores unknown deletions", () => {
    const state = withTabs("aaaa1111", "bbbb2222");
    const after = tabsReducer(state, { type: "changed", session: session("bbbb2222", "deleted") });
    expect(after.activeId).toBe("aaaa1111");
    expect(tabsReducer(after, { type: "changed", session: session("zzzz9999", "deleted") })).toBe(
      after,
    );
  });

  it("shows a tab chosen before its session arrives, once it does", () => {
    let state = tabsReducer(withTabs("aaaa1111"), { type: "select", id: "bbbb2222" });
    expect(shownTab(state)?.id).toBe("aaaa1111");
    state = tabsReducer(state, { type: "changed", session: session("bbbb2222", "creating") });
    expect(shownTab(state)?.id).toBe("bbbb2222");
  });

  // Spec 0001 AC-12: at startup the list of running sessions becomes the tabs
  it("takes the list at startup, keeping the shown tab if it's still there", () => {
    const state = tabsReducer(noTabs, {
      type: "list",
      sessions: [session("aaaa1111"), session("bbbb2222")],
    });
    expect(state.activeId).toBe("aaaa1111");
    const again = tabsReducer(tabsReducer(state, { type: "select", id: "bbbb2222" }), {
      type: "list",
      sessions: [session("bbbb2222")],
    });
    expect(again.activeId).toBe("bbbb2222");
  });
});

describe("the sign-in note", () => {
  const starting = (id: string, auth: SessionSummary["claudeAuth"]) =>
    tabsReducer(tabsReducer(noTabs, { type: "changed", session: session(id, "creating", auth) }), {
      type: "changed",
      session: session(id, "preparing", auth),
    });

  // Spec 0002 AC-3: a subscription session that finishes starting shows the note
  it("marks a subscription session seen going from starting to running", () => {
    const state = tabsReducer(starting("aaaa1111", "subscription"), {
      type: "changed",
      session: session("aaaa1111", "running", "subscription"),
    });
    expect(state.signInNotes).toEqual(["aaaa1111"]);
    // Later changes keep it.
    const again = tabsReducer(state, {
      type: "changed",
      session: session("aaaa1111", "running", "subscription"),
    });
    expect(again.signInNotes).toEqual(["aaaa1111"]);
  });

  it("doesn't mark a key session, a reattached one or a resumed one", () => {
    const key = tabsReducer(starting("aaaa1111", "api-key"), {
      type: "changed",
      session: session("aaaa1111", "running", "api-key"),
    });
    expect(key.signInNotes).toEqual([]);
    const reattached = tabsReducer(noTabs, {
      type: "list",
      sessions: [session("bbbb2222", "running", "subscription")],
    });
    expect(reattached.signInNotes).toEqual([]);
    const resumed = tabsReducer(
      tabsReducer(noTabs, {
        type: "changed",
        session: session("cccc3333", "stopped", "subscription"),
      }),
      { type: "changed", session: session("cccc3333", "running", "subscription") },
    );
    expect(resumed.signInNotes).toEqual([]);
  });

  it("forgets the mark on Dismiss, and when the tab closes", () => {
    const running = (id: string) =>
      ({ type: "changed", session: session(id, "running", "subscription") }) as const;
    let state = tabsReducer(starting("aaaa1111", "subscription"), running("aaaa1111"));
    state = tabsReducer(
      tabsReducer(state, {
        type: "changed",
        session: session("bbbb2222", "creating", "subscription"),
      }),
      running("bbbb2222"),
    );
    expect(state.signInNotes).toEqual(["aaaa1111", "bbbb2222"]);
    state = tabsReducer(state, { type: "dismiss-note", id: "aaaa1111" });
    expect(state.signInNotes).toEqual(["bbbb2222"]);
    state = tabsReducer(state, {
      type: "changed",
      session: session("bbbb2222", "deleted", "subscription"),
    });
    expect(state.signInNotes).toEqual([]);
  });
});
