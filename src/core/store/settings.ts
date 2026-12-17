import { randomId } from "../random";
import { settingsSchema, type Settings } from "../settings/settings";
import type { Db } from "./db";

const SETTINGS_KEY = "settings";
const INSTALL_KEY = "installation-id";

function get(db: Db, key: string): string | undefined {
  const row = db.prepare("select value from settings where key = ?").get(key) as
    { value: string } | undefined;
  return row?.value;
}

function put(db: Db, key: string, value: string): void {
  db.prepare(
    "insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
  ).run(key, value);
}

/** The saved settings, with defaults for anything never saved. */
export function loadSettings(db: Db): Settings {
  const raw = get(db, SETTINGS_KEY);
  const parsed = settingsSchema.safeParse(raw ? JSON.parse(raw) : {});
  return parsed.success ? parsed.data : settingsSchema.parse({});
}

export function saveSettings(db: Db, settings: Settings): void {
  put(db, SETTINGS_KEY, JSON.stringify(settingsSchema.parse(settings)));
}

/** This installation's ID: made once, on first use, and kept. It names the cloud resource group. */
export function getInstallationId(db: Db): string {
  const existing = get(db, INSTALL_KEY);
  if (existing) return existing;
  const id = randomId(8);
  put(db, INSTALL_KEY, id);
  return id;
}
