import { expect, test } from "@playwright/test";
import { configureApp, launchApp, runningSession, terminalText, type LaunchedApp } from "./helpers";

let app: LaunchedApp;

test.beforeEach(async () => {
  app = await launchApp();
  await configureApp(app);
});

test.afterEach(async () => {
  await app.close();
});

/** The VM stops itself, as its idle check does when the limit passes. */
const idleStop = (sessionId: string) => app.cloud.provider.deallocateFromVm(sessionId);

// Spec 0001 AC-14: an idle session's VM stops, the tab says so, and Resume brings it back
test("a stopped session shows Stopped, and Resume brings Claude Code back", async () => {
  const page = app.window;
  const { tab, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  await idleStop(sessionId);

  await expect(panel.getByRole("heading", { name: /is stopped/ })).toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText("disk and work are kept");
  await expect(tab).toHaveAttribute("title", /stopped/);
  expect(app.cloud.provider.powerState(sessionId)).toBe("stopped");

  await panel.getByRole("button", { name: "Resume" }).click();
  await expect(terminalText(panel)).toContainText("Fake Claude Code (continued)", {
    timeout: 20_000,
  });
  expect(app.cloud.provider.powerState(sessionId)).toBe("running");
});

// Spec 0001 AC-14: a VM shut down without being deallocated is still billed, and its tab says so
test("a VM shut down from inside shows Stopped, saying Azure still bills it", async () => {
  const page = app.window;
  const { sessionId, panel } = await runningSession(page, "ccc-test/demo");
  await app.cloud.provider.stopVm(sessionId, { deallocate: false });

  await expect(panel.getByRole("heading", { name: /is stopped/ })).toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText("Azure still bills for its compute");
  await expect(panel).not.toContainText("no longer bills");
  await expect(panel.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Close session" })).toBeVisible();

  await panel.getByRole("button", { name: "Resume" }).click();
  await expect(terminalText(panel)).toContainText("Fake Claude Code (continued)", {
    timeout: 20_000,
  });
});

// Spec 0001 AC-14: Close session on a stopped session closes it when nothing is unsaved
test("Close session on a stopped session deletes it and closes the tab", async () => {
  const page = app.window;
  const { tab, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  await idleStop(sessionId);
  await expect(panel.getByRole("button", { name: "Close session" })).toBeVisible({
    timeout: 20_000,
  });
  await panel.getByRole("button", { name: "Close session" }).click();
  await expect(tab).toHaveCount(0, { timeout: 30_000 });
  expect(app.cloud.provider.sessionIds()).toEqual([]);
});
