import { useState } from "react";
import type { SessionSummary } from "../../shared/ipc";
import { invoke } from "../api";

/** A session whose VM stopped itself after sitting idle: Resume or Close session (AC-14). */
export function StoppedView({
  session,
  onClose,
}: {
  session: SessionSummary;
  onClose(id: string): Promise<void>;
}) {
  const [busy, setBusy] = useState<"resume" | "close" | null>(null);

  async function resume() {
    setBusy("resume");
    try {
      await invoke("sessions:resume", { sessionId: session.id });
    } catch {
      // The session stays stopped, with the reason in its error.
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="status-view">
      <h2>{session.name} is stopped</h2>
      {session.stillBilled ? (
        <p>
          Its VM was shut down without being deallocated, so{" "}
          <strong>Azure still bills for its compute</strong> until you resume or close it. Its disk
          and work are kept: Resume starts it again, with Claude Code continuing where it left off.
        </p>
      ) : (
        <p>
          Its VM stopped itself after sitting idle, so Azure no longer bills for its compute. Its
          disk and work are kept: Resume starts it again, with Claude Code continuing where it left
          off.
        </p>
      )}
      {session.error && !busy && (
        <p className="banner error" role="alert">
          {session.error}
        </p>
      )}
      <div className="row-actions">
        <button type="button" className="primary" disabled={!!busy} onClick={() => void resume()}>
          {busy === "resume" ? "Resuming…" : "Resume"}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => {
            setBusy("close");
            void onClose(session.id).finally(() => setBusy(null));
          }}
        >
          Close session
        </button>
      </div>
      {busy === "resume" && <p className="muted">Starting the VM and Claude Code.</p>}
      {busy === "close" && (
        <p className="muted">Starting the VM to check for unsaved work before deleting it.</p>
      )}
    </div>
  );
}
