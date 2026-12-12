---
name: spec-plan
description: Step 2 of this repo's spec-driven workflow. Turn an approved specs/NNNN-slug/spec.md into plan.md (approach, fit with docs/design.md, modules, IPC channels, local data, cloud resources and their cleanup, security, Windows/macOS/Linux notes, release notes, an acceptance-criteria-to-test map) and an ordered, tests-first tasks.md for the Cloud Coding Contraptions app, then get the user's approval. Use when asked to plan, design or break down a spec, or for /spec-plan.
argument-hint: "<spec id>"
---

# Plan a spec

Spec: `$ARGUMENTS`

Read `specs/README.md` first: it says how to find the spec, which statuses exist, which test
levels this repo has and how to record changes. This step decides *how*. It writes only `plan.md`
and `tasks.md` (and `## Changes` in `spec.md` if the user agrees to a spec change). No commits,
no code.

## 1. Load the spec

1. Find the spec (`specs/README.md`, "Finding a spec"). It must be `approved`. If it's `planned`,
   ask whether to revise the existing plan; otherwise stop and say which step comes next.
2. Read `spec.md` in full. If anything in it can't be built as written, or an acceptance criterion
   isn't testable, stop and propose the spec change before planning around it.

## 2. Map the code

1. Read `docs/design.md` in full. The plan builds on it, and any change to it goes in the plan.
2. Find the code the spec touches and what can be reused. Until spec 0001 is built there is no
   code: plan against the design, and say so in the plan. The planned layout:
   - `src/main`: the main process, which wires `src/core` to Electron
   - `src/preload`: the typed IPC bridge, with its allowlist
   - `src/renderer`: the React UI (tabs, xterm.js terminal, dialogs)
   - `src/core/{sessions,providers,ssh,secrets,store}`: no Electron imports; the session state
     machine, one provider per cloud behind one interface, SSH connections and terminals, the
     secrets interface, SQLite
   - `tests/{integration,e2e,live}` and the unit tests next to their modules
   - `docs/design.md`

   Once code exists, search for it directly. For a spec that spans the renderer and the main
   process, launch up to 2 Explore agents in parallel (one per side) and give each the acceptance
   criteria.
3. Read the house rules that apply (CLAUDE.md, and these):
   - **TypeScript:** strict. ESLint with warnings as errors and Prettier. `src/core` never imports
     Electron. The renderer and main talk only through typed IPC.
   - **IPC:** every channel is on the preload allowlist, typed in one shared place, and validated
     in the main process. The renderer gets no Node access.
   - **Same on every OS:** no shell-outs to OS-specific tools; paths through `node:path`;
     anything platform-specific goes behind a small interface with a test on each OS.
   - **Real clouds cost money:** everyday tests use the fake provider and the local ssh2 server.
     Only `pnpm test:live` creates cloud resources, and only when the user asks for it.
   - **Resources in the user's account** are created by a provider, tagged with the session ID,
     and deleted with everything created for them. A leftover must be findable by its tag.
   - **Secrets** go in `safeStorage` on the computer and in memory-only storage on the VM. Never
     in user-data, logs or SQLite.
   - **Stored data:** a change to the SQLite schema is a migration that runs at startup and
     keeps existing data, because installed apps update in place.
   - **Design changes:** a plan never weakens the security model in `docs/design.md` without the
     spec saying so. A plan that changes the design updates `docs/design.md` in the same pull
     request, and lists that as a task.
4. **Settings and environment variables.** If the plan adds, changes or removes one, plan every
   place it lives: its typed definition and default, validation, where the Developer changes it
   (a dialog, or `CCC_*` variables for tests), the test-only settings the end-to-end tests use,
   and CLAUDE.md (the "Build Commands" section) or `docs/design.md` when it matters to others.
5. Check the design against "Security" in `docs/design.md`: renderer isolation, the IPC allowlist,
   SSH only from the Developer's IP, pinned host keys, where each secret lives, what is logged,
   and what a prompt-injected repo could reach.

## 3. Write `plan.md`

Create `specs/NNNN-slug/plan.md` from `plan-template.md` in this skill's folder.
- Name real files and existing code to reuse. Prefer extending what exists over new layers.
- **Test strategy:** every acceptance criterion gets at least one row: level, test (or command)
  and what it proves. Prefer the cheapest level that really proves it: unit, then integration
  (fake provider and an ssh2 server), then end to end, then live cloud, then a command check.
  A criterion only a real cloud can prove also gets the cheapest lower-level test of what the
  app asks for.
- **Integration tests:** they run a whole session lifecycle against the fake provider and a real
  ssh2 server, with no cloud (`specs/README.md`, "Tests").
- **Cloud resources:** list each resource the app creates in the Developer's account, when, and
  what deletes it, including after a crash.
- **Release:** say what must happen before or after the release that ships this (a role change,
  a signing setting, a migration to watch, a manual check on an installed build), or "Nothing".
- New dependencies are a decision for the user: list them under Risks with exact versions and ask
  at the gate.
- Keep it scannable: tables and short bullets, no code beyond signatures where they help.

## 4. Write `tasks.md`

Create `specs/NNNN-slug/tasks.md` from `tasks-template.md`.
- Order the tasks so each builds on finished ones: settings and stored data, `src/core`
  modules, provider and fake provider, IPC channels, the main process wiring, the renderer,
  roles and packaging, docs, the full suite.
- Each task is small (one layer or one concern), names its acceptance criteria and files, and
  lists its tests first.
- Every acceptance criterion appears in at least one task.
- The last two tasks are always the docs update and `pnpm test:all`.

## 5. Gate 2: approval

Republish the spec's review page first (the `review-page` skill; its link is `review:` in
`spec.md`). Add the plan: its diagrams, the test-strategy table, the tasks, and any open
decisions, numbered. Put the link in the message below.

Show the user the Approach, the IPC channel table, the cloud resources and their cleanup, the
stored-data changes (if any), the test-strategy table, the Release section and the task list,
with the paths to `plan.md` and `tasks.md`. Then ask with AskUserQuestion:
- **Approve:** set `status: planned` in `spec.md` and say the next step is `/spec-build NNNN`.
- **Revise:** ask what to change, edit, republish the review page, and ask again.
- **Stop:** leave the status at `approved`.

Ask about any open decision (a new dependency, a spec change, a change to `docs/design.md`) in
the same call, recommendation first.
