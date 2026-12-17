import { join } from "node:path";
import { ensureFakeGitHub, FAKE_REPOS } from "./fake-github";
import { FakeProvider } from "./fake-provider";

/** The computer's public IP in the app's test mode: a documentation address. */
export const TEST_PUBLIC_IP = "203.0.113.7";

/** Who the test mode's Azure CLI is signed in as. */
export const TEST_ACCOUNT = {
  objectId: "00000000-0000-0000-0000-0000000000a1",
  tenantId: "fake-tenant",
  displayName: "test-developer@example.com",
};

/**
 * The fake cloud the app's test mode uses, with a fake GitHub holding FAKE_REPOS. It runs inside
 * the app for `pnpm dev`, or in the end-to-end tests' own process (./remote.ts).
 */
export function createTestCloud(root: string): { provider: FakeProvider; githubRoot: string } {
  const githubRoot = join(root, "github");
  const provider = new FakeProvider({
    root,
    githubBase: ensureFakeGitHub(githubRoot, FAKE_REPOS),
    account: TEST_ACCOUNT,
    // Slow enough to see each step.
    setupStepMs: 300,
    claudeTickMs: 1_000,
    clientIp: () => TEST_PUBLIC_IP,
  });
  return { provider, githubRoot };
}
