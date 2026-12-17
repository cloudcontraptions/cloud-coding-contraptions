import { chmodSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Deletes a folder. On Windows, Node's rmSync refuses read-only files, and git writes its objects
 * read-only, so every file is made writable first.
 */
export function removeTree(dir: string): void {
  if (!existsSync(dir)) return;
  if (process.platform === "win32") {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) chmodSync(join(entry.parentPath, entry.name), 0o666);
    }
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
