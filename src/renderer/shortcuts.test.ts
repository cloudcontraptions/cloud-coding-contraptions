import { describe, expect, it } from "vitest";
import { shortcutLabel, shortcutOf, type KeyLike } from "./shortcuts";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("keyboard shortcuts", () => {
  // Spec 0001 AC-4: Cmd+T and Cmd+W on macOS
  it("uses Cmd on macOS", () => {
    expect(shortcutOf(key("t", { metaKey: true }), true)).toBe("new-session");
    expect(shortcutOf(key("w", { metaKey: true }), true)).toBe("close-tab");
    expect(shortcutOf(key("T", { ctrlKey: true, shiftKey: true }), true)).toBeNull();
  });

  // Spec 0001 AC-4: Ctrl+Shift on Windows and Linux, so Ctrl+W still deletes a word
  it("uses Ctrl+Shift on Windows and Linux, and leaves Ctrl+W to the terminal", () => {
    expect(shortcutOf(key("T", { ctrlKey: true, shiftKey: true }), false)).toBe("new-session");
    expect(shortcutOf(key("W", { ctrlKey: true, shiftKey: true }), false)).toBe("close-tab");
    expect(shortcutOf(key("w", { ctrlKey: true }), false)).toBeNull();
    expect(shortcutOf(key("t", { ctrlKey: true }), false)).toBeNull();
    expect(shortcutOf(key("w", { metaKey: true }), false)).toBeNull();
  });

  it("moves between tabs with Ctrl+Tab and Ctrl+Shift+Tab everywhere", () => {
    for (const mac of [true, false]) {
      expect(shortcutOf(key("Tab", { ctrlKey: true }), mac)).toBe("next-tab");
      expect(shortcutOf(key("Tab", { ctrlKey: true, shiftKey: true }), mac)).toBe("previous-tab");
      expect(shortcutOf(key("Tab"), mac)).toBeNull();
    }
  });

  it("follows the physical key on layouts without Latin letters", () => {
    expect(
      shortcutOf({ ...key("е", { ctrlKey: true, shiftKey: true }), code: "KeyT" }, false),
    ).toBe("new-session");
  });

  it("ignores Alt, and anything else", () => {
    expect(shortcutOf(key("t", { metaKey: true, altKey: true }), true)).toBeNull();
    expect(shortcutOf(key("x", { metaKey: true }), true)).toBeNull();
  });

  it("labels the shortcuts for each platform", () => {
    expect(shortcutLabel("new-session", true)).toBe("⌘T");
    expect(shortcutLabel("close-tab", false)).toBe("Ctrl+Shift+W");
  });
});
