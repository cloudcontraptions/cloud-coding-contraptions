import { describe, expect, it } from "vitest";
import { isPublicIPv4, PublicIpLookup } from "./public-ip";

function fakeFetch(answers: Record<string, () => Response | Promise<Response>>) {
  const urls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const answer = answers[url];
    if (!answer) throw new TypeError("fetch failed");
    return answer();
  }) as typeof globalThis.fetch;
  return { fetch, urls };
}

const IPIFY = "https://api.ipify.org/";
const AMAZON = "https://checkip.amazonaws.com/";

describe("public IP lookup", () => {
  // Spec 0001 AC-16: the app finds the computer's public IP for the SSH rule
  it("asks ipify", async () => {
    const { fetch, urls } = fakeFetch({ [IPIFY]: () => new Response("203.0.113.7") });
    expect(await new PublicIpLookup({ fetch }).get()).toBe("203.0.113.7");
    expect(urls).toEqual([IPIFY]);
  });

  it("falls back to Amazon's checkip when ipify fails or answers nonsense", async () => {
    for (const ipify of [
      () => new Response("Service Unavailable", { status: 503 }),
      () => new Response("<html>captive portal</html>"),
      () => new Response("10.0.0.5"),
      () => {
        throw new TypeError("fetch failed");
      },
    ]) {
      const { fetch, urls } = fakeFetch({
        [IPIFY]: ipify,
        [AMAZON]: () => new Response("198.51.100.23\n"),
      });
      expect(await new PublicIpLookup({ fetch }).get()).toBe("198.51.100.23");
      expect(urls).toEqual([IPIFY, AMAZON]);
    }
  });

  it("fails when neither gives a public IPv4 address", async () => {
    const { fetch } = fakeFetch({
      [IPIFY]: () => new Response("::1"),
      [AMAZON]: () => new Response("192.168.1.10"),
    });
    await expect(new PublicIpLookup({ fetch }).get()).rejects.toThrow(/public IP/);
  });

  // Spec 0001 AC-16: a changed IP is noticed after the cache expires, or at once when forced
  it("keeps the answer for 60 seconds, unless asked to look again", async () => {
    let ip = "203.0.113.7";
    let now = 0;
    const { fetch, urls } = fakeFetch({ [IPIFY]: () => new Response(ip) });
    const lookup = new PublicIpLookup({ fetch, now: () => now });
    expect(await lookup.get()).toBe("203.0.113.7");
    ip = "203.0.113.99";
    now = 59_000;
    expect(await lookup.get()).toBe("203.0.113.7");
    now = 61_000;
    expect(await lookup.get()).toBe("203.0.113.99");
    ip = "203.0.113.100";
    expect(await lookup.get({ fresh: true })).toBe("203.0.113.100");
    expect(urls).toHaveLength(3);
  });

  it("knows public IPv4 addresses from the rest", () => {
    for (const ip of ["203.0.113.7", "8.8.8.8", "20.1.2.3"])
      expect(isPublicIPv4(ip), ip).toBe(true);
    for (const ip of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.1.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "1.2.3",
      "1.2.3.4.5",
      " 1.2.3.4",
    ]) {
      expect(isPublicIPv4(ip), ip).toBe(false);
    }
  });
});
