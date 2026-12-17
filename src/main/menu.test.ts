import { describe, expect, it } from "vitest";
import { menuTemplate } from "./menu";

/** Every item in a menu template, submenus included. */
function items(template: NonNullable<ReturnType<typeof menuTemplate>>): Record<string, unknown>[] {
  return template.flatMap((item) => {
    const sub = Array.isArray(item.submenu) ? items(item.submenu) : [];
    return [item as Record<string, unknown>, ...sub];
  });
}

describe("the application menu", () => {
  // Spec 0001 AC-4: Electron's default menu takes Ctrl+W, Ctrl+R and more from the terminal
  it("has no menu bar on Windows and Linux, so every key reaches the terminal", () => {
    expect(menuTemplate("win32")).toBeNull();
    expect(menuTemplate("linux")).toBeNull();
  });

  // Spec 0001 AC-4: Cmd+T and Cmd+W are the app's on macOS; Cmd+C, Cmd+V and Cmd+Q still work
  it("keeps Edit and Quit on macOS, and nothing that takes Cmd+T, Cmd+W or Cmd+R", () => {
    const all = items(menuTemplate("darwin")!);
    const roles = all.map((item) => item.role).filter(Boolean);
    expect(roles).toEqual(expect.arrayContaining(["appMenu", "editMenu"]));
    for (const taken of ["close", "fileMenu", "windowMenu", "viewMenu", "reload", "forceReload"]) {
      expect(roles).not.toContain(taken);
    }
    expect(all.map((item) => item.accelerator).filter(Boolean)).toEqual([]);
  });
});
