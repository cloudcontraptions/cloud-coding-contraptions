import type { SessionRecord } from "../sessions/types";
import type { Db } from "./db";

const COLUMNS: Record<keyof SessionRecord, string> = {
  id: "id",
  name: "name",
  repo: "repo",
  subscriptionId: "subscription_id",
  region: "region",
  resourceGroup: "resource_group",
  vmName: "vm_name",
  publicIp: "public_ip",
  hostKeyPublic: "host_key_public",
  state: "state",
  step: "step",
  error: "error",
  claudeAuth: "claude_auth",
  createdAt: "created_at",
  updatedAt: "updated_at",
};

const KEYS = Object.keys(COLUMNS) as (keyof SessionRecord)[];
const SELECT = `select ${KEYS.map((k) => `${COLUMNS[k]} as ${k}`).join(", ")} from sessions`;

export function insertSession(db: Db, session: SessionRecord): void {
  db.prepare(
    `insert into sessions (${KEYS.map((k) => COLUMNS[k]).join(", ")})
     values (${KEYS.map((k) => `@${k}`).join(", ")})`,
  ).run(session);
}

export type SessionPatch = Partial<Omit<SessionRecord, "id" | "createdAt" | "updatedAt">>;

/** Updates the given fields and stamps updatedAt. */
export function updateSession(db: Db, id: string, patch: SessionPatch): void {
  const keys = (Object.keys(patch) as (keyof SessionPatch)[]).filter((k) => k in COLUMNS);
  const updatedAt = new Date().toISOString();
  const sets = [...keys.map((k) => `${COLUMNS[k]} = @${k}`), "updated_at = @updatedAt"];
  db.prepare(`update sessions set ${sets.join(", ")} where id = @id`).run({
    ...patch,
    updatedAt,
    id,
  });
}

export function getSession(db: Db, id: string): SessionRecord | undefined {
  return db.prepare(`${SELECT} where id = ?`).get(id) as SessionRecord | undefined;
}

export function listSessions(db: Db): SessionRecord[] {
  return db.prepare(`${SELECT} order by created_at, id`).all() as SessionRecord[];
}

export function deleteSession(db: Db, id: string): void {
  db.prepare("delete from sessions where id = ?").run(id);
}
