import type { Availability, Encryptor } from "../core/secrets/secret-store";

/** The parts of Electron's safeStorage this uses, so it can be tested without Electron. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plain: string): Buffer;
  decryptString(data: Buffer): string;
}

/**
 * Encrypts with the operating system's keychain through Electron's safeStorage. On Linux without
 * a keyring, Electron falls back to a fixed key ("basic_text"), which protects nothing: that
 * counts as unavailable, so the app refuses to save secrets and says why (AC-3).
 */
export function safeStorageEncryptor(
  storage: SafeStorageLike,
  platform: NodeJS.Platform,
): Encryptor {
  return {
    availability(): Availability {
      if (!storage.isEncryptionAvailable()) {
        return { available: false, reason: "This computer's keychain isn't available to the app." };
      }
      if (platform === "linux" && storage.getSelectedStorageBackend?.() === "basic_text") {
        return {
          available: false,
          reason:
            "No keyring is available, so credentials would be stored unencrypted. Install and unlock a keyring (GNOME Keyring or KWallet), then start the app again.",
        };
      }
      return { available: true };
    },
    encrypt: (plain) => storage.encryptString(plain),
    decrypt: (data) => storage.decryptString(data),
  };
}
