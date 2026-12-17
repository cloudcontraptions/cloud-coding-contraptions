// ssh2 is CommonJS: the ESM main process sees its exports only through the default import.
import ssh2 from "ssh2";

export interface KeyPair {
  /** OpenSSH private key. A secret: kept only in the SecretStore. */
  privateKey: string;
  /** "ssh-ed25519 AAAA... comment" */
  publicKey: string;
}

/** An ed25519 public key blob: the type name and the 32-byte key, each with its length. */
const ED25519_BLOB_BYTES = 4 + "ssh-ed25519".length + 4 + 32;

/** Whether ssh2 can read both halves back, with the whole 32-byte public key. */
function wellFormed(pair: { private: string; public: string }): boolean {
  const privateKey = ssh2.utils.parseKey(pair.private);
  const publicKey = ssh2.utils.parseKey(pair.public);
  if (privateKey instanceof Error || publicKey instanceof Error) return false;
  const key = Array.isArray(publicKey) ? publicKey[0] : publicKey;
  return key?.getPublicSSH().length === ED25519_BLOB_BYTES;
}

/**
 * A new ed25519 key pair, used for a session's login key and for its VM's host key. ssh2's
 * generator drops a public key's leading zero byte (about 1 key in 256), and the result doesn't
 * parse, so such a pair is made again.
 */
export function generateKeyPair(comment: string): KeyPair {
  for (let attempt = 0; attempt < 20; attempt++) {
    const pair = ssh2.utils.generateKeyPairSync("ed25519", { comment });
    if (wellFormed(pair)) return { privateKey: pair.private, publicKey: pair.public.trim() };
  }
  throw new Error("Couldn't generate a valid SSH key");
}

/** The raw key inside an OpenSSH public key line, as a server presents it during the handshake. */
export function publicKeyBlob(publicKey: string): Buffer {
  const parsed = ssh2.utils.parseKey(publicKey);
  if (parsed instanceof Error) throw new Error(`Not a valid public key: ${parsed.message}`);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key) throw new Error("Not a valid public key");
  return key.getPublicSSH();
}
