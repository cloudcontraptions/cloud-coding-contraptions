import Database from "better-sqlite3";
import { MIGRATIONS } from "./migrations";

export type Db = Database.Database;

/** Opens (or creates) the app's SQLite file and brings its schema up to date. */
export function openDb(file: string): Db {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  db.exec("create table if not exists schema_migrations (version integer primary key)");
  const done = new Set(
    db
      .prepare("select version from schema_migrations")
      .all()
      .map((r) => (r as { version: number }).version),
  );
  for (const migration of MIGRATIONS) {
    if (done.has(migration.version)) continue;
    db.transaction(() => {
      migration.up(db);
      db.prepare("insert into schema_migrations (version) values (?)").run(migration.version);
    })();
  }
}
