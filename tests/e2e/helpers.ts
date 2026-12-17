import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloud, type FakeCloud } from "./fake-cloud";

export interface LaunchedApp {
  electron: ElectronApplication;
  window: Page;
  userData: string;
  /** The fake cloud it uses. */
  cloud: FakeCloud;
  close(): Promise<void>;
}

export interface LaunchOptions {
  /** Reuse a profile folder (to restart the app on the same data). */
  userData?: string;
  /** Extra command-line switches for Electron. */
  args?: string[];
  /** Extra environment variables. */
  env?: Record<string, string>;
  /** A fake cloud to share with a later start (the caller closes it). Otherwise a new one. */
  cloud?: FakeCloud;
}

/** Starts the built app (out/main) with a throwaway profile and the test fakes switched on. */
export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  const userData = options.userData ?? mkdtempSync(join(tmpdir(), "ccc-e2e-"));
  const cloud = options.cloud ?? (await startFakeCloud());
  const app = await electron.launch({
    args: [join(process.cwd(), "out", "main", "index.js"), ...(options.args ?? [])],
    env: {
      ...(process.env as Record<string, string>),
      CCC_TEST_FAKES: "1",
      CCC_TEST_USER_DATA: userData,
      CCC_TEST_FAKE_CLOUD: cloud.url,
      ...options.env,
    },
  });
  const window = await app.firstWindow();
  await window.waitForLoadState("domcontentloaded");
  return {
    electron: app,
    window,
    userData,
    cloud,
    async close() {
      // app.exit skips the quit question (AC-17), which would hold the app open while sessions
      // run. The quit tests ask to quit themselves and answer it.
      await app.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
      await app.close().catch(() => undefined);
      if (!options.cloud) await cloud.close();
      if (!options.userData) rmSync(userData, { recursive: true, force: true });
    },
  };
}

/** The bridge the preload exposes, as the tests call it (they're type-checked without the DOM). */
interface Bridge {
  ccc: {
    invoke(channel: string, request?: unknown): Promise<{ kind: string; value?: { ok?: boolean } }>;
  };
}

/** Chooses how Claude Code signs in, saving nothing else, as Settings would. */
export async function chooseClaudeAuth(
  app: LaunchedApp,
  claudeAuth: "api-key" | "subscription",
): Promise<void> {
  const result = await app.window.evaluate(
    (claudeAuth) =>
      (globalThis as unknown as Bridge).ccc.invoke("secrets:save", {
        githubAuth: "token",
        claudeAuth,
      }),
    claudeAuth,
  );
  if (result.kind !== "ok" || !result.value?.ok) {
    throw new Error(`secrets:save failed: ${JSON.stringify(result)}`);
  }
}

/**
 * Saves working Settings and credentials through the app's own IPC, as Settings would. Claude
 * Code signs in with an API key unless the subscription is asked for (then no key is saved).
 */
export async function configureApp(
  app: LaunchedApp,
  options: { claudeAuth?: "api-key" | "subscription" } = {},
): Promise<void> {
  const claudeAuth = options.claudeAuth ?? "api-key";
  await app.window.evaluate(async (claudeAuth) => {
    const { ccc } = globalThis as unknown as Bridge;
    const steps: [string, unknown][] = [
      [
        "secrets:save",
        {
          githubAuth: "token",
          // Updated: how Claude Code signs in is saved with the credentials (spec 0002).
          claudeAuth,
          ...(claudeAuth === "api-key" && { anthropicApiKey: "sk-ant-api03-e2eTestKey" }),
          githubToken: "github_pat_e2eTestToken",
        },
      ],
      [
        "settings:save",
        {
          subscriptionId: "00000000-0000-0000-0000-00000000fa6e",
          region: "local",
          vmSize: "Standard_D8as_v5",
          idleMinutes: 120,
          githubAuth: "token",
        },
      ],
    ];
    for (const [channel, request] of steps) {
      const result = await ccc.invoke(channel, request);
      if (result.kind !== "ok" || !result.value?.ok) {
        throw new Error(`${channel} failed: ${JSON.stringify(result)}`);
      }
    }
  }, claudeAuth);
}

export const mac = process.platform === "darwin";

/** The platform's shortcuts, as Playwright names the keys. */
export const keys = {
  newSession: mac ? "Meta+T" : "Control+Shift+T",
  closeTab: mac ? "Meta+W" : "Control+Shift+W",
  nextTab: "Control+Tab",
  previousTab: "Control+Shift+Tab",
};

export interface OpenedTab {
  tab: Locator;
  name: string;
  sessionId: string;
  panel: Locator;
}

/** Opens a session for a repo through New session, and returns its tab. */
export async function newSession(
  page: Page,
  repo: string,
  how: "button" | "keys" = "button",
): Promise<OpenedTab> {
  const tabIds = () => page.getByRole("tab").evaluateAll((tabs) => tabs.map((t) => t.id));
  const before = await tabIds();
  if (how === "keys") await page.keyboard.press(keys.newSession);
  else await page.getByRole("button", { name: "New session" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: repo }).check();
  await dialog.getByRole("button", { name: "Open session" }).click();
  await expect(dialog).toBeHidden();
  // The new tab, once it's selected: until then the tab selected before still is (T42).
  let id = "";
  await expect
    .poll(async () => {
      const selected = await page
        .getByRole("tab", { selected: true })
        .evaluateAll((tabs) => tabs.map((t) => t.id));
      id = selected.find((s) => !before.includes(s)) ?? "";
      return id;
    })
    .not.toBe("");
  const tab = page.locator(`[role="tab"]#${id}`);
  await expect(tab).toHaveText(/-[a-z0-9]{4}$/);
  const name = (await tab.textContent()) ?? "";
  const sessionId = id.replace(/^tab-/, "");
  return { tab, name, sessionId, panel: page.getByRole("tabpanel", { name }) };
}

/** The terminal's text (test mode uses xterm.js's DOM renderer). */
export function terminalText(panel: Locator): Locator {
  return panel.locator(".xterm-rows");
}

/** Opens a session and waits for Claude Code's banner in its terminal. */
export async function runningSession(page: Page, repo: string): Promise<OpenedTab> {
  const opened = await newSession(page, repo);
  await expect(terminalText(opened.panel)).toContainText("Fake Claude Code", { timeout: 20_000 });
  return opened;
}
