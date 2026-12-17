import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IpcEventLike } from "./ipc-handlers";

export interface AppPage {
  /** The renderer's index.html, which a build loads. */
  rendererIndex: string;
  /** The dev server's URL, in `pnpm dev` only. */
  devUrl?: string;
  /** Paths are case-sensitive on Linux, and usually not on Windows or macOS. */
  platform: NodeJS.Platform;
}

/**
 * Only the app's own page may use the IPC channels: the dev server's origin in development, and
 * otherwise the renderer's index.html. Anything else, or a URL that doesn't parse, is refused.
 */
export function trustedSender(page: AppPage): (event: IpcEventLike) => boolean {
  const same = (a: string, b: string) =>
    page.platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase();
  const index = resolve(page.rendererIndex);
  return (event) => {
    const url = event.senderFrame?.url;
    if (!url) return false;
    try {
      const parsed = new URL(url);
      if (page.devUrl) return parsed.origin === new URL(page.devUrl).origin;
      if (parsed.protocol !== "file:") return false;
      return same(resolve(fileURLToPath(parsed)), index);
    } catch {
      return false;
    }
  };
}
