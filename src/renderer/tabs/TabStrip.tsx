import type { KeyboardEvent } from "react";
import type { SessionSummary } from "../../shared/ipc";
import { panelId, tabId } from "./SessionTab";

const STATE_TEXT: Record<SessionSummary["state"], string> = {
  creating: "starting",
  preparing: "starting",
  running: "running",
  stopped: "stopped",
  closing: "closing",
  deleting: "deleting",
  failed: "failed",
  deleted: "closed",
};

/** One tab per session. Arrow keys move between them; Delete closes one. */
export function TabStrip({
  sessions,
  activeId,
  closeLabel,
  onSelect,
  onClose,
}: {
  sessions: SessionSummary[];
  activeId: string | undefined;
  closeLabel: string;
  onSelect(id: string): void;
  onClose(id: string): void;
}) {
  function onKeyDown(event: KeyboardEvent, index: number) {
    const last = sessions.length - 1;
    const to =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : -1;
    if (event.key === "Delete") {
      event.preventDefault();
      onClose(sessions[index]!.id);
    } else if (to >= 0) {
      event.preventDefault();
      const id = sessions[to]!.id;
      onSelect(id);
      document.getElementById(tabId(id))?.focus();
    }
  }

  return (
    <div className="tabs" role="tablist" aria-label="Sessions">
      {sessions.map((session, index) => {
        const selected = session.id === activeId;
        return (
          <div
            key={session.id}
            className={selected ? "tab-item selected" : "tab-item"}
            role="presentation"
          >
            <button
              type="button"
              role="tab"
              id={tabId(session.id)}
              aria-selected={selected}
              aria-controls={panelId(session.id)}
              aria-describedby={`${tabId(session.id)}-state`}
              tabIndex={selected ? 0 : -1}
              className="tab"
              title={`${session.repo}: ${STATE_TEXT[session.state]}`}
              onClick={() => onSelect(session.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              <span className={`tab-dot ${session.state}`} aria-hidden="true" />
              {session.name}
            </button>
            <span id={`${tabId(session.id)}-state`} hidden>
              {STATE_TEXT[session.state]}
            </span>
            <button
              type="button"
              className="tab-close"
              tabIndex={-1}
              aria-label={`Close ${session.name}`}
              title={`Close tab (${closeLabel})`}
              onClick={() => onClose(session.id)}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
