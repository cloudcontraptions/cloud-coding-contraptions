---
name: spec-build
description: Step 3 of this repo's spec-driven workflow. Implement a planned spec task by task from specs/NNNN-slug/tasks.md for the Cloud Coding Contraptions app - tests first and tagged with the acceptance criteria, focused test runs, ticking each task - on a spec/NNNN-slug branch, then run pnpm test:all. Never commits. Use when asked to build, implement or continue a spec or a task of one, or for /spec-build.
argument-hint: "<spec id> [T<n>]"
---

# Build a spec

Arguments: `$ARGUMENTS` (a spec id, optionally followed by a single task such as `T3`)

Read `specs/README.md` first. Then read the spec's `spec.md`, `plan.md` and `tasks.md` in full:
the plan is the design you build, and the tasks are the order you build it in. CLAUDE.md's rules
and `docs/design.md` apply to every task.

## 1. Pre-flight

1. **Status:** the spec must be `planned` (a fresh build) or `building` (resuming). Otherwise stop
   and say which step comes next.
2. **One spec at a time:** on a fresh build, check the other specs' statuses. If another spec is
   `building` or `built`, stop: its uncommitted changes would mix with this one. Say to finish it
   with `/spec-build` and `/spec-check` first.
3. **Uncommitted changes:** run `git status --short`. The spec's own folder,
   `specs/NNNN-slug/`, is expected work, not a change to set aside: `/spec-new` and `/spec-plan`
   leave it uncommitted, the build ticks `tasks.md` in it, and `/spec-check` commits it with the
   code. The rules below are for every other change.
   - On a fresh build with other changes, ask the user: stop so they can commit or stash them
     (recommended), or continue. If they continue, list those files under
     `## Not part of this spec` in `tasks.md` and never edit them.
   - When resuming on the spec's branch, changes from earlier tasks are expected.
4. **Branch:** `spec/NNNN-slug` (CLAUDE.md, "Git Workflow"; `main` is protected).
   - If it exists locally, switch to it.
   - Otherwise run `git fetch origin` and `git switch -c spec/NNNN-slug origin/main`.
     The spec's folder and any changes the user chose to keep come along.
5. **Tools:** `node` (the version in the plan or `package.json`) and `pnpm` must be on the PATH,
   and dependencies installed (`pnpm install`). The end-to-end tests need a display or a virtual
   one on Linux. Live cloud tests need `az login` and `CCC_LIVE_AZURE_SUBSCRIPTION`, and run only
   when the user asks. If a tool is missing and the plan needs it, say so and ask the user to
   install it (don't install system tools yourself).
6. On a fresh build, set `status: building` in `spec.md`.

## 2. Build each task

Work through the unticked tasks in order, or only the one task given. Never skip ahead: a later
task may depend on an earlier one. For each task:

1. **Tests first.** Write or update the tests the task lists. Tag each test that proves an
   acceptance criterion with `Spec NNNN AC-n` (`specs/README.md`, "IDs and tags"). Run them and
   confirm the new ones fail for the right reason. A test that passes before the code exists
   proves nothing. A test that is skipped hasn't run: run it with what it needs.
2. **Implement** the task as the plan describes, following the house rules in CLAUDE.md and
   `/spec-plan` (`src/core` free of Electron imports, typed and allowlisted IPC, the same on
   every OS, secrets only in `safeStorage` and the VM's memory, resources tagged and cleaned up).
3. **Run the focused checks** for what the task touched:
   - TypeScript: `pnpm vitest run <file> -t "<name>"`, then the type check and ESLint on what
     changed
   - Integration tests: `pnpm vitest run tests/integration -t "<name>"` (the fake provider and
     a local ssh2 server; no cloud)
   - End to end: `pnpm test:e2e -g "<name>"`
   - Live cloud: never run `pnpm test:live` unless the user asked for it in this session. It
     creates real resources and costs money.
   - Command checks: run the plan's command and compare the output with what it expects
4. **Tick the task** in `tasks.md` (`- [x]`) only when its checks pass. Add an indented
   `- Note:` line if something worth knowing came up.
5. Give the user a one-line progress update: the task, its tests and the result.

If you change an existing test so it passes, add a comment saying why (for example
`// Updated: a session now needs a region`). Keep the old test if both behaviors
should work; remove it if the behavior is replaced.

## 3. Stop and ask instead of improvising

Stop the build and ask the user when:
- **A test fails and the fix isn't inside this task.** Report the failure and don't start the
  next task on a red tree.
- **The plan is wrong or incomplete:** an SDK call, an SSH step or a library doesn't behave as
  assumed, or a needed change isn't in any task. Propose the change. Once the user agrees,
  record it under `## Deviations` in `plan.md` (dated, with the task), and add or edit tasks in
  `tasks.md`.
- **The spec would change:** an acceptance criterion can't be met as written. Follow "Changing an
  approved spec or plan" in `specs/README.md`.
- **A decision isn't covered by the plan:** a new dependency, a new setting, a change to the
  stored data, a change to the security model in `docs/design.md`, a cloud resource the plan
  doesn't list, or touching files outside the plan.

## 4. Finish

When every task is ticked:
1. Run `pnpm test:all`. It must pass. Record the test count it prints.
2. Run `git status --short` and check that the changed files match the plan, plus `specs/NNNN-*/`.
   Generated output must not show up (`node_modules/`, `out/`, `dist/` are gitignored; anything
   else generated is a problem to fix).
3. Set `status: built` in `spec.md`.
4. Report:
   - the tasks done
   - the deviations recorded
   - the files changed
   - the test count
   - that the next step is `/spec-check NNNN`

**Never commit or push.** `/spec-check` offers that, and the pull request, once the acceptance
criteria are proven.
