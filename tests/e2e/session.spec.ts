import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  chooseClaudeAuth,
  configureApp,
  keys,
  launchApp,
  mac,
  newSession,
  runningSession,
  terminalText,
  type LaunchedApp,
} from "./helpers";

let app: LaunchedApp;

test.beforeEach(async () => {
  // In test mode the terminal uses xterm.js's DOM renderer, so its text is in the page.
  app = await launchApp();
  await configureApp(app);
});

test.afterEach(async () => {
  await app.close();
});

// Spec 0001 AC-4: a new tab named after the repo shows each step, then Claude Code in a terminal
test("New session opens a tab that shows each step, then a working terminal", async () => {
  const page = app.window;
  await page.getByRole("button", { name: "New session" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await dialog.getByRole("searchbox", { name: "Search your repositories" }).fill("demo");
  await expect(dialog.getByRole("radio")).toHaveCount(1);
  await dialog.getByRole("radio", { name: "ccc-test/demo" }).check();
  await dialog.getByRole("button", { name: "Open session" }).click();

  const tab = page.getByRole("tab", { selected: true });
  await expect(tab).toHaveText(/^demo-[a-z0-9]{4}$/);
  const name = (await tab.textContent()) ?? "";
  const panel = page.getByRole("tabpanel", { name });
  const steps = panel.getByRole("listitem");
  await expect(steps).toHaveText([
    "Creating the VM",
    "Installing tools",
    "Cloning the repo",
    "Starting Claude Code",
  ]);
  await expect(steps.filter({ hasText: "Installing tools" })).toHaveAttribute(
    "aria-current",
    "step",
  );

  await expect(terminalText(panel)).toContainText("Fake Claude Code in ccc-test/demo", {
    timeout: 20_000,
  });
  await panel.locator(".xterm").click();
  await page.keyboard.type("hello from the test");
  await page.keyboard.press("Enter");
  await expect(terminalText(panel)).toContainText("You said: hello from the test");
});

// Spec 0001 AC-15: the tab shows the step that failed and why, and nothing is left in the cloud
test("a failed start shows the step and the reason, and leaves no VM", async () => {
  const page = app.window;
  app.cloud.provider.failures.clone = "fatal: repository not found (injected by the test)";
  const { tab, panel } = await newSession(page, "ccc-test/demo");
  const alert = panel.getByRole("alert");
  await expect(alert).toContainText("Failed at: Cloning the repo", { timeout: 20_000 });
  await expect(alert).toContainText("repository not found");
  await expect.poll(() => app.cloud.provider.sessionIds().length).toBe(0);

  await panel.getByRole("button", { name: "Close tab" }).click();
  await expect(tab).toHaveCount(0);
});

// Spec 0001 AC-4: the platform's shortcuts open, move between and close tabs, from the terminal too
test("the shortcuts open a session, move between tabs and close one", async () => {
  const page = app.window;
  const first = await newSession(page, "ccc-test/demo", "keys");
  await expect(terminalText(first.panel)).toContainText("Fake Claude Code", { timeout: 20_000 });
  const second = await newSession(page, "ccc-test/other", "keys");
  await expect(terminalText(second.panel)).toContainText("Fake Claude Code", { timeout: 20_000 });
  await expect(page.getByRole("tab")).toHaveCount(2);

  await second.panel.locator(".xterm").click();
  await page.keyboard.press(keys.previousTab);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(first.name);
  await page.keyboard.press(keys.nextTab);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(second.name);
  await page.keyboard.press(keys.nextTab);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(first.name);

  if (!mac) {
    // Ctrl+W deletes a word in the terminal: it mustn't close the tab or the window.
    await first.panel.locator(".xterm").click();
    await page.keyboard.press("Control+W");
    await page.waitForTimeout(300);
    await expect(page.getByRole("tab")).toHaveCount(2);
  }

  await page.keyboard.press(keys.closeTab);
  await expect(page.getByRole("tab")).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByRole("tab", { selected: true })).toHaveText(second.name);
});

// Spec 0001 AC-2, AC-4: the dialogs and tabs have names and roles; signed out, nothing is offered
test("the New session dialog and the tabs have labels and roles", async () => {
  const page = app.window;
  const button = page.getByRole("button", { name: "New session" });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog.getByRole("searchbox", { name: "Search your repositories" })).toBeVisible();
  await expect(dialog.getByRole("radiogroup", { name: "Repository" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Open session" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();

  const { tab, name } = await newSession(page, "ccc-test/demo");
  await expect(page.getByRole("tablist", { name: "Sessions" })).toBeVisible();
  await expect(tab).toHaveAttribute("aria-controls", /.+/);
  await expect(page.getByRole("tabpanel", { name })).toBeVisible();

  app.cloud.provider.signIn = "not-signed-in";
  await button.click();
  await expect(dialog.getByText("az login")).toBeVisible();
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Open session" })).toHaveCount(0);
  expect(app.cloud.provider.sessionIds().length).toBe(1);
});

// Spec 0001 AC-4: New session sends the Developer to Settings while something is missing
test("New session asks for Settings first when they aren't finished", async () => {
  await app.close();
  app = await launchApp();
  // Updated: on the Claude subscription no key is needed (spec 0002), so the key is chosen.
  await chooseClaudeAuth(app, "api-key");
  const page = app.window;
  await page.getByRole("button", { name: "New session" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog).toContainText("Finish Settings first");
  await expect(dialog).toContainText("Anthropic API key");
  await dialog.getByRole("button", { name: "Open Settings" }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
});

/** The local folder that holds a session's clone on its fake VM. */
function repoOnVm(sessionId: string, repo: string): string {
  return app.cloud.provider.vmPath(sessionId, `/home/dev/work/${repo}`);
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    },
  );
}

/** Branches in the fake GitHub's copy of a repo. */
function githubBranches(repo: string): string[] {
  const bare = join(app.cloud.githubRoot, `${repo}.git`);
  return git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads")
    .split("\n")
    .filter(Boolean);
}

// Spec 0001 AC-9, AC-10, AC-11: unsaved work is listed; Keep, then Push closes the tab
test("closing with unsaved work lists it, keeps running, or pushes it to a wip branch", async () => {
  const page = app.window;
  const { tab, name, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  const repo = repoOnVm(sessionId, "ccc-test/demo");
  writeFileSync(join(repo, "notes.md"), "work in progress\n");
  writeFileSync(join(repo, "plan.md"), "the plan\n");
  git(repo, "add", "plan.md");
  git(repo, "commit", "-qm", "Write the plan");

  await page.getByRole("button", { name: `Close ${name}` }).click();
  const dialog = page.getByRole("dialog", { name: `Unsaved work in ${name}` });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole("list", { name: "Changed files" })).toContainText("notes.md");
  await expect(dialog.getByRole("list", { name: "Unpushed commits" })).toContainText(
    "Write the plan",
  );
  for (const choice of ["Push to a wip branch", "Discard changes", "Keep running"]) {
    await expect(dialog.getByRole("button", { name: choice })).toBeVisible();
  }

  await dialog.getByRole("button", { name: "Keep running" }).click();
  await expect(dialog).toBeHidden();
  await expect(terminalText(panel)).toBeVisible();
  expect(app.cloud.provider.sessionIds().length).toBe(1);

  await page.getByRole("button", { name: `Close ${name}` }).click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole("button", { name: "Push to a wip branch" }).click();
  await expect(tab).toHaveCount(0, { timeout: 20_000 });
  expect(githubBranches("ccc-test/demo")).toContain(`wip/${name}`);
  expect(app.cloud.provider.sessionIds().length).toBe(0);
});

// Spec 0001 AC-10: the dialog shows the push while it runs, then the tab closes
test("Push to a wip branch shows the push until it ends, then closes the tab", async () => {
  const page = app.window;
  const { tab, name, sessionId } = await runningSession(page, "ccc-test/demo");
  writeFileSync(join(repoOnVm(sessionId, "ccc-test/demo"), "notes.md"), "work in progress\n");
  await page.getByRole("button", { name: `Close ${name}` }).click();
  const dialog = page.getByRole("dialog", { name: `Unsaved work in ${name}` });
  await expect(dialog).toBeVisible({ timeout: 20_000 });

  const release = app.cloud.provider.hold("push-wip");
  await dialog.getByRole("button", { name: "Push to a wip branch" }).click();
  await expect
    .poll(() => app.cloud.provider.vmCommands(sessionId).map((c) => c.command))
    .toContain("ccc-agent push-wip");
  // The push is held: the dialog stays, says so, and takes no other choice.
  await page.waitForTimeout(500);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveText("Pushing to GitHub…");
  for (const choice of ["Push to a wip branch", "Discard changes", "Keep running"]) {
    await expect(dialog.getByRole("button", { name: choice })).toBeDisabled();
  }
  expect(githubBranches("ccc-test/demo")).not.toContain(`wip/${name}`);

  release();
  await expect(tab).toHaveCount(0, { timeout: 20_000 });
  expect(githubBranches("ccc-test/demo")).toContain(`wip/${name}`);
});

// Spec 0001 AC-9, AC-11: Discard, chosen by keyboard, closes the tab and pushes nothing
test("Discard changes, chosen by keyboard, closes the tab without pushing", async () => {
  const page = app.window;
  const { tab, name, sessionId, panel } = await runningSession(page, "ccc-test/other");
  writeFileSync(join(repoOnVm(sessionId, "ccc-test/other"), "scratch.txt"), "x\n");

  await panel.locator(".xterm").click();
  await page.keyboard.press(keys.closeTab);
  const dialog = page.getByRole("dialog", { name: `Unsaved work in ${name}` });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole("list", { name: "Changed files" })).toContainText("scratch.txt");
  // The safe choice has the focus first.
  await expect(dialog.getByRole("button", { name: "Keep running" })).toBeFocused();
  const discard = dialog.getByRole("button", { name: "Discard changes" });
  await page.keyboard.press("Shift+Tab");
  await expect(discard).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(tab).toHaveCount(0, { timeout: 20_000 });
  expect(githubBranches("ccc-test/other")).toEqual(["main"]);
});

// Spec 0001 AC-9: Claude Code exiting starts the same check as closing the tab
test("Claude Code exiting with unsaved work asks the same question", async () => {
  const page = app.window;
  const { name, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  writeFileSync(join(repoOnVm(sessionId, "ccc-test/demo"), "half-done.ts"), "export {};\n");
  await panel.locator(".xterm").click();
  await page.keyboard.type("/exit");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: `Unsaved work in ${name}` });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole("list", { name: "Changed files" })).toContainText("half-done.ts");
});

