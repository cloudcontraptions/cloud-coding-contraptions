# Specs

Spec-driven development for features: agree on *what and why* before *how*, build tests-first,
and prove every acceptance criterion has a passing test before the commit.

Use it for a feature a Developer using the app would notice (a tab, a dialog, a setting, what
happens to their work or their cloud account), or one that crosses parts of the app: the renderer,
the main process, a cloud provider, SSH, what's stored, packaging. Skip it for bug fixes, upgrades,
refactors and docs.

Specs are numbered from 0001. The first, 0001, is session tabs on Azure. The project-wide design
(principles, stack, architecture) is in `docs/design.md`; a spec builds on it, and a plan that
changes it updates it in the same pull request.

## The workflow

| Step | Command | Writes | Status after | Gate |
|---|---|---|---|---|
| 1. Spec | `/spec-new "<idea>"` | `spec.md` | `draft`, then `approved` | You approve the spec |
| 2. Plan | `/spec-plan <id>` | `plan.md`, `tasks.md` | `planned` | You approve the plan |
| 3. Build | `/spec-build <id> [T<n>]` | code and tests, ticks `tasks.md` | `building`, then `built` | |
| 4. Check | `/spec-check <id>` | `check.md`, pull request on request | `done` | |

Each command checks the status first and refuses to skip a step. `/spec-build` creates the
`spec/NNNN-slug` branch but never commits; `/spec-check` offers to commit, push and open the pull
request once every criterion is proven (CLAUDE.md, "Git Workflow"). Releasing is a separate step
(a `v*` tag builds the installers), done only when you ask.

## Layout

```
specs/
  README.md                  this file
  0001-session-tabs-on-azure/
    spec.md                  what and why: stories, acceptance criteria (step 1)
    plan.md                  how: design, modules, IPC, cloud resources, test strategy (step 2)
    tasks.md                 ordered, tests-first checklist (step 2, ticked in step 3)
    check.md                 acceptance criteria to tests, results (step 4)
```

- **Folder name:** `NNNN-kebab-slug`. The number is the highest existing number plus 1, starting at
  `0001`. The slug is at most 5 words, from the title.
- **Branch:** `spec/NNNN-kebab-slug`, created from `origin/main` by `/spec-build`.

## `spec.md` frontmatter

```yaml
---
id: "0001"
title: Session tabs on Azure
status: draft
created: 2026-12-12
review: ""
---
```

`review` is the link to the spec's review page (the `review-page` skill). `/spec-new` adds it when
it first publishes the page, and every later gate republishes that same page.

## Statuses

| Status | Meaning | Set by |
|---|---|---|
| `draft` | The spec is written but not approved | `/spec-new` |
| `approved` | You approved the spec; planning can start | `/spec-new`, at gate 1 |
| `planned` | You approved the plan and tasks; building can start | `/spec-plan`, at gate 2 |
| `building` | The build has started on the spec's branch | `/spec-build` |
| `built` | Every task is ticked and `pnpm test:all` passes | `/spec-build` |
| `done` | Every acceptance criterion has a passing test | `/spec-check` |

## Tests

From spec 0001, `pnpm test:all` is the full suite: type checking, ESLint with warnings as errors,
the Prettier check, and the unit, integration and end-to-end tests. Each acceptance criterion is
proven at the cheapest level that really proves it (`docs/design.md`, "Testing"):

| Level | Where | Run one with |
|---|---|---|
| Unit | `*.test.ts` next to the module, under `src/`. Core code has no Electron imports, so it runs in Vitest directly | `pnpm vitest run <file> -t "<name>"` |
| Integration | `tests/integration/*.test.ts`: a whole session lifecycle against the fake cloud provider and a real SSH server from ssh2, standing in for the VM. No cloud, no network beyond localhost | `pnpm vitest run tests/integration -t "<name>"` |
| End to end | `tests/e2e/*.spec.ts`: the built app driven like a user with Playwright for Electron, with the fake provider switched on by a test-only setting. CI runs it on Windows, macOS and Linux | `pnpm test:e2e -g "<name>"` |
| Live cloud | `tests/live/*.test.ts`: a real VM in a real Azure subscription. Opt-in, never in pull-request CI; needs `az login` and `CCC_LIVE_AZURE_SUBSCRIPTION`, and deletes everything it creates | `pnpm test:live -t "<name>"` |
| Command check | a command and its expected output, for what has no test runner (workflows, packaging, the setup script, role definitions) | the command in `plan.md` |

A criterion that only a real cloud can prove (a VM really deleted, a firewall rule really
limiting SSH) gets a live test, and also the cheapest lower-level test that proves the app asks for
the right thing, so pull-request CI still covers it.

```ts
// Spec 0001 AC-5: closing a tab deletes the VM and everything created for it
it("deletes the session VM when the tab closes", async () => {
  const cloud = fakeProvider();
  const session = await openSession(cloud, aRepo());
  await closeSession(session, { work: "discard" });
  expect(await cloud.listSessionVms()).toEqual([]);
});
```

## IDs and tags

- **Acceptance criteria:** `AC-1`, `AC-2`, … in `spec.md`. Each is written as Given / When / Then
  and must be testable. Numbers are never reused, even if a criterion is dropped.
- **Tasks:** `T1`, `T2`, … in `tasks.md`. Each names the criteria it serves and the files it touches.
- **Test tags:** every test that proves a criterion carries the tag `Spec NNNN AC-n`, so the check
  can find it:
  - TypeScript: a `// Spec 0001 AC-5: closing a tab deletes the VM` comment directly above the
    `it(`, `test(` or `test.describe(` call.
  - Command checks: listed in `plan.md` and `check.md` with the criterion, since there is no test
    to tag.
  - One test may carry several tags; one criterion may need several tests.

## Changing an approved spec or plan

A later step never edits an approved `spec.md` or `plan.md` silently. It stops, proposes the
change, and once you agree, edits the file and adds a dated line under `## Changes` at the bottom,
for example `- 2026-12-14 (build, T4): AC-3 now covers a repo with no remote.` A design change
found while building is also recorded under `## Deviations` in `plan.md`.

## For the skills

### Finding a spec

The `<id>` argument may be `1`, `0001`, `0001-session-tabs-on-azure` or a slug fragment. Resolve it
to exactly one `specs/NNNN-*/` folder. With no argument, use the only spec in the status the step
needs; if there are none or several, list the specs with their statuses and ask which one.

### Changing the status

Edit only the `status:` line in the frontmatter of `spec.md`. Never set a status the step doesn't
own (see the table above).

### Wrong status

If the spec isn't in a status the step accepts, stop and say which step comes next:
`draft` → approve it (re-run `/spec-new` on it, or edit `status`); `approved` → `/spec-plan`;
`planned` or `building` → `/spec-build`; `built` → `/spec-check`; `done` → nothing left.

### One spec at a time

Because a build stays uncommitted until `/spec-check` and there is one working tree, only one spec
should be `building` or `built` at a time. `/spec-build` refuses to start a fresh build while
another spec is in either status, so two specs' changes never mix in one commit.
