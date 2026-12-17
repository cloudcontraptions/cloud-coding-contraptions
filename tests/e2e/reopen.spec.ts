import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloud, type FakeCloud } from "./fake-cloud";
import { configureApp, launchApp, runningSession, terminalText, type LaunchedApp } from "./helpers";

let cloud: FakeCloud;
let userData: string;
let app: LaunchedApp | undefined;

test.beforeEach(async () => {
  cloud = await startFakeCloud();
  userData = mkdtempSync(join(tmpdir(), "ccc-e2e-"));
});

test.afterEach(async () => {
  await app?.close();
  await cloud.close();
  rmSync(userData, { recursive: true, force: true });
});

/** The highest "tick N" the fake Claude Code has printed in a terminal. */
function lastTick(text: string): number {
  const ticks = [...text.matchAll(/tick (\d+)/g)].map((m) => Number(m[1]));
  return ticks.length ? Math.max(...ticks) : 0;
}

// Spec 0001 AC-12: after a crash, the next start reopens the tab on the same Claude Code, which
// kept working meanwhile, showing its current screen
test("killing the app and starting it again reopens the tab, attached, with the current screen", async () => {
  app = await launchApp({ userData, cloud });
  await configureApp(app);
  const { name, sessionId, panel } = await runningSession(app.window, "ccc-test/demo");
  await panel.locator(".xterm").click();
  await app.window.keyboard.type("before the crash");
  await app.window.keyboard.press("Enter");
  await expect(terminalText(panel)).toContainText("You said: before the crash");
  const tickBefore = lastTick((await terminalText(panel).textContent()) ?? "");

  // A crash: no quit question, no shutdown.
  app.electron.process().kill("SIGKILL");
  await app.close();
  app = undefined;
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect(cloud.provider.powerState(sessionId)).toBe("running");

  app = await launchApp({ userData, cloud });
  const tab = app.window.getByRole("tab", { name });
  await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
  const reopened = app.window.getByRole("tabpanel", { name });
  await expect(terminalText(reopened)).toContainText("You said: before the crash", {
    timeout: 20_000,
  });
  // The ticks went on while the app was gone: the same Claude Code, not a new one.
  await expect
    .poll(async () => lastTick((await terminalText(reopened).textContent()) ?? ""))
    .toBeGreaterThan(tickBefore + 2);
  await expect(terminalText(reopened)).not.toContainText("(continued)");

  await reopened.locator(".xterm").click();
  await app.window.keyboard.type("after the restart");
  await app.window.keyboard.press("Enter");
  await expect(terminalText(reopened)).toContainText("You said: after the restart");
});

// Spec 0001 AC-12: quitting with "Quit" reopens the same way
test("quitting and starting again reopens every running session", async () => {
  app = await launchApp({ userData, cloud });
  await configureApp(app);
  const first = await runningSession(app.window, "ccc-test/demo");
  const second = await runningSession(app.window, "ccc-test/other");
  const exited = app.electron.waitForEvent("close");
  await app.electron.evaluate(({ app: electronApp }) => electronApp.quit());
  await app.window
    .getByRole("dialog", { name: "Quit with 2 sessions running?" })
    .getByRole("button", { name: "Quit" })
    .click()
    .catch((err: Error) => expect(err.message).toMatch(/closed/));
  await exited;
  await app.close();
  app = undefined;

  app = await launchApp({ userData, cloud });
  await expect(app.window.getByRole("tab")).toHaveText([first.name, second.name], {
    timeout: 20_000,
  });
  await expect(terminalText(app.window.getByRole("tabpanel", { name: first.name }))).toContainText(
    "Fake Claude Code in ccc-test/demo",
    { timeout: 20_000 },
  );
});
