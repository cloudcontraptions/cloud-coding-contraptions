import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { EventPayload } from "../shared/ipc";
import { invoke, messageOf, on, send } from "./api";
import { NewSessionDialog } from "./dialogs/NewSessionDialog";
import { UnreachableDialog, type DeleteReason } from "./dialogs/CloseDialog";
import { QuitDialog } from "./dialogs/QuitDialog";
import { SettingsDialog } from "./settings/SettingsDialog";
import { isMac, shortcutLabel, shortcutOf } from "./shortcuts";
import { SessionTab } from "./tabs/SessionTab";
import { TabStrip } from "./tabs/TabStrip";
import { noTabs, shownTab, tabsReducer } from "./tabs/tabs";

const mac = isMac();

export function App() {
  const [tabs, dispatch] = useReducer(tabsReducer, noTabs);
  const [dialog, setDialog] = useState<"settings" | "new-session" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [quitting, setQuitting] = useState<EventPayload<"app:quitRequested"> | null>(null);
  // Closing couldn't reach this session's VM, couldn't save its transcript, or couldn't check its
  // work: "Delete without saving" is offered.
  const [unreachable, setUnreachable] = useState<{
    sessionId: string;
    error: string;
    reason: DeleteReason;
  } | null>(null);
  const shown = shownTab(tabs);
  const unreachableSession = tabs.sessions.find((s) => s.id === unreachable?.sessionId);
  const shownId = shown?.id;

  useEffect(() => {
    let live = true;
    const off = on("sessions:changed", (session) => dispatch({ type: "changed", session }));
    const offQuit = on("app:quitRequested", setQuitting);
    invoke("sessions:list")
      .then((sessions) => live && dispatch({ type: "list", sessions }))
      .catch((err: unknown) => live && setNotice(messageOf(err)));
    return () => {
      live = false;
      off();
      offQuit();
    };
  }, []);

  const closeSession = useCallback(async (sessionId: string) => {
    setNotice(null);
    try {
      // With unsaved work the session waits in "closing", and its tab asks what to do (AC-9).
      const result = await invoke("sessions:close", { sessionId });
      if ("unreachable" in result) {
        setUnreachable({ sessionId, error: result.unreachable, reason: "unreachable" });
      }
    } catch (err) {
      setNotice(messageOf(err));
    }
  }, []);

  // The shortcuts work from anywhere, the terminal included, except inside a dialog.
  const latest = useRef({ shownId, closeSession });
  useEffect(() => {
    latest.current = { shownId, closeSession };
  });
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = shortcutOf(event, mac);
      if (!shortcut || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      const { shownId: id, closeSession: close } = latest.current;
      if (shortcut === "new-session") setDialog("new-session");
      else if (shortcut === "close-tab") {
        if (id) void close(id);
      } else dispatch({ type: "move", by: shortcut === "next-tab" ? 1 : -1 });
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <div className="app">
      <header className="toolbar">
        <TabStrip
          sessions={tabs.sessions}
          activeId={shownId}
          closeLabel={shortcutLabel("close-tab", mac)}
          onSelect={(id) => dispatch({ type: "select", id })}
          onClose={(id) => void closeSession(id)}
        />
        <div className="toolbar-actions">
          <button
            type="button"
            className="primary"
            title={`New session (${shortcutLabel("new-session", mac)})`}
            onClick={() => setDialog("new-session")}
          >
            New session
          </button>
          <button type="button" onClick={() => setDialog("settings")}>
            Settings
          </button>
        </div>
      </header>
      {notice && (
        <p className="banner error app-notice" role="alert">
          {notice}
        </p>
      )}
      <main className="panels">
        {tabs.sessions.length === 0 && (
          <div className="empty">
            <p>
              Choose <strong>New session</strong> to open a GitHub repository in Claude Code, on its
              own new VM in your Azure account.
            </p>
            <p className="muted">
              {shortcutLabel("new-session", mac)} opens a session, {shortcutLabel("close-tab", mac)}{" "}
              closes one, and {shortcutLabel("next-tab", mac)} moves between them.
            </p>
          </div>
        )}
        {tabs.sessions.map((session) => (
          <SessionTab
            key={session.id}
            session={session}
            active={session.id === shownId}
            signInNote={tabs.signInNotes.includes(session.id)}
            onDismissNote={(id) => dispatch({ type: "dismiss-note", id })}
            onClose={closeSession}
            onDeleteWithoutSaving={(sessionId, error, reason) =>
              setUnreachable({ sessionId, error, reason })
            }
          />
        ))}
      </main>
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog(null)} />}
      {dialog === "new-session" && (
        <NewSessionDialog
          onClose={() => setDialog(null)}
          onOpened={(id) => dispatch({ type: "select", id })}
          onOpenSettings={() => setDialog("settings")}
        />
      )}
      {unreachableSession && unreachable && (
        <UnreachableDialog
          session={unreachableSession}
          error={unreachable.error}
          reason={unreachable.reason}
          onDone={() => setUnreachable(null)}
        />
      )}
      {quitting !== null && (
        <QuitDialog
          count={quitting}
          onAnswer={(quit) => {
            setQuitting(null);
            send("app:quitAnswer", { quit });
          }}
        />
      )}
    </div>
  );
}
