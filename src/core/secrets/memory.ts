import {
  checkSecretName,
  SecretsUnavailableError,
  type Availability,
  type Secrets,
} from "./secret-store";

/** Secrets kept in memory: for tests and the test-only fakes. */
export class MemorySecrets implements Secrets {
  private readonly values = new Map<string, string>();

  constructor(private readonly available = true) {}

  availability(): Availability {
    return this.available
      ? { available: true }
      : { available: false, reason: "No keyring is available." };
  }

  get(name: string): string | undefined {
    checkSecretName(name);
    return this.values.get(name);
  }

  set(name: string, value: string): void {
    checkSecretName(name);
    const availability = this.availability();
    if (!availability.available) throw new SecretsUnavailableError(availability.reason);
    this.values.set(name, value);
  }

  has(name: string): boolean {
    checkSecretName(name);
    return this.values.has(name);
  }

  delete(name: string): void {
    checkSecretName(name);
    this.values.delete(name);
  }

  getJson<T>(name: string): T | undefined {
    const raw = this.get(name);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }

  setJson(name: string, value: unknown): void {
    this.set(name, JSON.stringify(value));
  }
}
