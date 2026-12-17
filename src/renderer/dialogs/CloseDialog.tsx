import { useId, useRef, useState } from "react";
import type { SessionSummary } from "../../shared/ipc";
import { invoke, messageOf } from "../api";
import { Modal } from "./Modal";

type Work = NonNullable<SessionSummary["work"]>;
type Choice = "push" | "discard" | "keep";

const STATUS: Record<string, string> = {
  "??": "new",
  A: "added",
  M: "changed",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "conflict",
};

function statusOf(code: string): string {
  return STATUS[code] ?? STATUS[code[0] ?? ""] ?? STATUS[code[1] ?? ""] ?? code;
}

/**
 * Closing a session whose repo has work that exists only on its VM (AC-9): the files and commits,
 * and the three choices. Escape is "Keep running". After "Push to a wip branch" it stays open,
 * saying so, until the push ends (AC-10).
 */
export function CloseDialog({ session, work }: { session: SessionSummary; work: Work }) {
  const ids = useId();
  const chosen = useRef(false);
  const [busy, setBusy] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  // From the session too, so the dialog still shows the push after the tab was left and reopened.
  const pushing = busy === "push" || session.pushing;
  const disabled = !!busy || session.pushing;

  async function choose(choice: Choice) {
    if (chosen.current || session.pushing) return;
    chosen.current = true;
    setBusy(choice);
    setError(null);
    try {
      // The session's work is cleared when the choice is done, which closes this dialog. A failed
      // push sends the session back to running, and the tab shows the error.
      await invoke("sessions:closeChoice", { sessionId: session.id, choice });
    } catch (err) {
      chosen.current = false;
      setBusy(null);
      setError(messageOf(err));
    }
  }

  const commits = work.unpushed.flatMap((branch) =>
    branch.commits.map((commit) => ({ ...commit, branch: branch.branch })),
  );
  const moreCommits = work.unpushed.reduce((n, b) => n + b.count - b.commits.length, 0);
  const moreFiles = work.changedTotal - work.changed.length;

  return (
    <Modal labelledBy={`${ids}-title`} className="close-dialog" onClose={() => void choose("keep")}>
      {() => (
        <>
          <header className="dialog-header">
            <h2 id={`${ids}-title`}>Unsaved work in {session.name}</h2>
          </header>
          <div className="dialog-body">
            <p>
              Closing deletes the VM, and this work in <code>{session.repo}</code> exists only
              there.
            </p>
            {work.changed.length > 0 && (
              <>
                <h3 id={`${ids}-files`}>Changed files</h3>
                <ul className="work-list" aria-labelledby={`${ids}-files`}>
                  {work.changed.map((file) => (
                    <li key={file.path}>
                      <span className="work-status">{statusOf(file.status)}</span>
                      <code>{file.path}</code>
                    </li>
                  ))}
                </ul>
                {moreFiles > 0 && <p className="muted">and {moreFiles} more</p>}
              </>
            )}
            {commits.length > 0 && (
              <>
                <h3 id={`${ids}-commits`}>Unpushed commits</h3>
                <ul className="work-list" aria-labelledby={`${ids}-commits`}>
                  {commits.map((commit) => (
                    <li key={`${commit.branch}-${commit.sha}`}>
                      <code className="work-status">{commit.sha.slice(0, 7)}</code>
                      <span>{commit.subject}</span>
                      <span className="muted">on {commit.branch}</span>
                    </li>
                  ))}
                </ul>
                {moreCommits > 0 && <p className="muted">and {moreCommits} more</p>}
              </>
            )}
            {work.stashes.length > 0 && (
              <>
                <h3 id={`${ids}-stashes`}>Stashes</h3>
                <ul className="work-list" aria-labelledby={`${ids}-stashes`}>
                  {work.stashes.map((stash) => (
                    <li key={stash.index}>
                      <span>{stash.subject}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="hint">
              <strong>Push to a wip branch</strong> commits everything and pushes it to{" "}
              <code>wip/{session.name}</code> on GitHub, then deletes the VM.{" "}
              <strong>Discard changes</strong> deletes the VM and the work with it.
            </p>
            {error && (
              <p className="banner error" role="alert">
                {error}
              </p>
            )}
            {pushing && (
              <p className="muted" role="status">
                Pushing to GitHub…
              </p>
            )}
          </div>
          <footer className="dialog-footer">
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={() => void choose("push")}
            >
              Push to a wip branch
            </button>
            <button
              type="button"
              className="danger"
              disabled={disabled}
              onClick={() => void choose("discard")}
            >
              Discard changes
            </button>
            <button
              type="button"
              data-autofocus
              disabled={disabled}
              onClick={() => void choose("keep")}
            >
              Keep running
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}

/**
 * Why "Delete without saving" is offered: closing couldn't reach the VM to check for unsaved work
 * (spec "Changes", 2026-12-12), found nothing unsaved but couldn't save the transcript
 * (2026-12-14), or reached the VM but couldn't check its work (2026-12-14, T44).
 */
export type DeleteReason = "unreachable" | "transcript" | "check";

const TITLES: Record<DeleteReason, (name: string) => string> = {
  unreachable: (name) => `Can't reach ${name}`,
  transcript: (name) => `Can't save ${name}'s transcript`,
  check: (name) => `Can't check ${name} for unsaved work`,
};

/**
 * "Delete without saving" deletes the VM and everything created for the session; only after a
 * failed check does it save the transcript first. Escape is "Cancel", which keeps the session.
 */
export function UnreachableDialog({
  session,
  error,
  reason,
  onDone,
}: {
  session: SessionSummary;
  error: string;
  reason: DeleteReason;
  onDone(): void;
}) {
  const ids = useId();
  const chosen = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function deleteWithoutSaving(close: () => void) {
    if (chosen.current) return;
    chosen.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await invoke("sessions:closeChoice", { sessionId: session.id, choice: "delete" });
      close();
    } catch (err) {
      chosen.current = false;
      setBusy(false);
      setFailure(messageOf(err));
    }
  }

  return (
    <Modal labelledBy={`${ids}-title`} className="close-dialog" onClose={onDone}>
      {(close) => (
        <>
          <header className="dialog-header">
            <h2 id={`${ids}-title`}>{TITLES[reason](session.name)}</h2>
          </header>
          <div className="dialog-body">
            <p className="banner error">{error}</p>
            {reason === "transcript" ? (
              <p>
                It has no unsaved work, but its Claude Code transcript can&apos;t be saved on this
                computer. <strong>Delete without saving</strong> deletes the VM and everything
                created for this session in Azure, and the transcript is lost. If it has unsaved
                work again, the app asks about that first.
              </p>
            ) : reason === "check" ? (
              <p>
                The app reaches its VM, but can&apos;t check its repo for unsaved work. You can
                repair the repo from the session&apos;s terminal, then close it again.{" "}
                <strong>Delete without saving</strong> saves the Claude Code transcript, then
                deletes the VM and everything created for this session in Azure: work that exists
                only on the VM is lost. If the app can check the work by then and finds some, it
                asks about that first.
              </p>
            ) : (
              <p>
                Its work can&apos;t be checked or saved. <strong>Delete without saving</strong>{" "}
                deletes the VM and everything created for this session in Azure: work that exists
                only on the VM, and the Claude Code transcript, are lost.
              </p>
            )}
            <p className="hint">Cancel keeps the session, so you can try closing it again later.</p>
            {failure && (
              <p className="banner error" role="alert">
                {failure}
              </p>
            )}
          </div>
          <footer className="dialog-footer">
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void deleteWithoutSaving(close)}
            >
              Delete without saving
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={close}>
              Cancel
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}
