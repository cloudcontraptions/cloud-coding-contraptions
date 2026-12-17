import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionRecord } from "../sessions/types";
import { openDb, type Db } from "./db";
import { MIGRATIONS } from "./migrations";
import { init } from "./migrations/001-init";
import { deleteSession, getSession, insertSession, listSessions, updateSession } from "./sessions";
import { getInstallationId, loadSettings, saveSettings } from "./settings";

let dir: string;
let file: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ccc-store-"));
  file = join(dir, "ccc.sqlite");
  db = openDb(file);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function aSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: "k7p2x9qa",
    name: "cc-app-files-k7p2",
    repo: "cloudcontraptions/cc-app-files",
    subscriptionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    region: "eastus",
    resourceGroup: "ccc-ab12cd34-eastus",
    vmName: "ccc-k7p2x9qa",
    publicIp: null,
    hostKeyPublic: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample",
    state: "creating",
    step: "create-vm",
    error: null,
    claudeAuth: "api-key",
    createdAt: "2026-12-12T15:00:00.000Z",
    updatedAt: "2026-12-12T15:00:00.000Z",
    ...overrides,
  };
}

describe("store", () => {
  it("creates the schema on a new file", () => {
    const tables = db
      .prepare("select name from sqlite_master where type = 'table' order by name")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toEqual(expect.arrayContaining(["schema_migrations", "sessions", "settings"]));
  });

  it("runs each migration once and keeps data across restarts", () => {
    insertSession(db, aSession());
    db.close();
    db = openDb(file);
    const versions = db.prepare("select version from schema_migrations").all();
    expect(versions).toHaveLength(MIGRATIONS.length);
    expect(getSession(db, "k7p2x9qa")?.name).toBe("cc-app-files-k7p2");
  });

  it("writes, updates, lists and deletes sessions", () => {
    insertSession(db, aSession());
    insertSession(
      db,
      aSession({ id: "m3n4b5v6", name: "www-x3q9", createdAt: "2026-12-12T16:00:00.000Z" }),
    );
    updateSession(db, "k7p2x9qa", { state: "running", step: null, publicIp: "20.1.2.3" });
    expect(getSession(db, "k7p2x9qa")).toMatchObject({
      state: "running",
      step: null,
      publicIp: "20.1.2.3",
    });
    expect(getSession(db, "k7p2x9qa")?.updatedAt).not.toBe("2026-12-12T15:00:00.000Z");
    expect(listSessions(db).map((s) => s.id)).toEqual(["k7p2x9qa", "m3n4b5v6"]);
    deleteSession(db, "k7p2x9qa");
    expect(getSession(db, "k7p2x9qa")).toBeUndefined();
  });

  // Spec 0002 AC-9: each session keeps how it signs in. Sessions from before spec 0002 all
  // opened with the API key, so they keep it
  it("adds how each session signs in, keeping the key for sessions made before", () => {
    const oldFile = join(dir, "before-0002.sqlite");
    const old = new Database(oldFile);
    old.exec("create table schema_migrations (version integer primary key)");
    init.up(old);
    old.prepare("insert into schema_migrations (version) values (1)").run();
    old
      .prepare(
        `insert into sessions (id, name, repo, subscription_id, region, resource_group, vm_name,
           public_ip, host_key_public, state, step, error, created_at, updated_at)
         values ('k7p2x9qa', 'cc-app-files-k7p2', 'cloudcontraptions/cc-app-files',
           '0f8fad5b-d9cb-469f-a165-70867728950e', 'eastus', 'ccc-ab12cd34-eastus', 'ccc-k7p2x9qa',
           null, 'ssh-ed25519 AAAA', 'running', null, null, '2026-12-12T15:00:00.000Z',
           '2026-12-12T15:00:00.000Z')`,
      )
      .run();
    old.close();

    db.close();
    db = openDb(oldFile);
    expect(getSession(db, "k7p2x9qa")).toMatchObject({ state: "running", claudeAuth: "api-key" });
    insertSession(db, aSession({ id: "m3n4b5v6", name: "www-x3q9", claudeAuth: "subscription" }));
    expect(getSession(db, "m3n4b5v6")?.claudeAuth).toBe("subscription");
  });

  it("makes the installation ID once", () => {
    const id = getInstallationId(db);
    expect(id).toMatch(/^[a-z0-9]{8}$/);
    expect(getInstallationId(db)).toBe(id);
    db.close();
    db = openDb(file);
    expect(getInstallationId(db)).toBe(id);
  });

  // Spec 0001 AC-1: the chosen subscription, region and size are kept between runs
  it("loads defaults, then saved settings", () => {
    expect(loadSettings(db)).toMatchObject({ idleMinutes: 120, githubAuth: "token" });
    saveSettings(db, {
      subscriptionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      region: "eastus",
      vmSize: "Standard_D8as_v5",
      idleMinutes: 60,
      githubAuth: "gh-cli",
    });
    db.close();
    db = openDb(file);
    expect(loadSettings(db)).toEqual({
      subscriptionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      region: "eastus",
      vmSize: "Standard_D8as_v5",
      idleMinutes: 60,
      githubAuth: "gh-cli",
    });
  });
});
