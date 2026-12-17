import { app, BrowserWindow, ipcMain, Menu, safeStorage, session } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getIdentity, ghCliToken, listPushableRepos } from "../core/github/github";
import { createFileLog } from "../core/log";
import { PublicIpLookup } from "../core/net/public-ip";
import { AzureProvider } from "../core/providers/azure/azure-provider";
import { FileSecretStore, SECRET_NAMES } from "../core/secrets/secret-store";
import { removeSavedOauthToken } from "../core/settings/claude-auth";
import { SessionManager } from "../core/sessions/session-manager";
import { openDb } from "../core/store/db";
import type { EventChannel } from "../shared/channels";
import type { EventPayload } from "../shared/ipc";
import { registerIpcHandlers } from "./ipc-handlers";
import { menuTemplate } from "./menu";
import { QuitGuard, quitCount } from "./quit";
import { safeStorageEncryptor } from "./safe-storage";
import { createTestFakes } from "./test-fakes";
import { trustedSender } from "./trusted-sender";

/** The test-only fakes, and their throwaway profile, are honoured only in an unpackaged app. */
const testMode = process.env.CCC_TEST_FAKES === "1" && !app.isPackaged;
if (testMode && process.env.CCC_TEST_USER_DATA) {
  app.setPath("userData", process.env.CCC_TEST_USER_DATA);
}

const RENDERER_INDEX = join(import.meta.dirname, "../renderer/index.html");
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

let win: BrowserWindow | undefined;

/** Only the app's own page may use the IPC channels. */
const isTrustedSender = trustedSender({
  rendererIndex: RENDERER_INDEX,
  devUrl,
  platform: process.platform,
});

function createWindow(guard: QuitGuard): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    title: "Cloud Coding Contraptions",
    backgroundColor: "#111111",
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // Closing the window quits the app: with sessions running, ask first (AC-17).
  window.on("close", (event) => {
    if (!guard.beforeQuit()) event.preventDefault();
  });
  if (devUrl) void window.loadURL(devUrl);
  // In test mode the terminal draws with xterm.js's DOM renderer, so tests can read its text.
  else void window.loadFile(RENDERER_INDEX, testMode ? { query: { terminal: "dom" } } : undefined);
  return window;
}

function start(): void {
  const userData = app.getPath("userData");
  const log = createFileLog(join(userData, "logs", "main.log"));
  const db = openDb(join(userData, "ccc.sqlite"));
  const secrets = new FileSecretStore(
    join(userData, "secrets"),
    safeStorageEncryptor(safeStorage, process.platform),
    (value) => log.addSecret(value),
  );
  const fakes = testMode ? createTestFakes(userData) : undefined;
  const provider = fakes?.provider ?? new AzureProvider();
  const github = fakes?.github ?? {
    identity: (token: string) => getIdentity(token),
    cliToken: () => ghCliToken(),
    repos: (token: string, query?: string) => listPushableRepos(token, query),
  };
  const manager = new SessionManager({
    db,
    secrets,
    provider,
    log,
    publicIp: fakes?.publicIp ?? new PublicIpLookup(),
    github,
    agent: readFileSync(join(import.meta.dirname, "../agent/ccc-agent.mjs"), "utf8"),
    transcriptsDir: join(userData, "transcripts"),
  });

  const guard = new QuitGuard({
    count: () => quitCount(manager.list()),
    ask: (count) => {
      if (!win || win.isDestroyed()) return false;
      win.webContents.send("app:quitRequested", count);
    },
    quit: () => app.quit(),
  });
  app.on("before-quit", (event) => {
    if (!guard.beforeQuit()) event.preventDefault();
  });
  app.on("will-quit", () => void manager.shutdown());

  registerIpcHandlers(ipcMain, {
    manager,
    provider,
    secrets,
    db,
    log,
    github,
    emit: <C extends EventChannel>(channel: C, payload: EventPayload<C>) => {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    },
    isTrustedSender,
    onQuitAnswer: (quit) => guard.answer(quit),
  });

  // A Claude subscription token an earlier version let the Developer save is deleted (spec 0002
  // AC-7). Only its name is logged.
  try {
    if (secrets.availability().available) {
      removeSavedOauthToken(secrets, SECRET_NAMES.sessionEnv, (message) => log.warn(message));
    }
  } catch (err) {
    log.error("Checking the saved session variables at startup failed", err);
  }

  win = createWindow(guard);
  // Finish what the last run left, and find the sessions to reopen (AC-12).
  manager
    .start()
    .catch((err: unknown) => log.error("Checking the sessions at startup failed", err));
  log.info(`Started${testMode ? " in test mode" : ""}`);
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

// One app per profile: a second start focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    const template = menuTemplate(process.platform);
    Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);
    start();
  });
  app.on("window-all-closed", () => app.quit());
}
