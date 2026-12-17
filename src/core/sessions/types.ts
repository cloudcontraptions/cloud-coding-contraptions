import type { UnsavedWork } from "./agent-client";
import type { ClaudeAuth } from "../settings/claude-auth";

/** Where a session is in its lifecycle (docs/design.md, "Session lifecycle"). */
export type SessionState =
  "creating" | "preparing" | "running" | "stopped" | "closing" | "deleting" | "failed";

/** The steps a new session's tab shows while it starts (AC-4). */
export type SessionStep = "create-vm" | "install-tools" | "clone" | "start-claude";

/** A session as the app keeps it on the computer. No secrets: the SSH key is in the SecretStore. */
export interface SessionRecord {
  id: string;
  name: string;
  /** "owner/name" on GitHub. */
  repo: string;
  subscriptionId: string;
  region: string;
  resourceGroup: string;
  vmName: string;
  publicIp: string | null;
  /** The host key the app generated for this VM, in OpenSSH public-key format. */
  hostKeyPublic: string;
  state: SessionState;
  step: SessionStep | null;
  error: string | null;
  /** How its Claude Code signs in, fixed when it opens (spec 0002 AC-9). */
  claudeAuth: ClaudeAuth;
  createdAt: string;
  updatedAt: string;
}

/** What the tab shows about a session. */
export interface SessionSummary {
  id: string;
  name: string;
  repo: string;
  /** "deleted" is the last event for a session: its tab closes. */
  state: SessionState | "deleted";
  step: SessionStep | null;
  /** Why it failed, or what went wrong last. Never holds a secret. */
  error: string | null;
  /**
   * Counts the errors set on the session while the app runs, so a tab that dismissed one shows the
   * next even when its text is the same (T45). In memory only.
   */
  errorSeq: number;
  /** What closing found unsaved, while the close dialog is open (AC-9). */
  work: UnsavedWork | null;
  /** The wip push runs: the close dialog stays open and says so until it ends (AC-10). */
  pushing: boolean;
  /**
   * A failed session whose VM is still there: deleting it failed or hasn't finished, and the app's
   * next start tries again. Quitting counts it (AC-17).
   */
  leftover: boolean;
  /**
   * The last close couldn't save the transcript, so the VM is kept: the tab offers "Delete without
   * saving" as well as closing again (spec "Changes", 2026-12-14).
   */
  saveFailed: boolean;
  /**
   * A stopped session whose VM is shut down but still allocated: Azure still bills its compute
   * until it's resumed or closed (T41). Quitting counts it (AC-17).
   */
  stillBilled: boolean;
  /**
   * The last close couldn't check the VM for unsaved work, though it could reach it (its repo
   * broken, say): "Delete without saving" is offered, and still saves the transcript (T44).
   */
  checkFailed: boolean;
  /**
   * A VM this installation made that this computer has no record of (AC-13). It can only be
   * deleted: without its key, its work can't be checked.
   */
  orphan: boolean;
  /** How its Claude Code signs in (spec 0002). Null for an orphan, which has no record. */
  claudeAuth: ClaudeAuth | null;
}
