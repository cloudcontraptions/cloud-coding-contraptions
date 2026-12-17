# Check: 0001 Session tabs on Azure

Checked 2026-12-16 on branch `spec/0001-session-tabs-on-azure` (base `efddbf4`, all changes
uncommitted). This is the seventh check.
- The first, on 2026-12-12, added T28 to T32.
- The second, on 2026-12-13, added T33 to T36, and the live run that day added T37 and T38.
- The third to sixth, on 2026-12-14, added T39 to T48 (T42 came from the fourth's build).
- This one added T49 and T50, found by its review, and built them.

All 50 tasks are built.

**Verdict: done, with the live run still owed.**
- Every criterion has tagged tests that ran and assert its outcome, and `pnpm test:all` passes.
- The sixth check's four findings are fixed (T45 to T48).
- This check's review found two more bugs, both fixed in this check with tests first:
  - Settings didn't recommend an API key with a spend limit (G1, T49);
  - an interrupted turn kept an idle VM from stopping (G2, T50).
- The live Azure test didn't run at this check, because this environment has no `CCC_LIVE_*`
  variables. The Developer decided at the sixth check to run it after T45 to T48. It is owed before
  the pull request:
  - it proves T48's fix to the test itself;
  - it proves closing a session whose VM stopped itself (T43) on Azure;
  - it runs T46 and T50 on a real VM.

**Decided by the Developer at the third check (2026-12-14):** fix C1 as T39; keep the other
findings as follow-ups; run `pnpm test:live` again once T39 is built, in the next check.

**Decided by the Developer at the fourth check (2026-12-14):** fix D1 as T40, with a spec change
that also offers "Delete without saving" after a failed transcript save; fix D2 as T41, telling a VM
that is shut down but still allocated apart and saying Azure still bills it (no new Azure right);
run `pnpm test:live` after T40 and T41, as part of the next check. Status back to `building`.

**Decided by the Developer at the fifth check (2026-12-14):** fix E1 as T43: closing a running
session that can't connect asks Azure for the VM's power state first, and closes a stopped VM by
starting it. Fix E2 as T44, with a spec change: "Delete without saving" is also offered when the
check for unsaved work keeps failing. Run `pnpm test:live` again after both, as part of the next
check. Status back to `building`.

**Decided by the Developer at the sixth check (2026-12-14):** fix F1 as T45, so a dismissed error
shows again when it happens again and "Delete without saving" stays reachable; F2 as T46, writing
the secrets to the VM before a wip push; F3 as T47, keeping the session when the VM can't be reached
to check again; and F4 as T48, the live close test polling Azure's list. Run `pnpm test:live` again
after T45 to T48, as part of the next check. Status back to `building`.

**At this check (2026-12-16):** the Developer asked to finish building and checking this spec, then
move on to spec 0002, while they were away. T45 to T48 were built. The review's two bugs (G1, G2)
were fixed as T49 and T50: each fix is the spec's own wording or uses the hooks the design already
relies on, so neither needed a decision. Everything else the review found is a follow-up below.

## Acceptance criteria

The live Azure test (`tests/live/azure-session.test.ts`) ran three times before this check:
- on 2026-12-13, before T33 to T38;
- on 2026-12-14 at the fifth check, after T42;
- on 2026-12-14 at the sixth check, after T44.

Rows that rely on it say what those runs proved. It didn't run at this check.

| AC | Criterion | Tests (tag `Spec 0001 AC-n`) or command checks | Result |
|---|---|---|---|
| AC-1 | Connect Azure | `src/core/providers/azure/account.test.ts` (identity from the CLI token, subscriptions by name, sizes with 8 vCPUs and 32 GB suggested); `src/core/settings/settings.test.ts`; `src/core/store/store.test.ts`; `src/main/ipc.test.ts` "saves Settings only with a subscription, region and size from the lists"; `tests/e2e/settings.spec.ts` "Settings connects Azure with the CLI sign-in and shows the subscription" (asserts "Connected", the subscription's name and no Azure secret field), "Settings works by keyboard only" | ✅ covered (fake Azure); live passed in all three runs |
| AC-2 | Not signed in to Azure | `account.test.ts` (no CLI, no sign-in); `tests/integration/open-session.test.ts` "refuses when the Azure CLI isn't signed in"; `ipc.test.ts` "checks only changed Azure choices against the lists"; `tests/e2e/settings.spec.ts` "signed out, Settings shows the az login help and creates nothing"; `tests/e2e/session.spec.ts` "the New session dialog and the tabs have labels and roles" | ✅ covered |
| AC-3 | Credentials kept safe | `src/core/secrets/secret-store.test.ts`; `src/main/safe-storage.test.ts`; `ipc.test.ts` (status without values, save, no keyring); `src/core/sessions/transcript.test.ts`; `tests/integration/close-session.test.ts` "removes the API key, the GitHub token and the variables from the saved transcript", "removes the secrets when the session is closed after the app restarts"; `tests/e2e/settings.spec.ts` "the key, token and variables appear in plain text in no profile file" | ✅ covered. The Linux no-keyring end-to-end test is skipped off Linux and first runs in CI's Linux job; the refusal itself is unit-tested |
| AC-4 | Open a session | `names.test.ts`; `state-machine.test.ts`; `src/agent/status.test.ts`; `custom-data.test.ts` (setup's step status); `github.test.ts` (repos the token can push to); `tests/integration/open-session.test.ts` "creates the VM, installs tools, clones and starts Claude Code, one step at a time"; `tests/e2e/session.spec.ts` "New session opens a tab that shows each step, then a working terminal", shortcuts and labels tests; `claude.test.ts` "trusts only the session's repo folder in Claude Code" (T37) | ✅ covered (fake VM); live passed in both runs on 2026-12-14: two real VMs ran Claude Code in the repo, on its prompt with no question first |
| AC-5 | No sign-in prompts | `src/agent/claude.test.ts` (`apiKeyHelper`, gh as git's credential helper, `GH_TOKEN`); `src/agent/secrets.test.ts`; `github.test.ts`; `open-session.test.ts` "sets up git and Claude Code without a sign-in", "sends the secrets only on write-secrets' stdin"; `claude.test.ts` "trusts only the session's repo folder…" (T37); `close-session.test.ts` "starts the VM, then pushes its unsaved work to wip/<session name> and deletes everything" (T46: the fake VM now refuses a push without the token, as GitHub does) | ✅ covered; live passed in both runs on 2026-12-14: the real Claude Code answered with the API key, and `gh` and `git push` worked with the token |
| AC-6 | Only the app can reach a session | `network.test.ts` "allows SSH from the Developer's IP/32 only"; `custom-data.test.ts` (sshd: `dev`, public key only, only the app's host key); `vm.test.ts` (key only, no password); `keys.test.ts`; `tests/integration/host-key.test.ts` (wrong host key refused, only the session key offered); `fake-provider.test.ts` | ✅ covered; live passed in all three runs |
| AC-7 | Tokens stay out of the VM's records | `custom-data.test.ts` (no secret in the custom data, no swap, `/run/ccc` tmpfs); `src/agent/secrets.test.ts`; `claude.test.ts` "writes no token into any file in the home folder"; `log.test.ts`; `failed-start.test.ts` "redacts secrets from the reason"; `open-session.test.ts` "keeps every secret and the session key out of SQLite and the log" | ✅ covered; live passed in all three runs (no swap, `/run/ccc` on tmpfs, neither token on any disk) |
| AC-8 | Sessions are kept apart | `network.test.ts` "denies traffic from and to the sessions subnet, by its range"; `open-session.test.ts` "opens two sessions at once, each on its own VM" | ✅ covered; live passed in all three runs (the first session's SSH port timed out from the second) |
| AC-9 | Closing with unsaved work | `src/agent/work.test.ts`; `close-session.test.ts` "with unsaved work, lists the files and commits and deletes nothing", "checks for unsaved work when Claude Code exits", "keeps running when asked"; `tests/e2e/session.spec.ts` "closing with unsaved work lists it, keeps running, or pushes it to a wip branch", "Discard changes, chosen by keyboard…", "Claude Code exiting with unsaved work asks the same question"; "closing a session whose work can't be checked" (3 tests) and its end-to-end test (T44); "starts the VM and lists its unsaved work" (T43); `close-session.test.ts` "keeps the session when the VM can't be reached to check for unsaved work again" (T47) | ✅ covered |
| AC-10 | Push to a wip branch | `src/agent/wip.test.ts`; `names.test.ts`; `close-session.test.ts` "pushes to wip/<session name>, then deletes", "keeps the VM and the tab when the push is rejected, with the error", "keeps the work on the session, marked as pushing, until the push ends" (T35); "starts the VM, then pushes its unsaved work to wip/<session name>…" (T46); `tests/e2e/session.spec.ts` (push closes the tab; "Push to a wip branch shows the push until it ends…" (T35); "a push rejected twice with the same error shows the error both times" (T45)) | ✅ covered |
| AC-11 | Ending a session deletes everything it created | `cleanup.test.ts`; `close-session.test.ts` (transcript saved and everything deleted, discard, a failed delete retried, "offers Delete without saving…", an orphan's failed delete, a sign-in that can't see the subscription (T39), a transcript that can't be saved (4 tests, T40 and T47), a VM that stopped while the app wasn't connected (5 tests, T43 and T46)); `reattach.test.ts` (a VM deleted outside the app, T33); `tests/e2e/session.spec.ts` "Discard changes…", "closing a session whose VM can't be reached offers Delete without saving", "a session whose transcript can't be saved offers Delete without saving", "a dismissed error shows again when the same close fails again" (T45) | ✅ covered (fake Azure). Live at the fifth check: the running session closed and left nothing tagged and no role assignment. At the sixth, the same close deleted everything (Azure's activity log), but the test's one read of the list failed (F4, fixed by T48). Closing the session whose VM deallocated itself hasn't run on Azure yet: it's the owed live run |
| AC-12 | Sessions outlive the app | `tests/integration/reattach.test.ts` (output written while detached; Claude Code restarted with `--continue`); `host-key.test.ts` (pty); `tabs.test.ts`; `tests/e2e/reopen.spec.ts` (killed, and quit); `reattach.test.ts` "keeps a session started under another Azure sign-in…", the provider contract (T33); "keeps a session whose subscription the sign-in can't see…", `clients.test.ts`, `sessions.test.ts`, `vm.test.ts` (T39) | ✅ covered |
| AC-13 | Only the Developer's own sessions | `src/core/providers/azure/sessions.test.ts`; `fake-provider.test.ts`; `reattach.test.ts` "ignores VMs of another owner or installation", "shows a VM this installation made but has no record of…", "treats a session opened during the startup check as a session, not an orphan" (T34) | ✅ covered |
| AC-14 | Idle sessions stop | `src/agent/idle.test.ts`; `custom-data.test.ts` (timer); `roles.test.ts`, `role-actions.test.ts`, `vm.test.ts` (self-stop role on that VM only; start); `settings.test.ts` (2 hours, 10 to 1440 minutes); `tests/integration/stopped.test.ts`; `tests/e2e/stopped.spec.ts`; T41's tests (shut down but still allocated); T43's tests; `claude.test.ts` "tells the idle check Claude Code is waiting after an interrupted or failed turn" (T50) | ✅ covered (fake VM). Live in both runs on 2026-12-14: the idle VM deallocated itself while the busy one kept running. T50's hooks haven't run on a real VM yet |
| AC-15 | A failed start leaves nothing behind | `state-machine.test.ts`; `cleanup.test.ts`; `failed-start.test.ts` (create, setup, clone, start; a failed cleanup kept for retry); `reattach.test.ts` "finishes sessions left creating, preparing, failed, deleting or closing"; `fake-provider.test.ts`; `tests/e2e/session.spec.ts` "a failed start shows the step and the reason, and leaves no VM" | ✅ covered; live passed in all three runs |
| AC-16 | The Developer's IP changed | `public-ip.test.ts`; `network.test.ts` "replaces the SSH rule's source with the new IP"; `tests/integration/ip-change.test.ts` (while running, and at startup) | ✅ covered; live passed in both runs on 2026-12-14: the rule followed the IP and the terminal reconnected by itself |
| AC-17 | Quitting with sessions running | `src/main/quit.test.ts` (running and closing counted, starting and deleting counted apart, Quit and Cancel; stopped but still allocated, T41); `tests/e2e/quit.spec.ts` (two sessions, Quit leaves the session running, a session still starting, none running, an orphan tab named); `failed-start.test.ts` (a failed session's VM left) (T36) | ✅ covered |
| AC-18 | Extra environment variables | `settings.test.ts`; `secret-store.test.ts`; `ipc.test.ts` (save, clear); `claude.test.ts`; `open-session.test.ts` "gives Claude Code the Developer's variables, stored on the VM only under /run/ccc"; `tests/e2e/settings.spec.ts` (saved encrypted; checked, replaced and cleared) | ✅ covered. Since T46, the variables are written again before a wip push from a VM the app started |

- Every tag names a criterion that exists; all 18 have tagged tests.
- The spend-limit recommendation (non-functional requirements, "Security and abuse") has its own
  end-to-end test, untagged because it isn't a criterion: `settings.spec.ts` "Settings recommends a
  narrow GitHub token and an API key with a spend limit" (T49).
- **Command checks:** the plan's test strategy has none. T2's `gh workflow view ci.yml` returns 404
  until the workflow is pushed; the local `.github/workflows/ci.yml` defines one `checks` job on
  `windows-latest`, `macos-latest` and `ubuntu-latest`. Its first run comes with the pull request.

## Test results

- `pnpm test:all` at this check, after T49 and T50: exit 0.
  - Type check, ESLint and the Prettier check clean.
  - 42 files and 313 unit and integration tests passed (unit 213, integration 100).
  - End to end: 32 passed, 1 skipped (the Linux keyring test).
- Before T49 and T50 it also passed (312, and 31 end to end), twice: once at the end of the build,
  and once for this check.
- End to end ran on: Windows 11. CI runs Windows, macOS and Linux once the branch is pushed.
- Live cloud at this check: not run. This environment has none of the `CCC_LIVE_*` variables, so
  `pnpm test:live` skipped its 11 Azure tests (its 4 screen tests passed), and created nothing.
- Live cloud, at the sixth check ("Cloud Contraptions MPN", `eastus`, 17.5 minutes): 14 of 15
  passed.
  - All four screen tests and ten of the eleven Azure tests passed: AC-1, AC-15, AC-4, AC-8, letting
    go of the second session, AC-5, AC-6, AC-7, AC-16 and AC-14 (the idle VM deallocated itself).
  - The AC-11 test failed on its own one read of the list (F4). Its `afterAll` deleted the rest and
    the resource group.
  - Afterwards nothing of the app's was left in the subscription, and the scratch repo had only
    `main`.
- Live cloud, at the fifth check (39 minutes): 14 of 15 passed, the same ten Azure tests. Closing
  the second session, whose VM had deallocated itself, failed with "couldn't reach the VM" (E1,
  fixed by T43).
- Live cloud, 2026-12-13 (17 minutes): 7 of 11 passed (AC-1, AC-15, AC-4, AC-8, letting go of the
  second session, AC-6 and AC-7). The other four failed on Claude Code's folder-trust prompt (T37).

## Review findings

A fresh review read `spec.md`, `docs/design.md` and the whole change, but not the plan or tasks.
Each finding below was checked against the code.

**Bugs found at this check, fixed in it:**

- **G1. Settings didn't recommend an API key with a spend limit.** The spec's non-functional
  requirements say "Settings recommends a GitHub token limited to chosen repos and an API key with a
  spend limit". The token's hint did. The key's hint only said "Claude Code in each session uses
  it." (`SettingsDialog.tsx`). T49 adds "A key in a workspace with a spend limit is best: anything
  running in a session can read it.", the README's advice, with an end-to-end test.
- **G2. An interrupted turn kept an idle VM from stopping (AC-14).** The idle check counts Claude
  Code as working from its UserPromptSubmit hook until its Stop hook (`src/agent/idle.ts`).
  - Claude Code's hooks reference (code.claude.com/docs/en/hooks): Stop "does not run if the
    stoppage occurred due to a user interrupt", and API errors run StopFailure instead.
  - So after the Developer pressed Esc, or a turn ended on an API error, Claude Code sat at its
    prompt, but the VM never stopped and Azure billed it until the session was closed.
  - T50 adds Claude Code's Interrupt and StopFailure hooks, which mark Claude Code as waiting, as
    Stop does, with a unit test.

**Fixed since the sixth check:**
- F1 (T45): a dismissed error shows again when the same error happens again, and "Delete without
  saving" stays reachable without the banner.
- F2 (T46): the secrets are written again before a wip push, so a push from a VM the app started
  has the GitHub token.
- F3 (T47): after a failed transcript save, "Delete without saving" deletes nothing when it can't
  reach the VM to check again.
- F4 (T48): the live close test polls Azure's list for up to 5 minutes.

**Fixed at earlier checks:**
- At the fifth: E1 (T43) and E2 (T44).
- At the fourth: D1 (T40), D2 (T41), and T42.
- At the third: C1 (T39).
- At the second: B1 (T33), B4 (T34), B5 (T35), B7 (T36), and the fake provider's `getSessionVm`
  owner check (T33).

**Follow-ups (nits, or no harm to what the spec asks):**

- New at this check:
  - A turn waiting at a permission prompt still counts as working, so a VM left on one doesn't
    stop. Claude Code's Notification hook (`permission_prompt`) could mark it as waiting. But
    approving the prompt fires no hook, so Claude Code could then work while it's marked as waiting,
    and the VM could stop mid-turn, unless another hook marks it working again. That trade-off is
    the Developer's to make.
  - Resume, and reattach after the VM restarted, run `claude --continue`. The docs don't say what
    that does when the session has no conversation yet (the Developer never sent a prompt). In print
    mode, Claude Code 2.1.351 starts a new conversation and exits 0. If the interactive mode exited
    instead, the tab would see Claude Code end, and the app would close a clean session by itself.
    No live test resumes a session.
  - A wrong host key fails a connect, and the connect loop retries it like any error until its
    deadline (5 minutes while starting). It never connects, so the pin holds, but a real mismatch
    looks like a slow boot and ends as a generic failure. No test drives one through the session
    manager.
  - The main process doesn't check that the Developer can push to the repo a session opens; only
    the dialog's list does. A repo whose access changed clones, and its wip push fails later; the VM
    is kept with the error.
  - The session key is saved before the session's record. A crash between the two leaves an
    encrypted key file that nothing deletes.
  - The Azure owner's ID is kept for the app's run. After `az login` as another account mid-run,
    closes and deletes use the old ID until the next sign-in check.
  - The self-stop role definition is created once per subscription and never deleted. Azure can't
    tag a role definition; it's found by name, and the README and `docs/design.md` describe it.
- From the sixth check:
  - An orphan's tab deletes its VM in one step, with "Delete its VM" or by closing the tab.
    `session-manager.ts` says the renderer confirms first, but nothing does, and `plan.md`
    (Cleanup) puts "Delete" behind a confirmation. Its work can't be reached without the lost key
    either way.
  - Closing a session while it starts waits for the current step to end (`stopRun`). The Azure
    calls take no abort signal, and the role assignment retries for up to 2 minutes, so the close
    can sit for minutes with no sign of progress.
  - Resuming a stopped session, or closing one, starts the VM first. If the connection then fails,
    the tab still says Stopped, and that Azure no longer bills it, while the VM runs, until the
    VM's idle limit stops it; the quit question doesn't count it. The error shows, and Resume or
    Close tries again.
  - The push and the transcript reconnect within 3 seconds (`retryMs`), against 60 for the
    unsaved-work check. A connection that drops right then fails the push; the VM is kept, and the
    tab shows why.
  - When the work check fails on a connection that has dropped without the app noticing yet, the
    check again reuses it (`session-manager.ts`), and the Developer is told the work couldn't be
    checked, not that the VM can't be reached. It heals once SSH's keepalive notices, in about a
    minute. (T47's check again treats a connection dropped mid-check as unreachable.)
  - Quitting during a close's transcript save stores "The transcript couldn't be saved" as the
    session's error (`close.ts`), and the tab shows it after the restart.
  - A settings row that isn't valid JSON throws at startup (`src/core/store/settings.ts`); only the
    app writes it.
  - After the next start's retry deletes a failed session's VM, its tab still shows the old
    "couldn't delete its VM" text. A failed tab says "The app deletes everything it created" even
    while its delete is failing.
  - Secret files are written in place, not atomically (`secret-store.ts`). A crash mid-write leaves
    a session key that can't be decrypted; that session can then only be closed with "Delete without
    saving".
  - When Claude Code exits while the VM can't be reached, the tab shows the error, and "Delete
    without saving" appears only once the Developer closes the tab.
  - `setup.sh` installs Claude Code, uv and rustup with unpinned `curl | sh` installers.
  - A connect fails at once, without retrying, when pointing the SSH rule at this computer's IP
    fails (a passing Azure error, or both IP lookups down), even when the old rule would still
    work. While a session starts, that fails the start and deletes the VM.
  - A session left deleting is deleted in the background at startup while the app lists the VMs. If
    its delete ends between the list and the read of the known sessions, its VM shows as an orphan
    tab for a moment; closing that tab deletes nothing more.
  - A killed live run leaves its `ccc-<install>-eastus` resource group, findable by its tag.
  - T35's edit left the fake provider's "Stops every VM's SSH server" doc comment above `hold`
    instead of `shutdown`.
- Still open from the second check:
  - B3: two connects at the same moment leave one SSH connection open until the VM goes or the app
    quits, and the idle check counts it. Two closes at the same moment both run (two clicks while a
    close connects), and the second logs an error.
  - B6: values shorter than 8 characters are never redacted, so a short variable can reach the log
    or a transcript.
  - B8: a new session can reuse a closed one's name (about 1 in 1.7 million for each earlier
    session of the repo); its wip push replaces the old branch, and its transcript folder is the old
    one's.
  - The wip push commits untracked files that aren't ignored; the dialog lists them first.
  - SSH commands have no time limit; no realistic hang was found.
  - The quit question waits for an answer with no time limit: if the window goes away, reloads or
    crashes while it's open, or a quit comes before the window listens, later quits are refused
    until the app is killed.
  - A settings row that fails a future, stricter schema resets every setting to its default. Add a
    settings migration with the next change to `settingsSchema`.

**Checked and dropped:**
- At this check:
  - IPC error text redacted against no registered values: session errors are redacted before
    they're thrown, and the log redacts every known secret (dropped at the sixth check too).
  - The per-region resource group, network and rule carry no session tag. They're shared by every
    session in the region, as the plan and `docs/design.md` say.
  - Orphan tabs, the extra wip branches for other local branches and stashes, the pre-trusted repo
    folder, the still-billed state and the idle limit's bounds: each is planned, or was decided by
    the Developer, at an earlier check.
- At earlier checks:
  - the IP lookup services (the README names them);
  - the test-only fakes in the main bundle (honoured only unpackaged with `CCC_TEST_FAKES=1`);
  - the CSP's `style-src 'unsafe-inline'` (planned, for xterm.js);
  - Windows device names in transcript file names (Node writes through `\\?\` paths);
  - the untagged OS disk and role assignment (found by names from the session ID, as
    `docs/design.md` says);
  - the role assignment deleted before the VM (AC-15 passed live);
  - the app's role with no condition in its definition (Azure puts conditions on the assignment,
    and the README gives it);
  - Claude Code exiting with nothing unsaved closing the session (AC-9 and AC-11);
  - a session left starting being failed at the next start (AC-15, and the quit question counts
    it);
  - a resource tagged with the session but of a type the app doesn't know stopping its delete
    (deliberate);
  - the host's private key in the custom data (`docs/design.md`, "Creating");
  - `PowerState/deallocating` shown as no longer billed, and the still-billed flag left set after
    the VM runs again;
  - Docker, Rust and earlyoom in `setup.sh` (planned in `plan.md`);
  - the Windows-only branch in the fake provider's `removeTree` (test-only, and it runs on each OS
    in CI).

## Deviations from the plan

- **2026-12-12, T23: the end-to-end fake cloud runs outside the app.** The end-to-end tests run the
  fake cloud in the Playwright process and serve it on `127.0.0.1` with a random token in the URL.
  With `CCC_TEST_FAKE_CLOUD=<url>` set in test mode, the app uses `RemoteFakeProvider`. Honoured only
  when unpackaged with `CCC_TEST_FAKES=1`, and only for `http://127.0.0.1` URLs. Approved by the
  Developer.
- **2026-12-12, T29: an SSH connect ends when the server closes the connection early.** ssh2 gave
  no error when a server sent its version line and then closed, so `connectSsh` never returned.
  It now fails, and the connect loop tries again. Test: `tests/integration/host-key.test.ts`.
  Approved by the Developer.
- **2026-12-13, T37: the session's repo folder is pre-trusted in Claude Code.** `configure-claude`
  marks only that folder as trusted in `~/.claude.json`, so a new tab opens on Claude Code and not
  its folder-trust prompt. The repo's `.claude` settings and hooks then run without Claude Code's
  warning, which stays inside the security model. `docs/design.md` says so. Approved by the
  Developer.

## Release steps

Nothing ships yet: the app runs from source in this spec. After the merge:
- **Required checks:** `ci / checks (windows-latest)`, `macos-latest` and `ubuntu-latest` go into
  the "Protect main" ruleset as required checks, once the ruleset exists.
- **Before the first real use:** a passing `pnpm test:live` against a real subscription.

## Follow-ups

- **Before the pull request:** run `pnpm test:live` (about 40 minutes and $0.50), as the Developer
  decided at the sixth check. It needs `az login` and the `CCC_LIVE_*` variables (CLAUDE.md). It
  proves:
  - T48's fix to the test;
  - closing the second session, whose VM deallocated itself (T43);
  - T46 and T50 on a real VM.

  It runs as a subscription Owner, so the app's role (`roles/azure/ccc-app.json`) stays untested on
  Azure: the unit test compares it only with the hand-written action list in `actions.ts`. The
  README's Azure setup commands haven't been run against Azure either.
- CI's first run comes with the pull request, the Linux keyring test and macOS's keychain included.
- Closing a running session whose VM can't be reached waits up to 60 seconds before asking Azure
  for its power state (T43), with no sign of progress.
- A session variable changed in Settings across a restart, before its session closed, is redacted
  from the transcript only if its old value looks like a token.
- `.prettierignore` and `scripts/vitest-electron.mjs` aren't named in the plan.
- `plan.md`'s AC-17 row in the test strategy still says the quit message "counts running sessions
  only". T29 and T36 changed that, and `tasks.md` records it.
- The review's follow-ups above.
