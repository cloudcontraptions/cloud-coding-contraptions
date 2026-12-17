import type { MenuItemConstructorOptions } from "electron";

/**
 * The app's menu. Electron's default menu binds Ctrl+W (close the window), Ctrl+R (reload) and
 * more, which the terminal needs. So Windows and Linux get no menu bar at all. macOS keeps the
 * app menu (Quit) and the Edit menu, because macOS routes Cmd+C and Cmd+V through it, and leaves
 * Cmd+T and Cmd+W to the app's own shortcuts.
 */
export function menuTemplate(platform: NodeJS.Platform): MenuItemConstructorOptions[] | null {
  if (platform !== "darwin") return null;
  return [
    { role: "appMenu" },
    { role: "editMenu" },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
    },
  ];
}
