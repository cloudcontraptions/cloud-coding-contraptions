import type { Database } from "better-sqlite3";
import { init } from "./001-init";
import { claudeAuth } from "./002-claude-auth";

/** A schema change. Installed apps update in place, so every migration keeps existing data. */
export interface Migration {
  version: number;
  up(db: Database): void;
}

/** Every migration, in order. Never edit one that has shipped: add the next. */
export const MIGRATIONS: readonly Migration[] = [init, claudeAuth];
