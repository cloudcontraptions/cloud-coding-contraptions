---
name: spec-check
description: Step 4 of this repo's spec-driven workflow. Prove that a built spec meets every acceptance criterion - trace each AC to its tagged tests and command checks, get an unanchored review of the uncommitted change against spec.md, run pnpm test:all - then write specs/NNNN-slug/check.md, mark the spec done and offer to commit, push, and open the pull request with auto-merge. Use when asked to check, verify, review or finish a spec, or for /spec-check.
argument-hint: "<spec id>"
---

# Check a spec

Spec: `$ARGUMENTS`

Read `specs/README.md` first, then the spec's `spec.md`, `plan.md` and `tasks.md`.

## 1. Pre-flight

1. **Status:** the spec must be `built`. If it's `building`, list the unticked tasks in
   `tasks.md`, say `/spec-build NNNN` finishes them, and stop. For any other status, say which
   step comes next.
2. **Branch:** you must be on the spec's branch, `spec/NNNN-slug`, where `/spec-build` left the
   uncommitted work. If not, ask before switching.
3. **Excluded files:** note anything under `## Not part of this spec` in `tasks.md`. Leave those
   files out of the review and the commit.

## 2. Trace the acceptance criteria to tests

1. List the criteria (`AC-n`) in `spec.md`.
2. Search the tests for the spec's tags. `--untracked` matters: nothing is committed yet, so new
   test files are untracked.
   ```bash
   git grep -n --untracked "Spec NNNN AC-" -- src tests
   ```
3. Run each command check in `plan.md`'s test strategy again and compare the output with what it
   expects.
4. Build the table: each criterion with the tests (and command checks) that prove it. A criterion
   with neither is a **gap**. A tag for a criterion that doesn't exist is a typo to fix.
5. Open each tagged test and check that it really asserts the criterion's **Then**. A test that
   only calls the code without asserting the outcome doesn't count, and neither does a test that
   was skipped or returns early (a live cloud test without its subscription, an end-to-end test
   without its display): it must have run in step 4. A criterion only a real cloud can prove
   needs its live test and the lower-level test the plan lists. Run the live test only if the
   user asks for it in this session; otherwise mark it as not run.

## 3. Fresh review

Get a read that isn't anchored on the plan. Launch one `general-purpose` agent. Its prompt must:
- give the path to `spec.md` and say it is the only description of what should have been built
  (and `docs/design.md` for the app's design and security model)
- say **not** to read `plan.md`, `tasks.md` or `check.md`
- say how to see the change (all of it is uncommitted on the spec's branch):
  - `git diff "$(git merge-base origin/main HEAD)"` for changed tracked files (the merge base,
    so changes that landed on `main` after the branch was made don't show up as reversals)
  - `git status --short`, then read the untracked files it lists
  - leave out `specs/` and the excluded files from step 1
- ask, for each acceptance criterion:
  - where it's implemented (file:line)
  - which tests exercise it
  - a verdict: covered, partial or gap
- also ask for:
  - behavior in the diff that the spec doesn't ask for
  - validation, failure and cleanup paths with no test (a failed or half-finished create, a
    crash between steps, a VM already gone, bad input to an IPC channel, a wrong host key)
  - a cloud resource that is created without the session's tag, or that nothing deletes
  - an IPC channel that isn't on the preload allowlist or isn't validated in the main process,
    renderer code that reaches Node, SSH open to more than the Developer's IP, a host key trusted
    on first use, or anything that puts a token, key or password in user-data, a log or SQLite
  - Electron, Node or OS-specific code in `src/core`, a shell-out to an OS-specific tool, or a
    path built without `node:path`
  - a change to stored data that would lose an existing user's sessions or settings

Verify every gap and finding the agent reports against the code before you accept it. Drop what
doesn't hold up.

## 4. Run the full suite

Run `pnpm test:all`. It must pass. Record the test count it prints. If it fails, report the
failure and stop. Don't fix it here; that's `/spec-build`'s job, so set the status back to
`building` and add a task for the fix.

## 5. Write `check.md`

Create `specs/NNNN-slug/check.md` from `check-template.md` in this skill's folder:
- the criteria table from step 2, corrected by the verified findings from step 3
- the test results
- the review findings
- the deviations copied from `plan.md`
- the Release steps copied from `plan.md`
- follow-ups

## 6. Verdict

Republish the spec's review page first (the `review-page` skill): add the check, with the verdict
first, then the criteria table, the test counts and the findings. Put the link in the verdict
message.

- **Gaps, failing tests, or verified findings that are bugs or security problems:** leave the
  status at `built`. Report them and propose the tasks that would close them. The user decides
  whether to add them to `tasks.md` and run `/spec-build` again (set `status: building` when they
  do). A finding that is only a nit, or behavior the spec doesn't cover but that does no harm, goes
  under Follow-ups instead and doesn't hold the verdict.
- **No gaps and no such findings:**
  1. Set `status: done`.
  2. Give a test summary with real counts:
     - **Tests added:** new test files and test functions
     - **Tests modified:** which ones and why
     - **Tests deleted:** which ones and why
     - **Test results:** the test count, and that `pnpm test:all` passed
  3. Offer `/code-review` as an optional extra pass before the commit.

## 7. Commit and pull request (only when the user says yes)

Ask whether to commit, push and open the pull request. Do it only when the user agrees.
- **Stage:** the spec's files by path, never with `git add -A`. That means the code and test
  files from the plan, plus `specs/NNNN-slug/`. Never stage the excluded files from step 1.
- **Commit message:** `<Title> (spec NNNN)`, then a short body (the spec's Summary and the
  criteria count), then the attribution line from the session's instructions.
- **Push and pull request:** `git push -u origin spec/NNNN-slug`, then `gh pr create --base main`
  with the title `<Title> (spec NNNN)` and a body with:
  - the spec's Summary
  - the criteria table and test results from `check.md`
  - links to `spec.md`, `plan.md` and `check.md`
  - the attribution line for pull requests from the session's instructions

  On a re-check after a review fix, the branch already has an open pull request
  (`gh pr view --json number,state`). Then just push, and refresh its body with
  `gh pr edit --body-file` (the new criteria table and test results) instead of creating
  another one.
- **Auto-merge:** `gh pr merge --auto --squash` right away. It merges once the required checks
  pass and every review conversation is resolved (CLAUDE.md, "Git Workflow").
- **Review comments:** wait for them (`gh pr view <n> --comments`, or the review threads with
  `gh api`). Fix each comment and push, or reply with the reason it doesn't apply, then resolve
  the conversation. A fix that changes behavior goes back through the workflow: set
  `status: building` in `spec.md` (the spec is `done` by now, which `/spec-build` doesn't
  accept), add a task for the fix in `tasks.md`, run `/spec-build NNNN` and then
  `/spec-check NNNN` again, and push the result to the same branch, which updates the pull
  request.
- When it merges, `git switch main && git pull --ff-only origin main` and delete the local
  branch. Never force-push.

## 8. Release (a separate question)

Merging doesn't release: it only updates `main`. A `v*` tag builds the installers on Windows,
macOS and Linux and publishes the GitHub Release (`docs/design.md`, "Release"), so ask
separately whether to release, and only after the pull request has merged. Before releasing,
list the plan's Release steps (a role change, a signing setting, a migration to watch) and
confirm they are done. Never tag without the user's go-ahead.
