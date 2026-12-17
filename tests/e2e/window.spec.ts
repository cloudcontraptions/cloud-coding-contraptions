import { expect, test } from "@playwright/test";
import { launchApp, type LaunchedApp } from "./helpers";

/** The browser globals these tests touch (the e2e tests are type-checked without the DOM lib). */
interface BrowserGlobals {
  location: { href: string };
  open(url: string): unknown;
}

let app: LaunchedApp;

test.beforeEach(async () => {
  app = await launchApp();
});

test.afterEach(async () => {
  await app.close();
});

test("the window is isolated from Node and the web", async () => {
  const prefs = await app.electron.evaluate(({ BrowserWindow }) => {
    // getLastWebPreferences exists at runtime but isn't in Electron's type definitions.
    const contents = BrowserWindow.getAllWindows()[0]!.webContents as unknown as {
      getLastWebPreferences(): Electron.WebPreferences | null;
    };
    const p = contents.getLastWebPreferences();
    return {
      contextIsolation: p?.contextIsolation,
      sandbox: p?.sandbox,
      nodeIntegration: p?.nodeIntegration,
      webSecurity: p?.webSecurity,
    };
  });
  expect(prefs).toEqual({
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
  });

  const page = app.window;
  expect(await page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe(
    "undefined",
  );
  expect(await page.evaluate(() => typeof (globalThis as { process?: unknown }).process)).toBe(
    "undefined",
  );
  const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', "content");
  expect(csp).toContain("default-src 'self'");
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
});

test("the window can't navigate away or open new windows", async () => {
  const page = app.window;
  const before = page.url();
  await page.evaluate(() => {
    (globalThis as unknown as BrowserGlobals).location.href = "https://example.com/";
  });
  await page.waitForTimeout(500);
  expect(page.url()).toBe(before);

  const opened = await page.evaluate(
    () => (globalThis as unknown as BrowserGlobals).open("https://example.com/") === null,
  );
  expect(opened).toBe(true);
  const count = await app.electron.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
  );
  expect(count).toBe(1);
});
