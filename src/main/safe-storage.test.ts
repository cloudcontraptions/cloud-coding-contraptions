import { describe, expect, it } from "vitest";
import { safeStorageEncryptor, type SafeStorageLike } from "./safe-storage";

function fakeSafeStorage(
  available: boolean,
  backend = "gnome_libsecret",
): SafeStorageLike & { backendAsked: number } {
  const fake = {
    backendAsked: 0,
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => {
      fake.backendAsked++;
      return backend;
    },
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain).toString("base64")}`),
    decryptString: (data: Buffer) => Buffer.from(data.toString().slice(4), "base64").toString(),
  };
  return fake;
}

describe("the safeStorage encryptor", () => {
  // Spec 0001 AC-3: on Linux without a keyring, Electron falls back to a fixed key: that's no protection
  it("counts Linux's basic_text backend as unavailable, saying why", () => {
    const encryptor = safeStorageEncryptor(fakeSafeStorage(true, "basic_text"), "linux");
    const availability = encryptor.availability();
    expect(availability).toMatchObject({ available: false });
    expect(!availability.available && availability.reason).toMatch(/keyring/i);
  });

  it("accepts a real keyring on Linux", () => {
    for (const backend of ["gnome_libsecret", "kwallet5", "kwallet6"]) {
      expect(safeStorageEncryptor(fakeSafeStorage(true, backend), "linux").availability()).toEqual({
        available: true,
      });
    }
  });

  it("uses the keychain on Windows and macOS without asking for a backend", () => {
    for (const platform of ["win32", "darwin"] as const) {
      const storage = fakeSafeStorage(true);
      expect(safeStorageEncryptor(storage, platform).availability()).toEqual({ available: true });
      expect(storage.backendAsked).toBe(0);
    }
  });

  it("is unavailable when Electron can't encrypt at all", () => {
    expect(safeStorageEncryptor(fakeSafeStorage(false), "darwin").availability()).toMatchObject({
      available: false,
    });
  });

  it("encrypts and decrypts through safeStorage", () => {
    const encryptor = safeStorageEncryptor(fakeSafeStorage(true), "win32");
    const data = encryptor.encrypt("sk-ant-secret");
    expect(data.toString()).not.toContain("sk-ant-secret");
    expect(encryptor.decrypt(data)).toBe("sk-ant-secret");
  });
});
