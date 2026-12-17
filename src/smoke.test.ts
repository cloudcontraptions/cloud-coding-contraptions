import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

describe("test runtime", () => {
  it("runs under Electron's Node, so native modules match the app", () => {
    expect(process.versions.electron).toBeTruthy();
  });

  it("loads better-sqlite3", () => {
    const db = new Database(":memory:");
    const row = db.prepare("select 1 + 1 as two").get() as { two: number };
    db.close();
    expect(row.two).toBe(2);
  });
});
