/** The app's keyboard shortcuts. Ctrl+W stays the terminal's on Windows and Linux. */
export type Shortcut = "new-session" | "close-tab" | "next-tab" | "previous-tab";

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function isMac(): boolean {
  return /Mac/i.test(navigator.platform);
}

/** The letter pressed: by its character, or by its place on layouts without Latin letters. */
function letterOf(event: KeyLike): string | undefined {
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase();
  return /^Key[A-Z]$/
    .exec(event.code ?? "")?.[0]
    .slice(3)
    .toLowerCase();
}

export function shortcutOf(event: KeyLike, mac: boolean): Shortcut | null {
  if (event.altKey) return null;
  if (event.key === "Tab" && event.ctrlKey && !event.metaKey) {
    return event.shiftKey ? "previous-tab" : "next-tab";
  }
  const app = mac
    ? event.metaKey && !event.ctrlKey && !event.shiftKey
    : event.ctrlKey && event.shiftKey && !event.metaKey;
  if (!app) return null;
  const letter = letterOf(event);
  if (letter === "t") return "new-session";
  if (letter === "w") return "close-tab";
  return null;
}

const LABELS: Record<Shortcut, [mac: string, other: string]> = {
  "new-session": ["⌘T", "Ctrl+Shift+T"],
  "close-tab": ["⌘W", "Ctrl+Shift+W"],
  "next-tab": ["⌃Tab", "Ctrl+Tab"],
  "previous-tab": ["⌃⇧Tab", "Ctrl+Shift+Tab"],
};

export function shortcutLabel(shortcut: Shortcut, mac: boolean): string {
  return LABELS[shortcut][mac ? 0 : 1];
}
