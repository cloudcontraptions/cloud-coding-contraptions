# Tasks: 0002 Sign in with a Claude subscription

Plan: [plan.md](plan.md). `/spec-build` works through these in order and ticks each one when its
tests pass. The build starts only once spec 0001 is `done` (`specs/README.md`, "One spec at a
time").

- [x] **T1** (AC-1, AC-7, AC-8) The rules for how Claude Code signs in
  - Tests first: `src/core/settings/claude-auth.test.ts`:
    - the default: no choice and a key saved → "api-key"; no choice and no key → "subscription";
      a saved choice wins;
    - `sessionEnvProblem`: `CLAUDE_CODE_OAUTH_TOKEN` gives the AC-7 message in either mode;
      each of `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`,
      `CLAUDE_CODE_USE_VERTEX` and `CLAUDE_CODE_USE_FOUNDRY` gives the AC-8 message naming it in
      subscription mode, and nothing with the key; other names pass.
  - Files: `src/core/settings/claude-auth.ts` (new), `src/core/settings/settings.ts` (`claudeAuth`
    optional, no default), `src/core/settings/settings.test.ts`.
- [x] **T2** (AC-9) Each session records how it signs in
  - Tests first: `src/core/store/store.test.ts`: migration 002 adds `claude_auth`; a session row
    from before it reads back as "api-key"; a new row keeps "subscription".
  - Files: `src/core/store/migrations/002-claude-auth.ts` (new), `migrations/index.ts`,
    `src/core/store/sessions.ts`, `src/core/sessions/types.ts`.
  - Note: `planOpen` already resolves the mode and `createSessionRecord` records it, so the record
    type stays whole; T4 makes the rest of opening follow it.
- [x] **T3** (AC-3, AC-7, AC-8) The VM agent configures Claude Code for the session's mode
  - Tests first:
    - `src/agent/secrets.test.ts`: secrets without a key are accepted; `api-key` fails with "This
      session signs in with a Claude subscription" when there's no key.
    - `src/agent/claude.test.ts`: `configure-claude` with "subscription" writes no `apiKeyHelper`
      and removes one already there; with "api-key" it writes it as before. `claudeLaunch` strips
      `CLAUDE_CODE_OAUTH_TOKEN` in both modes, and the AC-8 names in subscription mode, even when
      the Developer's variables carry them. A session info with an unknown `claudeAuth` is refused.
  - Files: `src/agent/session.ts`, `src/agent/secrets.ts`, `src/agent/claude.ts`,
    `src/core/sessions/agent-client.ts` (`VmSecrets.anthropicApiKey` optional,
    `VmSessionInfo.claudeAuth`).
  - Note: `claude-auth.ts` has no dependencies (the zod enum moved to `settings.ts`), so the VM
    agent shares the refused names and stays one dependency-free file. A session info without
    `claudeAuth`, from a VM configured before this spec, reads as "api-key".
- [x] **T4** (AC-2, AC-8, AC-9) Opening, resuming and closing follow the session's mode
  - Tests first, in `tests/integration/`:
    - `open-session.test.ts`: with "subscription" and no key saved, a session opens and its
      record says "subscription" (AC-2); with a refused variable saved, it doesn't start, gives
      the AC-8 message and creates nothing (AC-8); a saved `CLAUDE_CODE_OAUTH_TOKEN` never reaches
      the VM.
    - `stopped.test.ts`: a key session and a subscription session; switch the setting; resume
      both: the key session gets its key, the subscription session none (AC-9).
  - Files: `src/core/sessions/open.ts` (`planOpen` records the mode; `vmSecrets(ctx, settings,
    mode)`; `configureClaude` gets the mode), `resume.ts` (`ensureClaude`, `resume` use the
    record's mode), `close.ts` (the write before a wip push from spec 0001's T46 uses the
    record's mode).
  - Note: only a new session refuses a variable that bills around the subscription. Resume,
    reattach and a wip push leave such a variable out, since the session's mode can't change: a
    variable saved after switching back to the key doesn't stop a subscription session resuming.
    Spec 0001's "refuses without an Anthropic API key or GitHub token" now chooses the key first.
- [x] **T5** (AC-3, AC-4, AC-5) The fake Claude Code can be signed out and sign in
  - Tests first: `tests/integration/fake-provider.test.ts`: the fake says it's signed out
    without a key or a credential, and has a key when it gets one; typing `/login` and then a
    pasted code writes a fake credential to the fake VM's `~/.claude/.credentials.json`; at
    start it reads that file and says it's signed in.
  - Files: `src/core/providers/fake/fake-claude.ts`, `src/core/providers/fake/fake-vm.ts` (if it
    passes the home folder or the mode).
- [x] **T6** (AC-3, AC-4, AC-5, AC-6, AC-9) The subscription session lifecycle against the fake cloud
  - Tests first, in `tests/integration/`:
    - `open-session.test.ts`: the VM's `/run/ccc` holds no Anthropic key, Claude Code's settings
      have no `apiKeyHelper`, and the fake says it's signed out (AC-3). The app sends no terminal
      input of its own and runs no agent or shell command that reads `~/.claude`; the fake
      `/login`, typed and pasted through the attached terminal, signs it in (AC-4).
    - `reattach.test.ts`: after the fake sign-in, an app restart reattaches to a signed-in fake
      (AC-5). `stopped.test.ts`: the same after stop and Resume (AC-5, AC-9).
    - `close-session.test.ts`: after the fake sign-in and a close, the fake credential is in no
      file of the profile: SQLite, the log, the secrets folder, the transcripts (AC-6).
  - Files: the tests above, and `tests/integration/helpers/session-env.ts` (a subscription
    variant).
  - Note: these tests passed on their first run, because T3 to T5 built what they exercise. Two
    deliberate breaks proved they aren't vacuous: an apiKeyHelper written for every session failed
    the AC-3, AC-4 and AC-6 tests, and the fake writing the pasted code into its transcript failed
    the AC-6 test. The helper is `loginThroughTerminal`; tests choose the subscription with
    `saveSettings`.
- [x] **T7** (AC-1, AC-6, AC-7, AC-8) IPC and the main process
  - Tests first, in `src/main/ipc.test.ts`:
    - `settings:get` returns the resolved mode;
    - `secrets:save` requires `claudeAuth`, saves it, and refuses with `{ ok: false, error:
      "variable" }` and the AC-7 or AC-8 message for variables being saved, for saved ones when
      none are sent, and when switching to the subscription;
    - `settings:save` keeps the stored mode;
    - summaries carry `claudeAuth`, null for an orphan;
    - text sent through `terminal:input` never reaches the log (AC-6);
    - the startup clean-up removes a saved `CLAUDE_CODE_OAUTH_TOKEN`, keeps the other variables,
      deletes the secret if none is left, and logs only the name (AC-7).
  - Files: `src/shared/ipc.ts`, `src/main/ipc-handlers.ts`, `src/main/index.ts` (the startup
    clean-up, through a function in `src/core/settings/claude-auth.ts`),
    `src/core/sessions/session-manager.ts` (the summary).
  - Note: the clean-up, `removeSavedOauthToken`, is tested in `claude-auth.test.ts`; `index.ts`
    calls it at startup and logs a warning with the name only. The terminal-input test passed
    before any change: terminal input was never logged, and it now guards that. The renderer's
    type errors from the new `secrets:save` shape are fixed in T8.
- [x] **T8** (AC-1, AC-7, AC-8) Settings offers the choice
  - Tests first, in `tests/e2e/settings.spec.ts`:
    - a fresh profile shows "My Claude subscription" chosen, with the AC-1 hint and no API key
      field; choosing "An Anthropic API key" shows the field; a profile with a key saved starts on
      the key; all of it by keyboard;
    - adding `CLAUDE_CODE_OAUTH_TOKEN` shows the AC-7 message and saves nothing;
    - in subscription mode, adding `ANTHROPIC_API_KEY` shows the AC-8 message naming it; with a
      variable already saved, switching to the subscription shows it too.
  - Files: `src/renderer/settings/SettingsDialog.tsx`, `src/renderer/styles.css` (if the hint
    needs it).
  - Note: the four tests failed against the old dialog and pass on the new one. "A profile with a
    key saved starts on the key" is proven in `ipc.test.ts` (an end-to-end test can't save a key
    without a choice any more); end to end, a saved key choice is kept across a restart. The
    choice is disabled with no keychain, like the credential fields, because it's saved with
    them. A refused variable shows under the variables, announced.
- [x] **T9** (AC-2, AC-3) New session and the sign-in note
  - Tests first:
    - `src/renderer/tabs/tabs.test.ts`: a subscription session seen going from starting to
      running is marked for the note; a reattached running session, or a key session, is not;
      Dismiss clears the mark.
    - `tests/e2e/session.spec.ts`: on the subscription with no key, New session lists nothing
      missing and opens the tab (AC-2); the note's text shows over the terminal, is announced, and
      Dismiss, by keyboard too, hides it (AC-3).
  - Files: `src/renderer/dialogs/NewSessionDialog.tsx`, `src/renderer/tabs/tabs.ts`,
    `src/renderer/tabs/SessionTab.tsx`, `src/renderer/App.tsx` (if the reducer's actions change).
  - Note: the reducer tests failed first, then passed. The end-to-end tests were written with the
    code, and a second one checks a key session shows no note. A resumed session isn't marked
    either: it went from stopped, not from starting, to running.
- [x] **T10** The end-to-end tests from spec 0001 keep passing on the new default
  - Tests: the whole of `tests/e2e`. `configureApp` (`tests/e2e/helpers.ts`) passes
    `claudeAuth: "api-key"`; `settings.spec.ts`'s key tests choose "An Anthropic API key" first;
    `session.spec.ts`'s "Anthropic API key" check runs in key mode.
  - Files: `tests/e2e/helpers.ts`, `tests/e2e/settings.spec.ts`, `tests/e2e/session.spec.ts`.
  - Note: six spec 0001 tests broke, as planned. Besides choosing the key first, `getByLabel`
    for "Subscription" and "Anthropic API key" is now exact: Playwright matched "My Claude
    subscription" and "An Anthropic API key" too. A `chooseClaudeAuth` helper saves the choice
    alone. The Linux keyring test (skipped on Windows) now checks the choice is disabled. Whole
    suite: 38 passed, 1 skipped.
- [x] **T11** (AC-3, AC-9) The live test opens its second session on the subscription
  - Tests: `tests/live/azure-session.test.ts`. Before opening session B, the test switches the
    setting to "subscription". On B's VM, `claude auth status` exits 1 with `authMethod` `"none"`,
    and `/run/ccc` holds no Anthropic key (AC-3). On A, opened with the key before the switch, it
    still reports `"api_key_helper"` (AC-9). It records B's first screen for the risk in
    `plan.md`. Without the `CCC_LIVE_*` variables the Azure tests skip; the type check and ESLint
    cover the change.
  - Files: `tests/live/azure-session.test.ts`, `tests/live/helpers.ts`.
  - Then, when the Developer asks: `pnpm test:live`, and the manual check for AC-4 and AC-5
    (`plan.md`, "Test strategy").
  - Note: not run (it costs money); the type check and ESLint pass, and without the `CCC_LIVE_*`
    variables the Azure tests skip. The idle check counts Claude Code as waiting from boot until a
    hook says otherwise, so B, signed out, still deallocates itself for the idle test. B's first
    screen is printed with `console.info`.
- [x] **T12** Update docs: `docs/design.md` (the changes listed in `plan.md`, "Fit with the
  design"); `README.md` ("Running from source": a Claude plan or an API key; Settings' new
  choice); `CLAUDE.md` ("Current Status")
- [x] **T14** (AC-8) A plain Settings save checks the saved variables too (found by the check's
  fresh review, 2026-12-16)
  - A profile from spec 0001 with `ANTHROPIC_API_KEY` saved as a variable and no key starts on the
    subscription; saving only, say, the idle limit called `settings:save` alone, which didn't
    check variables. AC-8 says Settings refuses whenever such a variable is already saved.
  - Tests first, in `src/main/ipc.test.ts`: "refuses to save Settings on the subscription with a
    billing variable already saved" failed, then passed.
  - Files: `src/main/ipc-handlers.ts` (`settings:save` checks the saved variables against the
    resolved mode; `savedSessionEnv`), `src/shared/ipc.ts` (`variables` in the field errors),
    `src/renderer/settings/SettingsDialog.tsx` (shown under the variables).
- [x] **T13** Run `pnpm test:all`; all checks pass
  - Note: exit 0 before T14 (360 unit and integration, 38 end to end, 1 skipped) and after it
    (unit 240, integration 121, end to end 38, 1 skipped).

## Not part of this spec

<!-- /spec-build lists here any files that already had uncommitted changes when the build
started, so /spec-check leaves them out of the review and the commit. -->
