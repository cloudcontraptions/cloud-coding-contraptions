import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeProvider } from "../../src/core/providers/fake/fake-provider";
import { serveFakeCloud } from "../../src/core/providers/fake/remote";
import { removeTree } from "../../src/core/providers/fake/remove-tree";
import { createTestCloud } from "../../src/core/providers/fake/test-cloud";

/** The test mode's fake cloud, in this test process, so it outlives the app it serves. */
export interface FakeCloud {
  /** For the app's CCC_TEST_FAKE_CLOUD. */
  url: string;
  provider: FakeProvider;
  /** The fake GitHub's bare repos: `<githubRoot>/<owner>/<name>.git`. */
  githubRoot: string;
  close(): Promise<void>;
}

export async function startFakeCloud(): Promise<FakeCloud> {
  const root = mkdtempSync(join(tmpdir(), "ccc-e2e-cloud-"));
  const { provider, githubRoot } = createTestCloud(root);
  const server = await serveFakeCloud(provider);
  return {
    url: server.url,
    provider,
    githubRoot,
    async close() {
      await server.close();
      await provider.shutdown();
      removeTree(root);
    },
  };
}
