import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_PUBLIC_IP } from "../../src/core/providers/fake/test-cloud";
import { startFakeCloud } from "./fake-cloud";
import {
  configureApp,
  launchApp,
  newSession,
  runningSession,
  terminalText,
  type LaunchedApp,
} from "./helpers";

let app: LaunchedApp;
/** What a test made for itself, cleaned up after the app closes. */
let cleanups: (() => Promise<void> | void)[] = [];

test.beforeEach(async () => {
  app = await launchApp();
  await configureApp(app);
});

test.afterEach(async () => {
  await app.close();
  for (const cleanup of cleanups) await cleanup();
  cleanups = [];
});

/** Asks the app to quit, as the menu, Alt+F4 or the dock would. */
function requestQuit() {
  return app.electron.evaluate(({ app: electronApp }) => electronApp.quit());
}

// Spec 0001 AC-17: quitting says how many sessions keep running; Cancel keeps the app open
test("quitting with sessions running gives the count, and Cancel keeps the app open", async () => {
  const page = app.window;
  await runningSession(page, "ccc-test/demo");
  await runningSession(page, "ccc-test/other");

  await requestQuit();
  const dialog = page.getByRole("dialog", { name: "Quit with 2 sessions running?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("2 sessions keep running");
  await expect(dialog).toContainText("costing money");
  await expect(dialog).toContainText("reopen");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(500);
  expect(
    await app.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(1);

  // Closing the window is quitting too.
  await app.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(
    await app.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(1);
});

// Spec 0001 AC-17: Quit closes the app and leaves the sessions running
test("Quit closes the app, and the session keeps running", async () => {
  const page = app.window;
  const { sessionId } = await runningSession(page, "ccc-test/demo");
  await requestQuit();
  const dialog = page.getByRole("dialog", { name: "Quit with 1 session running?" });
  await expect(dialog).toContainText("1 session keeps running");
  const exited = app.electron.waitForEvent("close");
  // The app is gone before the click returns, which Playwright reports as the page closing.
  await dialog
    .getByRole("button", { name: "Quit" })
    .click()
    .catch((err: Error) => expect(err.message).toMatch(/closed/));
  await exited;
  // The session keeps running in the cloud, for the next start to reopen.
  expect(app.cloud.provider.sessionIds()).toEqual([sessionId]);
  expect(app.cloud.provider.powerState(sessionId)).toBe("running");
});

// Spec 0001 AC-17: a session still starting has a VM costing money, so quitting asks first
test("quitting while a session is still starting asks, and Cancel lets it finish", async () => {
  const page = app.window;
  // The VM refuses SSH from this computer until the rule names its IP again: the start waits.
  app.cloud.provider.sshAllowedFrom = "198.51.100.99";
  const { panel } = await newSession(page, "ccc-test/demo");

  await requestQuit();
  const dialog = page.getByRole("dialog", { name: "Quit with 1 session running?" });
  // Updated: the sentence also covers failed sessions whose VM is still there (T36).
  await expect(dialog).toContainText("1 session is still starting or being deleted");
  await expect(dialog).toContainText("Its VM keeps costing money until you start the app again");
  await expect(dialog).not.toContainText("reopen");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();

  // The start goes on: the app's next try gets through.
  app.cloud.provider.sshAllowedFrom = TEST_PUBLIC_IP;
  await expect(terminalText(panel)).toContainText("Fake Claude Code", { timeout: 20_000 });
});

// Spec 0001 AC-17: an orphan's VM keeps costing money until its tab is closed, so quitting asks
test("quitting with only an orphan tab asks, and names it", async () => {
  // This test starts the app twice on its own profile and cloud.
  await app.close();
  const cloud = await startFakeCloud();
  const userData = mkdtempSync(join(tmpdir(), "ccc-e2e-"));
  cleanups.push(
    () => cloud.close(),
    () => rmSync(userData, { recursive: true, force: true }),
  );
  app = await launchApp({ userData, cloud });
  await configureApp(app);
  const account = cloud.provider.lastPrepared;
  expect(account).toBeDefined();
  // A VM this installation made that this computer has no record of.
  cloud.provider.seedVm({ ...account!, sessionId: "orphan01" });
  await app.close();

  app = await launchApp({ userData, cloud });
  const page = app.window;
  const tab = page.getByRole("tab");
  await expect(tab).toHaveCount(1, { timeout: 20_000 });
  const name = (await tab.textContent()) ?? "";

  await requestQuit();
  const dialog = page.getByRole("dialog", { name: "Quit with 1 session running?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`The tab ${name} is a VM this computer has no record of`);
  await expect(dialog).toContainText("keeps running, costing money, until you close that tab");
  await expect(dialog).not.toContainText("reopen");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

// Spec 0001 AC-17: with no session running, the app quits without asking
test("with no session running, quitting doesn't ask", async () => {
  const exited = app.electron.waitForEvent("close");
  await requestQuit();
  await exited;
});
