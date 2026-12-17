import { useCallback, useState } from "react";
import type { SessionSummary } from "../../shared/ipc";
import { CloseDialog, type DeleteReason } from "../dialogs/CloseDialog";
import { Terminal } from "../terminal/Terminal";
import { StoppedView } from "./StoppedView";

type Step = NonNullable<SessionSummary["step"]>;

export const STEPS: [Step, string][] = [
  ["create-vm", "Creating the VM"],
  ["install-tools", "Installing tools"],
  ["clone", "Cloning the repo"],
  ["start-claude", "Starting Claude Code"],
];

/** What a new subscription session's tab says until it's dismissed (spec 0002 AC-3). */
export const SIGN_IN_NOTE =
  "Sign in to Claude Code with your Claude subscription: type /login and follow its steps.";

export const tabId = (id: string) => `tab-${id}`;
export const panelId = (id: string) => `panel-${id}`;

/** The steps of a session's start, with the one it's at, or the one that failed (AC-4, AC-15). */
function Progress({ session }: { session: SessionSummary }) {
  const at = STEPS.findIndex(([step]) => step === session.step);
  const failed = session.state === "failed";
  return (
    <ol className="steps">
      {STEPS.map(([step, label], i) => {
        const status = i < at ? "done" : i > at ? "pending" : failed ? "failed" : "current";
        return (
          <li
            key={step}
            className={`step ${status}`}
            aria-current={status === "current" ? "step" : undefined}
          >
            {label}
          </li>
        );
      })}
    </ol>
  );
}

export function SessionTab({
  session,
  active,
  signInNote = false,
  onDismissNote,
  onClose,
  onDeleteWithoutSaving,
}: {
  session: SessionSummary;
  active: boolean;
  /** Says to sign in with /login: a subscription session this window saw finish starting. */
  signInNote?: boolean;
  onDismissNote?(id: string): void;
  onClose(id: string): Promise<void>;
  /** The last close couldn't save the transcript: asks, then deletes without saving. */
  onDeleteWithoutSaving(id: string, error: string, reason: DeleteReason): void;
}) {
  const [attachKey, setAttachKey] = useState(0);
  const [attachError, setAttachError] = useState<string | null>(null);
  // The occurrence of the manager's error the Developer dismissed: the same text set again is a
  // new occurrence, and shows (T45).
  const [dismissedSeq, setDismissedSeq] = useState(-1);
  const onAttachError = useCallback((message: string) => setAttachError(message), []);
  const failedStep = STEPS.find(([step]) => step === session.step)?.[1];
  // This tab's failed attach, or the manager's error: a lost connection or a failed push.
  const managerError = session.errorSeq !== dismissedSeq ? session.error : null;
  const problem = session.state === "running" ? (attachError ?? managerError) : null;
  // After a close that couldn't save the transcript or check the work, deleting stays possible
  // even once the error is dismissed (T45).
  const canDeleteWithoutSaving =
    session.state === "running" && (session.saveFailed || session.checkFailed);
  const deleteWithoutSaving = (error: string) =>
    onDeleteWithoutSaving(session.id, error, session.checkFailed ? "check" : "transcript");

  // A VM this computer has no record of (AC-13): it can't be attached, only deleted.
  if (session.orphan) {
    return (
      <div
        role="tabpanel"
        id={panelId(session.id)}
        aria-labelledby={tabId(session.id)}
        className={active ? "panel active" : "panel"}
      >
        <div className="status-view">
          <h2>{session.name} isn&apos;t from this computer</h2>
          <p className="banner error" role="alert">
            {session.error}
          </p>
          <button type="button" className="danger" onClick={() => void onClose(session.id)}>
            Delete its VM
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="tabpanel"
      id={panelId(session.id)}
      aria-labelledby={tabId(session.id)}
      className={active ? "panel active" : "panel"}
    >
      {(session.state === "creating" || session.state === "preparing") && (
        <div className="status-view">
          <h2>Opening {session.repo}</h2>
          <Progress session={session} />
        </div>
      )}

      {session.state === "failed" && (
        <div className="status-view">
          <h2>{session.repo} didn&apos;t start</h2>
          <Progress session={session} />
          <div className="banner error" role="alert">
            <p>
              <strong>Failed at: {failedStep ?? "starting"}.</strong> {session.error}
            </p>
          </div>
          <p className="muted">The app deletes everything it created in Azure for this session.</p>
          <button type="button" onClick={() => void onClose(session.id)}>
            Close tab
          </button>
        </div>
      )}

      {session.state === "running" && (
        <>
          {problem ? (
            <div className="banner error terminal-banner" role="alert">
              <span>{problem}</span>
              <button
                type="button"
                onClick={() => {
                  setAttachError(null);
                  setDismissedSeq(session.errorSeq);
                  setAttachKey((n) => n + 1);
                }}
              >
                Reconnect
              </button>
              {canDeleteWithoutSaving && (
                <button
                  type="button"
                  className="danger"
                  onClick={() => deleteWithoutSaving(session.error ?? problem)}
                >
                  Delete without saving
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setAttachError(null);
                  setDismissedSeq(session.errorSeq);
                }}
              >
                Dismiss
              </button>
            </div>
          ) : (
            canDeleteWithoutSaving && (
              <div className="banner terminal-banner">
                <span>
                  {session.checkFailed
                    ? "The last close couldn't check this session for unsaved work."
                    : "The last close couldn't save this session's transcript."}
                </span>
                <button
                  type="button"
                  className="danger"
                  onClick={() =>
                    deleteWithoutSaving(
                      session.error ??
                        (session.checkFailed
                          ? "The app couldn't check for unsaved work."
                          : "The transcript couldn't be saved."),
                    )
                  }
                >
                  Delete without saving
                </button>
              </div>
            )
          )}
          {signInNote && (
            <div className="banner terminal-banner" role="status">
              <span>{SIGN_IN_NOTE}</span>
              <button type="button" onClick={() => onDismissNote?.(session.id)}>
                Dismiss
              </button>
            </div>
          )}
          <Terminal
            sessionId={session.id}
            active={active}
            attachKey={attachKey}
            onAttachError={onAttachError}
          />
        </>
      )}

      {session.state === "closing" && (
        <div className="status-view">
          <h2>Closing {session.name}</h2>
          <p className="muted">
            {session.pushing
              ? "Pushing its work to a wip branch on GitHub."
              : session.work
                ? "It has unsaved work: choose what to do with it."
                : "Saving the transcript, then deleting the VM."}
          </p>
          {session.work && active && <CloseDialog session={session} work={session.work} />}
        </div>
      )}

      {session.state === "stopped" && <StoppedView session={session} onClose={onClose} />}

      {session.state === "deleting" && (
        <div className="status-view">
          <h2>Deleting {session.name}</h2>
          {session.error ? (
            <>
              <p className="banner error" role="alert">
                {session.error}
              </p>
              <button type="button" onClick={() => void onClose(session.id)}>
                Close tab
              </button>
            </>
          ) : (
            <p className="muted">Deleting the VM and everything created for it.</p>
          )}
        </div>
      )}
    </div>
  );
}
