import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
// ssh2 is CommonJS: the ESM main process sees its exports only through the default import.
import ssh2, { type SFTPWrapper } from "ssh2";

const { STATUS_CODE } = ssh2.utils.sftp;

export type EntryKind = "file" | "dir" | "link";

function attrsFor(kind: EntryKind, size = 0) {
  const mode = kind === "dir" ? 0o040755 : kind === "link" ? 0o120777 : 0o100644;
  const now = Math.floor(Date.now() / 1000);
  return { mode, uid: 1000, gid: 1000, size, atime: now, mtime: now };
}

/** A remote absolute path as a local one under root, or undefined if it tries to leave root. */
export function localPath(root: string, remote: string): string | undefined {
  const parts = remote.split("/").filter(Boolean);
  if (parts.some((p) => p === ".." || p === "." || p.includes("\\"))) return undefined;
  return join(root, ...parts);
}

/**
 * A read-only SFTP server over a local folder, mapped to the remote "/". Enough for the app's
 * transcript download. `extraEntries` lets tests list entries a hostile VM might send.
 */
export function serveSftp(
  sftp: SFTPWrapper,
  root: string,
  extraEntries: Record<string, { filename: string; kind: EntryKind }[]> = {},
): void {
  const handles = new Map<string, { path: string; dir: boolean; sent: boolean }>();
  let next = 0;
  const newHandle = (path: string, dir: boolean) => {
    const handle = Buffer.from(String(next++));
    handles.set(handle.toString(), { path, dir, sent: false });
    return handle;
  };
  const stat = (id: number, path: string) => {
    const local = localPath(root, path);
    if (!local || !existsSync(local)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    const st = statSync(local);
    sftp.attrs(id, attrsFor(st.isDirectory() ? "dir" : "file", st.size));
  };
  sftp.on("REALPATH", (id, path) => {
    sftp.name(id, [{ filename: path, longname: path, attrs: attrsFor("dir") }]);
  });
  sftp.on("OPENDIR", (id, path) => {
    const local = localPath(root, path);
    if (!local || !existsSync(local)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    sftp.handle(id, newHandle(path, true));
  });
  sftp.on("READDIR", (id, handle) => {
    const h = handles.get(handle.toString());
    if (!h || !h.dir) return sftp.status(id, STATUS_CODE.FAILURE);
    if (h.sent) return sftp.status(id, STATUS_CODE.EOF);
    h.sent = true;
    const local = localPath(root, h.path)!;
    const real = readdirSync(local).map((filename) => {
      const st = statSync(join(local, filename));
      return {
        filename,
        longname: filename,
        attrs: attrsFor(st.isDirectory() ? "dir" : "file", st.size),
      };
    });
    const extra = (extraEntries[h.path] ?? []).map((e) => ({
      filename: e.filename,
      longname: e.filename,
      attrs: attrsFor(e.kind, 10),
    }));
    sftp.name(id, [...real, ...extra]);
  });
  sftp.on("OPEN", (id, path) => {
    const local = localPath(root, path);
    if (!local || !existsSync(local)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    sftp.handle(id, newHandle(path, false));
  });
  sftp.on("STAT", stat);
  sftp.on("LSTAT", stat);
  sftp.on("FSTAT", (id, handle) => {
    const h = handles.get(handle.toString());
    return h ? stat(id, h.path) : sftp.status(id, STATUS_CODE.FAILURE);
  });
  sftp.on("READ", (id, handle, offset, length) => {
    const h = handles.get(handle.toString());
    const local = h && localPath(root, h.path);
    if (!local) return sftp.status(id, STATUS_CODE.FAILURE);
    const data = readFileSync(local);
    if (offset >= data.length) return sftp.status(id, STATUS_CODE.EOF);
    sftp.data(id, data.subarray(offset, offset + length));
  });
  sftp.on("CLOSE", (id, handle) => {
    handles.delete(handle.toString());
    sftp.status(id, STATUS_CODE.OK);
  });
}
