import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FileEntry, SFTPWrapper } from "ssh2";

/** File types from the mode bits the VM reports. */
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;
const kind = (mode: number) =>
  (mode & S_IFMT) === S_IFDIR
    ? "dir"
    : (mode & S_IFMT) === S_IFREG
      ? "file"
      : (mode & S_IFMT) === S_IFLNK
        ? "link"
        : "other";

export interface DownloadResult {
  /** Files written, relative to the local folder, with "/" separators. */
  files: string[];
  /** Entries the VM listed but the app refused: unsafe names and links. */
  refused: string[];
}

/** Everything read from the VM is untrusted: a name must stay inside its folder. */
function safeName(name: string): boolean {
  return (
    name.length > 0 && name.length <= 255 && name !== "." && name !== ".." && !/[/\\\0:]/.test(name)
  );
}

export interface DownloadOptions {
  /** At most this many bytes in total. */
  maxBytes?: number;
  /**
   * Changes each file before it's written, to remove secrets for example. The file is read into
   * memory first, so what it changes never reaches the disk.
   */
  transform?: (data: Buffer) => Buffer;
}

/**
 * A file's bytes, failing once they pass `limit`: the size the VM reported isn't trusted. Through
 * `pipeline`, so it ends once the file's SFTP handle is closed too.
 */
async function readAll(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  await pipeline(
    stream,
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        length += chunk.length;
        if (length > limit) return done(new Error("The folder is larger than the limit"));
        chunks.push(chunk);
        done();
      },
    }),
  );
  return Buffer.concat(chunks);
}

function readdir(sftp: SFTPWrapper, path: string): Promise<FileEntry[]> {
  return new Promise((ok, fail) => sftp.readdir(path, (err, list) => (err ? fail(err) : ok(list))));
}

/**
 * Copies a folder from the VM, recursively. Refuses links, names that could escape the folder, and
 * more than `maxBytes` in total.
 */
export async function downloadFolder(
  sftp: SFTPWrapper,
  remoteDir: string,
  localDir: string,
  { maxBytes = 1024 * 1024 * 1024, transform }: DownloadOptions = {},
): Promise<DownloadResult> {
  const result: DownloadResult = { files: [], refused: [] };
  const root = resolve(localDir);
  let total = 0;

  async function walk(remote: string, relative: string[]): Promise<void> {
    const entries = await readdir(sftp, remote);
    // Only once the VM's folder exists: a missing one leaves nothing behind.
    if (relative.length === 0) mkdirSync(root, { recursive: true });
    for (const entry of entries) {
      const { filename, attrs } = entry;
      const type = kind(attrs.mode);
      if ((filename === "." || filename === "..") && type === "dir") continue;
      if (!safeName(filename) || type === "link") {
        result.refused.push(filename);
        continue;
      }
      const parts = [...relative, filename];
      const target = resolve(root, ...parts);
      if (!target.startsWith(root + sep)) {
        result.refused.push(filename);
        continue;
      }
      const remotePath = `${remote.replace(/\/$/, "")}/${filename}`;
      if (type === "dir") {
        await walk(remotePath, parts);
      } else if (type === "file") {
        total += attrs.size;
        if (total > maxBytes) throw new Error(`The folder is larger than ${maxBytes} bytes`);
        mkdirSync(resolve(target, ".."), { recursive: true });
        if (transform) {
          const data = await readAll(
            sftp.createReadStream(remotePath),
            maxBytes - total + attrs.size,
          );
          writeFileSync(target, transform(data), { mode: 0o600 });
        } else {
          await pipeline(
            sftp.createReadStream(remotePath),
            createWriteStream(target, { mode: 0o600 }),
          );
        }
        result.files.push(parts.join("/"));
      } else {
        result.refused.push(filename);
      }
    }
  }

  await walk(remoteDir, []);
  return result;
}
