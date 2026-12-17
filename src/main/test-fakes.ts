import { join } from "node:path";
import type { GhTokenResult } from "../core/github/github";
import { FAKE_IDENTITY, FAKE_REPOS } from "../core/providers/fake/fake-github";
import { RemoteFakeProvider } from "../core/providers/fake/remote";
import { createTestCloud, TEST_PUBLIC_IP } from "../core/providers/fake/test-cloud";
import type { CloudProvider } from "../core/providers/provider";

/**
 * The cloud, GitHub and IP lookup the app uses in test mode (CCC_TEST_FAKES=1, unpackaged only).
 * The end-to-end tests run the fake cloud in their own process, so it outlives the app, and pass
 * its URL in CCC_TEST_FAKE_CLOUD. Without it, the fake cloud runs in here, under the profile.
 */
export function createTestFakes(userData: string) {
  const remote = process.env.CCC_TEST_FAKE_CLOUD;
  const provider: CloudProvider = remote
    ? new RemoteFakeProvider(remote)
    : createTestCloud(join(userData, "fake-cloud")).provider;
  const fakes = {
    provider,
    publicIp: { get: async () => TEST_PUBLIC_IP },
    /** What `gh auth token` gives. */
    cliToken: { ok: true, token: "gho_FAKEtestTOKENfakeTESTtoken0000" } as GhTokenResult,
    github: {
      identity: async () => FAKE_IDENTITY,
      cliToken: async () => fakes.cliToken,
      repos: async (_token: string, query?: string) =>
        FAKE_REPOS.filter((r) => !query || r.includes(query.toLowerCase())).map((fullName) => ({
          fullName,
        })),
    },
  };
  return fakes;
}
