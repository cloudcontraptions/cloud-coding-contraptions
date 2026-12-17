import type { Migration } from "./index";

export const init: Migration = {
  version: 1,
  up: (db) => {
    db.exec(`
      create table settings (
        key text primary key,
        value text not null
      );
      create table sessions (
        id text primary key,
        name text not null unique,
        repo text not null,
        subscription_id text not null,
        region text not null,
        resource_group text not null,
        vm_name text not null,
        public_ip text,
        host_key_public text not null,
        state text not null,
        step text,
        error text,
        created_at text not null,
        updated_at text not null
      );
    `);
  },
};
