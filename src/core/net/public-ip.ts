import { isIPv4 } from "node:net";

/** A public IPv4 address: the only kind the SSH rule may name. */
export function isPublicIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const [a = 0, b = 0] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

/** Services that answer with the caller's IP as plain text: ipify first, then Amazon's. */
const SERVICES = ["https://api.ipify.org/", "https://checkip.amazonaws.com/"];
const CACHE_MS = 60_000;

export interface PublicIpOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

/** The computer's public IPv4 address, as the internet sees it, for the SSH rule. */
export class PublicIpLookup {
  private cached: { ip: string; at: number } | undefined;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;

  constructor(options: PublicIpOptions = {}) {
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
  }

  /** Cached for 60 seconds; `fresh` looks again, after a connection fails. */
  async get(options: { fresh?: boolean } = {}): Promise<string> {
    if (!options.fresh && this.cached && this.now() - this.cached.at < CACHE_MS)
      return this.cached.ip;
    for (const url of SERVICES) {
      try {
        const response = await this.fetch(url, { signal: AbortSignal.timeout(5_000) });
        if (!response.ok) continue;
        const ip = (await response.text()).trim();
        if (isPublicIPv4(ip)) {
          this.cached = { ip, at: this.now() };
          return ip;
        }
      } catch {
        // Try the next service.
      }
    }
    throw new Error(
      "Couldn't find this computer's public IP address. Check the internet connection.",
    );
  }
}