// Spec 0001 AC-11: when closing can't reach the VM, "Delete without saving", chosen by keyboard,
// deletes everything; Cancel keeps the session
test("closing a session whose VM can't be reached offers Delete without saving", async () => {
  const page = app.window;
  const { tab, name, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  await app.cloud.provider.deallocateFromVm(sessionId);
  const closeSession = panel.getByRole("button", { name: "Close session" });
  await expect(closeSession).toBeVisible({ timeout: 20_000 });
  // The VM can't be started again, as when it was deleted in the portal: its work can't be checked.
  app.cloud.provider.failures.startSessionVm = "The VM was not found.";

  await closeSession.click();
  const dialog = page.getByRole("dialog", { name: `Can't reach ${name}` });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog).toContainText("The VM was not found.");
  await expect(dialog).toContainText("transcript");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(app.cloud.provider.sessionIds()).toEqual([sessionId]);

  await closeSession.click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Delete without saving" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(tab).toHaveCount(0, { timeout: 20_000 });
  expect(app.cloud.provider.sessionIds()).toEqual([]);
});

// Spec 0001 AC-11: a transcript that can't be saved keeps the VM, and the tab offers "Delete
// without saving", which asks first, then deletes everything
test("a session whose transcript can't be saved offers Delete without saving", async () => {
  const page = app.window;
  const { tab, name, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  await panel.locator(".xterm").click();
  await page.keyboard.type("a prompt");
  await page.keyboard.press("Enter");
  await expect(terminalText(panel)).toContainText("You said: a prompt");
  // The transcripts folder can't be made: a file is in its place.
  writeFileSync(join(app.userData, "transcripts"), "not a folder");

  await page.getByRole("button", { name: `Close ${name}` }).click();
  const banner = panel.getByRole("alert");
  await expect(banner).toContainText("transcript couldn't be saved", { timeout: 20_000 });
  expect(app.cloud.provider.sessionIds()).toEqual([sessionId]);

  await banner.getByRole("button", { name: "Delete without saving" }).click();
  const dialog = page.getByRole("dialog", { name: `Can't save ${name}'s transcript` });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("transcript couldn't be saved");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Delete without saving" }).click();
  await expect(tab).toHaveCount(0, { timeout: 20_000 });
  expect(app.cloud.provider.sessionIds()).toEqual([]);
});

// Spec 0001 AC-11: a check for unsaved work that keeps failing keeps the VM, and the tab offers
// "Delete without saving", which asks first, then deletes everything
test("a session whose work can't be checked offers Delete without saving", async () => {
  const page = app.window;
  const { tab, name, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  // git fails in the repo: its .git points at a folder that doesn't exist.
  const repo = repoOnVm(sessionId, "ccc-test/demo");
  renameSync(join(repo, ".git"), join(repo, ".git-moved"));
  writeFileSync(join(repo, ".git"), "gitdir: /nonexistent\n");

  await page.getByRole("button", { name: `Close ${name}` }).click();
  const banner = panel.getByRole("alert");
  await expect(banner).toContainText("couldn't check for unsaved work", { timeout: 20_000 });
  expect(app.cloud.provider.sessionIds()).toEqual([sessionId]);

  await banner.getByRole("button", { name: "Delete without saving" }).click();
  const dialog = page.getByRole("dialog", { name: `Can't check ${name} for unsaved work` });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("couldn't check for unsaved work");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Delete without saving" }).click();
  await expect(tab).toHaveCount(0, { timeout: 20_000 });
  expect(app.cloud.provider.sessionIds()).toEqual([]);
});

// Spec 0001 AC-11: dismissing an error hides only that occurrence. The same close failing again
// shows it again, and "Delete without saving" stays reachable while the transcript can't be saved
test("a dismissed error shows again when the same close fails again", async () => {
  const page = app.window;
  const { name, panel } = await runningSession(page, "ccc-test/demo");
  await panel.locator(".xterm").click();
  await page.keyboard.type("a prompt");
  await page.keyboard.press("Enter");
  await expect(terminalText(panel)).toContainText("You said: a prompt");
  writeFileSync(join(app.userData, "transcripts"), "not a folder");
  const error = panel.getByRole("alert").filter({ hasText: "transcript couldn't be saved" });

  await page.getByRole("button", { name: `Close ${name}` }).click();
  await expect(error).toBeVisible({ timeout: 20_000 });
  await error.getByRole("button", { name: "Dismiss" }).click();
  await expect(error).toHaveCount(0);
  // Dismissed, the error is gone but the way to delete isn't.
  await expect(panel.getByRole("button", { name: "Delete without saving" })).toBeVisible();

  await page.getByRole("button", { name: `Close ${name}` }).click();
  await expect(error).toBeVisible({ timeout: 20_000 });
  await error.getByRole("button", { name: "Reconnect" }).click();
  await expect(error).toHaveCount(0);

  await page.getByRole("button", { name: `Close ${name}` }).click();
  await expect(error).toBeVisible({ timeout: 20_000 });
  await expect(error.getByRole("button", { name: "Delete without saving" })).toBeVisible();
});

// Spec 0001 AC-10: a push rejected twice the same way shows its error both times
test("a push rejected twice with the same error shows the error both times", async () => {
  const page = app.window;
  const { name, sessionId, panel } = await runningSession(page, "ccc-test/demo");
  writeFileSync(join(repoOnVm(sessionId, "ccc-test/demo"), "notes.md"), "work in progress\n");
  app.cloud.provider.failures["push-wip"] = "rejected by the remote (injected by the test)";
  const dialog = page.getByRole("dialog", { name: `Unsaved work in ${name}` });
  const error = panel.getByRole("alert").filter({ hasText: "rejected by the remote" });

  for (let attempt = 1; attempt <= 2; attempt++) {
    await page.getByRole("button", { name: `Close ${name}` }).click();
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    await dialog.getByRole("button", { name: "Push to a wip branch" }).click();
    await expect(error).toBeVisible({ timeout: 20_000 });
    await error.getByRole("button", { name: "Dismiss" }).click();
    await expect(error).toHaveCount(0);
  }
  expect(app.cloud.provider.sessionIds()).toEqual([sessionId]);
});

const SIGN_IN_NOTE =
  "Sign in to Claude Code with your Claude subscription: type /login and follow its steps.";

// Spec 0002 AC-2, AC-3: on the subscription with no key saved, New session asks for nothing more,
// and the new tab says to sign in with /login until it's dismissed
test("on the Claude subscription, a session opens with no key and says to sign in with /login", async () => {
  await app.close();
  app = await launchApp();
  await configureApp(app, { claudeAuth: "subscription" });
  const page = app.window;

  await page.getByRole("button", { name: "New session" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog.getByRole("radio", { name: "ccc-test/demo" })).toBeVisible();
  await expect(dialog).not.toContainText("Finish Settings first");
  await expect(dialog).not.toContainText("API key");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const { panel } = await runningSession(page, "ccc-test/demo");
  await expect(terminalText(panel)).toContainText("Not logged in · Please run /login");
  const note = panel.getByRole("status").filter({ hasText: SIGN_IN_NOTE });
  await expect(note).toBeVisible();
  // The note sits above the terminal, which still takes input.
  await panel.locator(".xterm").click();
  await page.keyboard.type("hello");
  await page.keyboard.press("Enter");
  await expect(terminalText(panel)).toContainText("Not logged in");

  // Dismiss by keyboard.
  await note.getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByText(SIGN_IN_NOTE)).toHaveCount(0);
});

// Spec 0002 AC-3: a session signing in with the key shows no note
test("a session signing in with the API key shows no sign-in note", async () => {
  const { panel } = await runningSession(app.window, "ccc-test/demo");
  await expect(terminalText(panel)).toContainText("Signed in with an API key");
  await expect(panel.getByText(SIGN_IN_NOTE)).toHaveCount(0);
});
