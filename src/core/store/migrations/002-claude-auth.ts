import type { Migration } from "./index";

/**
 * How each session's Claude Code signs in (spec 0002). Every session made before this opened with
 * the Anthropic API key, so it keeps that.
 */
export const claudeAuth: Migration = {
  version: 2,
  up: (db) => {
    db.exec("alter table sessions add column claude_auth text not null default 'api-key'");
  },
};
