import type { SessionSummary } from "../../shared/ipc";

/** The open tabs, in the order they opened, and the one shown. */
export interface TabsState {
  sessions: SessionSummary[];
  activeId: string | null;
  /**
   * Subscription sessions this window saw finish starting, whose tab says to sign in with /login
   * until it's dismissed (spec 0002 AC-3). In memory only: a reattached or resumed session was
   * signed in to already, or its note was seen.
   */
  signInNotes: string[];
}

export type TabsAction =
  | { type: "list"; sessions: SessionSummary[] }
  | { type: "changed"; session: SessionSummary }
  | { type: "select"; id: string }
  | { type: "move"; by: 1 | -1 }
  | { type: "dismiss-note"; id: string };

export const noTabs: TabsState = { sessions: [], activeId: null, signInNotes: [] };

const starting = (s: SessionSummary) => s.state === "creating" || s.state === "preparing";

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  const { sessions, activeId, signInNotes } = state;
  switch (action.type) {
    case "list": {
      const keep = action.sessions.some((s) => s.id === activeId);
      return {
        sessions: action.sessions,
        activeId: keep ? activeId : (action.sessions[0]?.id ?? null),
        signInNotes: signInNotes.filter((id) => action.sessions.some((s) => s.id === id)),
      };
    }
    case "changed": {
      const session = action.session;
      const index = sessions.findIndex((s) => s.id === session.id);
      if (session.state === "deleted") {
        if (index < 0) return state;
        const rest = sessions.filter((s) => s.id !== session.id);
        // Closing the shown tab shows the one that took its place, or the one before it.
        const next =
          activeId === session.id ? (rest[Math.min(index, rest.length - 1)]?.id ?? null) : activeId;
        return {
          sessions: rest,
          activeId: next,
          signInNotes: signInNotes.filter((id) => id !== session.id),
        };
      }
      if (index < 0) {
        return { sessions: [...sessions, session], activeId: activeId ?? session.id, signInNotes };
      }
      const finishedStarting =
        session.claudeAuth === "subscription" &&
        session.state === "running" &&
        starting(sessions[index]!) &&
        !signInNotes.includes(session.id);
      return {
        sessions: sessions.map((s) => (s.id === session.id ? session : s)),
        activeId,
        signInNotes: finishedStarting ? [...signInNotes, session.id] : signInNotes,
      };
    }
    case "dismiss-note":
      return { ...state, signInNotes: signInNotes.filter((id) => id !== action.id) };
    case "select":
      return { ...state, activeId: action.id };
    case "move": {
      if (sessions.length === 0) return state;
      const index = Math.max(
        0,
        sessions.findIndex((s) => s.id === activeId),
      );
      const next = (index + action.by + sessions.length) % sessions.length;
      return { ...state, activeId: sessions[next]!.id };
    }
  }
}

/** The tab shown: the chosen one, or the first while the chosen one hasn't arrived yet. */
export function shownTab(state: TabsState): SessionSummary | undefined {
  return state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0];
}
