import { join } from "node:path";
import type { DownloadResult } from "../ssh/download";
import type { SshConnection } from "../ssh/connection";

/** Every VM keeps repos at the same path, so a transcript resumes on any VM (docs/design.md). */
export function remoteRepoDir(repo: string): string {
  return `/home/dev/work/${repo}`;
}

/** Claude Code's folder name for a project: its path, with every other character a dash. */
export function claudeProjectKey(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

export function remoteTranscriptDir(repo: string): string {
  return `/home/dev/.claude/projects/${claudeProjectKey(remoteRepoDir(repo))}`;
}

/**
 * A transcript file with `redact` applied to its text. A file that isn't UTF-8 is read byte for
 * byte (latin1), so it's written back unchanged except where a secret was.
 */
export function redactTranscriptFile(data: Buffer, redact: (text: string) => string): Buffer {
  let utf8 = true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    utf8 = false;
  }
  const encoding = utf8 ? "utf8" : "latin1";
  return Buffer.from(redact(data.toString(encoding)), encoding);
}

/** SFTP's "no such file". */
const NO_SUCH_FILE = 2;

/**
 * Copies the session's Claude Code transcripts to `<transcriptsDir>/<session name>/` (AC-11), with
 * the session's secrets removed as they're written (AC-3). Claude Code writes none until the first
 * prompt; then there's nothing to copy.
 */
export async function saveTranscript(
  connection: SshConnection,
  repo: string,
  transcriptsDir: string,
  sessionName: string,
  redact: (text: string) => string,
): Promise<DownloadResult> {
  try {
    return await connection.download(remoteTranscriptDir(repo), join(transcriptsDir, sessionName), {
      transform: (data) => redactTranscriptFile(data, redact),
    });
  } catch (err) {
    if ((err as { code?: unknown }).code === NO_SUCH_FILE) return { files: [], refused: [] };
    throw err;
  }
}
