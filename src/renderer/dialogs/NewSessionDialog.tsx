import { useEffect, useId, useState, type FormEvent } from "react";
import type { InvokeResponse } from "../../shared/ipc";
import { invoke, IpcError, messageOf } from "../api";
import { withCode } from "../format";
import { Modal } from "./Modal";

type Readiness =
  | { kind: "checking" }
  | { kind: "signed-out"; help: string }
  | { kind: "incomplete"; missing: string[] }
  | { kind: "ready" }
  | { kind: "failed"; message: string };

type Repo = InvokeResponse<"github:repos">[number];

/** What a session needs before it can start, said the way Settings names it (AC-2, AC-4). */
async function checkReadiness(): Promise<Readiness> {
  const [azure, settings, secrets] = await Promise.all([
    invoke("azure:status"),
    invoke("settings:get"),
    invoke("secrets:status"),
  ]);
  if (!azure.signedIn) return { kind: "signed-out", help: azure.help };
  const missing: string[] = [];
  if (!settings.subscriptionId || !settings.region || !settings.vmSize) {
    missing.push("an Azure subscription, region and VM size");
  }
  // On the Claude subscription, Claude Code signs in in the tab: no key is needed (spec 0002 AC-2).
  if (settings.claudeAuth === "api-key" && !secrets.set.anthropicApiKey) {
    missing.push("an Anthropic API key");
  }
  if (settings.githubAuth === "token" && !secrets.set.githubToken) missing.push("a GitHub token");
  return missing.length > 0 ? { kind: "incomplete", missing } : { kind: "ready" };
}

export function NewSessionDialog({
  onClose,
  onOpened,
  onOpenSettings,
}: {
  onClose(): void;
  onOpened(sessionId: string): void;
  onOpenSettings(): void;
}) {
  return (
    <Modal labelledBy="new-session-title" className="new-session" onClose={onClose}>
      {(close) => (
        <NewSessionForm
          close={close}
          onOpened={(id) => {
            onOpened(id);
            close();
          }}
          onOpenSettings={onOpenSettings}
        />
      )}
    </Modal>
  );
}

function NewSessionForm({
  close,
  onOpened,
  onOpenSettings,
}: {
  close(): void;
  onOpened(sessionId: string): void;
  onOpenSettings(): void;
}) {
  const ids = useId();
  const [readiness, setReadiness] = useState<Readiness>({ kind: "checking" });
  const [checks, setChecks] = useState(0);
  const [query, setQuery] = useState("");
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [reposError, setReposError] = useState<string | null>(null);
  const [repo, setRepo] = useState("");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<IpcError | null>(null);

  useEffect(() => {
    let live = true;
    checkReadiness()
      .then((result) => live && setReadiness(result))
      .catch((err: unknown) => live && setReadiness({ kind: "failed", message: messageOf(err) }));
    return () => {
      live = false;
    };
  }, [checks]);

  const ready = readiness.kind === "ready";

  // The repos the GitHub sign-in can push to, as the Developer types.
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const timer = setTimeout(() => {
      invoke("github:repos", query.trim() ? { query: query.trim() } : {})
        .then((list) => {
          if (!live) return;
          setRepos(list);
          setReposError(null);
        })
        .catch((err: unknown) => live && setReposError(messageOf(err)));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ready, query]);

  async function open(event: FormEvent) {
    event.preventDefault();
    if (!repo || opening) return;
    setOpening(true);
    setError(null);
    try {
      const { sessionId } = await invoke("sessions:open", { repo });
      onOpened(sessionId);
    } catch (err) {
      setError(err instanceof IpcError ? err : new IpcError(messageOf(err)));
      setOpening(false);
    }
  }

  const settingsProblem = error?.reason === "settings" || error?.reason === "credentials";

  return (
    <form onSubmit={open} noValidate>
      <header className="dialog-header">
        <h2 id="new-session-title">New session</h2>
      </header>
      <div className="dialog-body">
        {readiness.kind === "checking" && <p className="muted">Checking Azure and Settings…</p>}

        {readiness.kind === "signed-out" && (
          <div className="signin">
            <p>
              Sessions run in your Azure account, through your Azure CLI sign-in.{" "}
              {withCode(readiness.help)}
            </p>
            <button type="button" onClick={() => setChecks((n) => n + 1)}>
              Check again
            </button>
          </div>
        )}

        {readiness.kind === "incomplete" && (
          <div className="signin">
            <p>
              <strong>Finish Settings first.</strong> A session needs {readiness.missing.join(", ")}
              .
            </p>
            <button type="button" onClick={onOpenSettings}>
              Open Settings
            </button>
          </div>
        )}

        {readiness.kind === "failed" && (
          <p className="banner error" role="alert">
            {readiness.message}
          </p>
        )}

        {ready && (
          <>
            <p className="muted">
              Claude Code opens the repository on its own new VM. Closing the tab saves the work and
              deletes the VM.
            </p>
            <div className="field">
              <label htmlFor={`${ids}-search`}>Search your repositories</label>
              <input
                id={`${ids}-search`}
                type="search"
                autoComplete="off"
                spellCheck={false}
                placeholder="owner/name"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <p className="field-label" id={`${ids}-repos`}>
              Repository
            </p>
            <div className="repo-list" role="radiogroup" aria-labelledby={`${ids}-repos`}>
              {repos === null && !reposError && <p className="muted">Loading your repositories…</p>}
              {repos?.length === 0 && (
                <p className="muted">
                  {query.trim()
                    ? "No repository you can push to matches."
                    : "Your GitHub sign-in can't push to any repository."}
                </p>
              )}
              {repos?.map((r) => (
                <label key={r.fullName} className="repo">
                  <input
                    type="radio"
                    name={`${ids}-repo`}
                    value={r.fullName}
                    checked={repo === r.fullName}
                    onChange={() => setRepo(r.fullName)}
                  />
                  <span>{r.fullName}</span>
                </label>
              ))}
            </div>
            {reposError && (
              <p className="banner error" role="alert">
                {withCode(reposError)}
              </p>
            )}
            {error && (
              <div className="banner error" role="alert">
                <p>{error.message}</p>
                {settingsProblem && (
                  <button type="button" onClick={onOpenSettings}>
                    Open Settings
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <footer className="dialog-footer">
        <button type="button" onClick={close}>
          Cancel
        </button>
        {ready && (
          <button type="submit" className="primary" disabled={!repo || opening}>
            {opening ? "Opening…" : "Open session"}
          </button>
        )}
      </footer>
    </form>
  );
}
