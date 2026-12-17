import { useEffect, useId, useRef, useState } from "react";
import type { EventPayload } from "../../shared/ipc";
import { invoke } from "../api";
import { Modal } from "./Modal";

function duration(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? "an hour" : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

/**
 * Quitting with sessions' VMs running: running sessions keep running, and costing money, and
 * reopen next time. Sessions still starting or being deleted stop part-way, and their VMs, like
 * those failed sessions left, cost money until the app's next start deletes them. Orphan tabs'
 * VMs keep running until their tabs are closed (AC-17).
 */
export function QuitDialog({
  count,
  onAnswer,
}: {
  count: EventPayload<"app:quitRequested">;
  onAnswer(quit: boolean): void;
}) {
  const ids = useId();
  const answered = useRef(false);
  const [idleMinutes, setIdleMinutes] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    invoke("settings:get")
      .then((settings) => live && setIdleMinutes(settings.idleMinutes))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const answer = (quit: boolean) => {
    if (answered.current) return;
    answered.current = true;
    onAnswer(quit);
  };

  const { running, unfinished, orphans, allocated } = count;
  const total = running + unfinished + orphans.length + allocated;
  const one = running === 1;
  const oneUnfinished = unfinished === 1;
  const oneOrphan = orphans.length === 1;
  const idle = idleMinutes ? ` for ${duration(idleMinutes)}` : "";
  return (
    <Modal labelledBy={`${ids}-title`} className="quit-dialog" onClose={() => answer(false)}>
      {(close) => (
        <>
          <header className="dialog-header">
            <h2 id={`${ids}-title`}>
              Quit with {total} {total === 1 ? "session" : "sessions"} running?
            </h2>
          </header>
          <div className="dialog-body">
            {running > 0 && (
              <p>
                {one
                  ? `1 session keeps running on its VM, costing money, until you close it or it sits idle${idle}.`
                  : `${running} sessions keep running on their VMs, costing money, until you close them or they sit idle${idle}.`}{" "}
                {one ? "It'll reopen" : "They'll reopen"} in tabs the next time you start the app.
              </p>
            )}
            {unfinished > 0 && (
              <p>
                {oneUnfinished ? "1 session is" : `${unfinished} sessions are`} still starting or
                being deleted, or {oneUnfinished ? "has a VM" : "have VMs"} left after failing.{" "}
                {oneUnfinished ? "Its VM keeps" : "Their VMs keep"} costing money until you start
                the app again, which deletes {oneUnfinished ? "it" : "them"}.
              </p>
            )}
            {allocated > 0 && (
              <p>
                {allocated === 1
                  ? "1 stopped session's VM is shut down but still allocated, so Azure bills it until you resume or close that session."
                  : `${allocated} stopped sessions' VMs are shut down but still allocated, so Azure bills them until you resume or close those sessions.`}
              </p>
            )}
            {orphans.length > 0 && (
              <p>
                {oneOrphan
                  ? `The tab ${orphans[0]} is a VM this computer has no record of. It keeps running, costing money, until you close that tab.`
                  : `The tabs ${orphans.join(", ")} are VMs this computer has no record of. They keep running, costing money, until you close those tabs.`}
              </p>
            )}
          </div>
          <footer className="dialog-footer">
            <button
              type="button"
              data-autofocus
              onClick={() => {
                answer(false);
                close();
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                answer(true);
                close();
              }}
            >
              Quit
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}
