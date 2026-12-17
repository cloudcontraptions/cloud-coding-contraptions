import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchApp, type LaunchedApp } from "./helpers";

const KEY = "sk-ant-api03-e2eSECRETkey0123456789abcdef";
const TOKEN = "github_pat_E2EsecretTOKEN0123456789abcdef";
const ENV_VALUE = "e2e-env-SECRET-value-0123456789";

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

function setSignIn(launched: LaunchedApp, signIn: LaunchedApp["cloud"]["provider"]["signIn"]) {
  launched.cloud.provider.signIn = signIn;
}

function fakeCloud(launched: LaunchedApp) {
  const { provider } = launched.cloud;
  return { sshAllowedFrom: provider.sshAllowedFrom ?? null, sessions: provider.sessionIds() };
}

async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Presses Tab until the element has the focus: the keyboard is the only input. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const focused = await target.evaluate(
      (el) =>
        el ===
        (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement,
    );
    if (focused) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${target.toString()}`);
}

/** Every file under a folder, with its bytes (the app must be closed, so none are locked). */
function filesUnder(root: string): { path: string; bytes: Buffer }[] {
  const files: { path: string; bytes: Buffer }[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.push({ path, bytes: readFileSync(path) });
  }
  return files;
}

// Spec 0001 AC-1: connecting Azure takes a subscription, a region and a size, and no Azure secret
test("Settings connects Azure with the CLI sign-in and shows the subscription", async () => {
  app = await launchApp();
  const dialog = await openSettings(app.window);
  await expect(dialog.getByText("test-developer@example.com")).toBeVisible();

  await dialog
    .getByLabel("Subscription", { exact: true })
    .selectOption({ label: "Fake subscription" });
  await dialog.getByLabel("Region").selectOption({ label: "This computer" });
  const size = dialog.getByLabel("VM size");
  await expect(size).toHaveValue("Standard_D8as_v5");
  await expect(size.locator("option:checked")).toContainText("suggested");

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("status")).toContainText("Connected");
  await expect(dialog.getByRole("status")).toContainText("Fake subscription");
  expect(fakeCloud(app)).toEqual({ sshAllowedFrom: "203.0.113.7", sessions: [] });

  // The only hidden fields are the Anthropic key and the GitHub token: nothing for Azure.
  // Updated: the key field shows once the key is chosen (spec 0002), and "Subscription" is
  // matched exactly, apart from "My Claude subscription".
  await dialog.getByRole("radio", { name: "An Anthropic API key" }).check();
  await expect(dialog.getByRole("textbox", { name: /azure|password|secret/i })).toHaveCount(0);
  const hidden = dialog.locator('input[type="password"]');
  await expect(hidden).toHaveCount(2);
  await expect(dialog.getByLabel("Anthropic API key", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await expect(dialog.getByLabel("GitHub token")).toHaveAttribute("type", "password");
});

// Spec 0001 AC-2: without an Azure sign-in, Settings says how to sign in and creates nothing
test("signed out, Settings shows the az login help and creates nothing", async () => {
  app = await launchApp();
  setSignIn(app, "not-installed");
  let dialog = await openSettings(app.window);
  await expect(dialog.getByText(/Install the Azure CLI/)).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  setSignIn(app, "not-signed-in");
  dialog = await openSettings(app.window);
  await expect(dialog.getByText("az login")).toBeVisible();
  // Updated: "Subscription" is matched exactly, apart from "My Claude subscription" (spec 0002).
  await expect(dialog.getByLabel("Subscription", { exact: true })).toHaveCount(0);
  await dialog.getByLabel("Idle limit (minutes)").fill("90");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Saved.", { exact: true })).toBeVisible();
  expect(fakeCloud(app)).toEqual({ sshAllowedFrom: null, sessions: [] });

  // Signing in and checking again offers the subscriptions.
  setSignIn(app, "signed-in");
  await dialog.getByRole("button", { name: "Check again" }).click();
  await expect(dialog.getByLabel("Subscription", { exact: true })).toBeVisible();
});

// Spec 0001, "Non-functional requirements": anything inside a session can read its tokens, so
// Settings recommends a GitHub token limited to chosen repos and an API key with a spend limit (T49)
test("Settings recommends a narrow GitHub token and an API key with a spend limit", async () => {
  app = await launchApp();
  const dialog = await openSettings(app.window);
  // Updated: the key field shows once the key is chosen (spec 0002).
  await dialog.getByRole("radio", { name: "An Anthropic API key" }).check();
  await expect(dialog.getByLabel("Anthropic API key", { exact: true })).toHaveAccessibleDescription(
    /spend limit.*anything running in a session can read it/,
  );
  await expect(dialog.getByLabel("GitHub token")).toHaveAccessibleDescription(
    /only the repositories you work on/,
  );
});

// Spec 0001 AC-3, AC-18: the key, the token and the variables are only ever stored encrypted
test("the key, token and variables appear in plain text in no profile file", async () => {
  const userData = mkdtempSync(join(tmpdir(), "ccc-e2e-"));
  try {
    app = await launchApp({ userData });
    const dialog = await openSettings(app.window);
    // Updated: the key field shows once the key is chosen (spec 0002).
    await dialog.getByRole("radio", { name: "An Anthropic API key" }).check();
    await dialog.getByLabel("Anthropic API key", { exact: true }).fill(KEY);
    await dialog.getByLabel("GitHub token").fill(TOKEN);
    await dialog.getByRole("button", { name: "Add variable" }).click();
    await dialog.getByLabel("Variable 1 name").fill("MY_SERVICE_TOKEN");
    await dialog.getByLabel("Variable 1 value").fill(ENV_VALUE);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByText("Saved.", { exact: true })).toBeVisible();
    await app.close();
    app = undefined;

    const secrets = [KEY, TOKEN, ENV_VALUE];
    const leaks: string[] = [];
    for (const { path, bytes } of filesUnder(userData)) {
      for (const secret of secrets) {
        const forms = [
          Buffer.from(secret, "utf8"),
          Buffer.from(secret, "utf16le"),
          Buffer.from(Buffer.from(secret).toString("base64")),
        ];
        if (forms.some((form) => bytes.includes(form)))
          leaks.push(`${path}: ${secret.slice(0, 12)}…`);
      }
    }
    expect(leaks).toEqual([]);

    // They were saved: the next start says so, without showing them.
    app = await launchApp({ userData });
    const reopened = await openSettings(app.window);
    await expect(reopened.getByLabel("Anthropic API key", { exact: true })).toHaveValue("");
    await expect(reopened.getByText(/^API key saved/)).toBeVisible();
    await expect(reopened.getByText(/^Token saved/)).toBeVisible();
    await expect(reopened.getByText(/^Variables saved/)).toBeVisible();
  } finally {
    await app?.close();
    app = undefined;
    rmSync(userData, { recursive: true, force: true });
  }
});

// Spec 0001 AC-3: on Linux, Electron's basic store has a fixed key, so the app refuses it
test("on Linux with no keyring, saving credentials is refused with the reason", async () => {
  test.skip(process.platform !== "linux", "The basic password store exists only on Linux");
  app = await launchApp({ args: ["--password-store=basic"] });
  const dialog = await openSettings(app.window);
  await expect(dialog.getByRole("alert")).toContainText(/keyring/i);
  // Updated: the key field shows only for the key (spec 0002), and the choice is saved with the
  // credentials, so it's disabled too.
  await expect(dialog.getByRole("radio", { name: "My Claude subscription" })).toBeDisabled();
  await expect(dialog.getByRole("radio", { name: "An Anthropic API key" })).toBeDisabled();
  await expect(dialog.getByLabel("GitHub token")).toBeDisabled();
});

// Spec 0001 AC-18: variables are checked, saved, replaced and cleared
test("variables for sessions are checked and saved", async () => {
  app = await launchApp();
  const dialog = await openSettings(app.window);
  await expect(dialog.getByText(/^No variables saved/)).toBeVisible();
  await dialog.getByRole("button", { name: "Add variable" }).click();
  await dialog.getByLabel("Variable 1 name").fill("1BAD");
  await dialog.getByLabel("Variable 1 value").fill("x");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/letters, digits and underscores/)).toBeVisible();
  await expect(dialog.getByText("Saved.", { exact: true })).toHaveCount(0);

  await dialog.getByLabel("Variable 1 name").fill("NPM_TOKEN");
  await dialog.getByRole("button", { name: "Add variable" }).click();
  await dialog.getByLabel("Variable 2 name").fill("NPM_TOKEN");
  await dialog.getByLabel("Variable 2 value").fill("y");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/used twice/)).toBeVisible();
  await dialog.getByRole("button", { name: "Remove variable 2" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/^Variables saved/)).toBeVisible();
  await expect(dialog.getByLabel("Variable 1 name")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Clear saved variables" }).click();
  await expect(dialog.getByText(/^No variables saved/)).toBeVisible();
});

// Spec 0001 AC-1: everything in Settings works from the keyboard alone
test("Settings works by keyboard only", async () => {
  app = await launchApp();
  const page = app.window;
  const settings = page.getByRole("button", { name: "Settings" });
  await tabTo(page, settings);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();

  // Waiting for a list to load isn't input: the keys still do all the choosing.
  // Updated: "Subscription" is matched exactly, apart from "My Claude subscription" (spec 0002).
  const subscription = dialog.getByLabel("Subscription", { exact: true });
  await expect(subscription.getByRole("option", { name: "Fake subscription" })).toHaveCount(1);
  await tabTo(page, subscription);
  await page.keyboard.type("Fake");
  const region = dialog.getByLabel("Region");
  await expect(region.getByRole("option", { name: "This computer" })).toHaveCount(1);
  await tabTo(page, region);
  await page.keyboard.type("This");
  await expect(dialog.getByLabel("VM size")).toHaveValue("Standard_D8as_v5");
  // Updated: the key is chosen first, by keyboard, to show its field (spec 0002).
  await tabTo(page, dialog.getByRole("radio", { name: "My Claude subscription" }));
  await page.keyboard.press("ArrowDown");
  await tabTo(page, dialog.getByLabel("Anthropic API key", { exact: true }));
  await page.keyboard.type(KEY);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("status")).toContainText("Connected");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();
});

const SUBSCRIPTION_HINT =
  "Sign in with /login in each new session's tab. Your Claude sign-in stays between Claude Code and Anthropic: the app never asks for it or keeps it. Claude Code keeps it on the session's VM until the session ends.";

// Spec 0002 AC-1: a new installation starts on "My Claude subscription", with its hint and no API
// key field; the field shows for the key; a saved choice is kept
test("a new installation signs in with the Claude subscription, and asks for a key only for the key", async () => {
  const userData = mkdtempSync(join(tmpdir(), "ccc-e2e-"));
  try {
    app = await launchApp({ userData });
    const dialog = await openSettings(app.window);
    const choice = dialog.getByRole("group", { name: "Claude Code" });
    const subscription = choice.getByRole("radio", { name: "My Claude subscription" });
    const key = choice.getByRole("radio", { name: "An Anthropic API key" });
    await expect(subscription).toBeChecked();
    await expect(subscription).toHaveAccessibleDescription(SUBSCRIPTION_HINT);
    await expect(dialog.getByLabel("Anthropic API key", { exact: true })).toHaveCount(0);

    await key.check();
    await expect(dialog.getByLabel("Anthropic API key", { exact: true })).toBeVisible();
    await dialog.getByLabel("Anthropic API key", { exact: true }).fill(KEY);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByText("Saved.", { exact: true })).toBeVisible();
    await app.close();
    app = undefined;

    app = await launchApp({ userData });
    const reopened = await openSettings(app.window);
    await expect(reopened.getByRole("radio", { name: "An Anthropic API key" })).toBeChecked();
    await expect(reopened.getByText(/^API key saved/)).toBeVisible();
  } finally {
    await app?.close();
    app = undefined;
    rmSync(userData, { recursive: true, force: true });
  }
});

// Spec 0002 AC-1: the choice works by keyboard
test("the Claude Code choice works by keyboard", async () => {
  app = await launchApp();
  const page = app.window;
  const dialog = await openSettings(page);
  const subscription = dialog.getByRole("radio", { name: "My Claude subscription" });
  await tabTo(page, subscription);
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("radio", { name: "An Anthropic API key" })).toBeChecked();
  await expect(dialog.getByLabel("Anthropic API key", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(subscription).toBeChecked();
  await expect(dialog.getByLabel("Anthropic API key", { exact: true })).toHaveCount(0);
});

// Spec 0002 AC-7: a Claude subscription token is refused as a variable, and nothing is saved
test("Settings refuses a CLAUDE_CODE_OAUTH_TOKEN variable, and saves nothing", async () => {
  app = await launchApp();
  const dialog = await openSettings(app.window);
  await dialog.getByRole("button", { name: "Add variable" }).click();
  await dialog.getByLabel("Variable 1 name").fill("CLAUDE_CODE_OAUTH_TOKEN");
  await dialog.getByLabel("Variable 1 value").fill("sk-ant-oat01-EXAMPLE");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    dialog.getByText(
      "The app can't store a Claude subscription token. Choose \"My Claude subscription\" and sign in with /login in the session's tab instead.",
    ),
  ).toBeVisible();
  await expect(dialog.getByText("Saved.", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  const reopened = await openSettings(app.window);
  await expect(reopened.getByText(/^No variables saved/)).toBeVisible();
});

const billing = (name: string) =>
  `Your session variables include ${name}, which would make Claude Code bill something other than your Claude subscription. Remove or clear it, or choose "An Anthropic API key".`;

// Spec 0002 AC-8: on the subscription, a variable that would bill something else is refused,
// naming it: being added, or already saved when switching to the subscription
test("Settings refuses variables that bill around the subscription, naming them", async () => {
  app = await launchApp();
  let dialog = await openSettings(app.window);
  await dialog.getByRole("button", { name: "Add variable" }).click();
  await dialog.getByLabel("Variable 1 name").fill("ANTHROPIC_API_KEY");
  await dialog.getByLabel("Variable 1 value").fill("sk-ant-api03-EXAMPLE");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText(billing("ANTHROPIC_API_KEY"))).toBeVisible();
  await expect(dialog.getByText("Saved.", { exact: true })).toHaveCount(0);

  // With the key it's allowed; switching to the subscription then is refused.
  await dialog.getByRole("radio", { name: "An Anthropic API key" }).check();
  await dialog.getByLabel("Variable 1 name").fill("CLAUDE_CODE_USE_BEDROCK");
  await dialog.getByLabel("Variable 1 value").fill("1");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText("Saved.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  dialog = await openSettings(app.window);
  // The saved choice shows once Settings has loaded.
  await expect(dialog.getByRole("radio", { name: "An Anthropic API key" })).toBeChecked();
  await dialog.getByRole("radio", { name: "My Claude subscription" }).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText(billing("CLAUDE_CODE_USE_BEDROCK"))).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  dialog = await openSettings(app.window);
  await expect(dialog.getByRole("radio", { name: "An Anthropic API key" })).toBeChecked();
});
