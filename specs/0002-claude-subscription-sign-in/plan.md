# Plan: 0002 Sign in with a Claude subscription

Spec: [spec.md](spec.md)

## Approach

A new non-secret setting, `claudeAuth` (`"subscription"` or `"api-key"`), chooses how Claude Code
signs in. Each session records the mode it opened with, so Resume, reattach and a wip push follow
the session and never a later change in Settings (AC-9). One small core module holds the rules:
- the default: a saved API key means `"api-key"`, otherwise `"subscription"`;
- the session variables that are refused: `CLAUDE_CODE_OAUTH_TOKEN` always (AC-7), and
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`
  and `CLAUDE_CODE_USE_FOUNDRY` in subscription mode (AC-8);
- their messages.

The Settings dialog, the main process and session start all call that module.

For a subscription session:
- the app writes no Anthropic key to the VM;
- the agent writes no `apiKeyHelper` into Claude Code's settings, and strips the refused names
  from Claude Code's environment;
- Claude Code starts signed out, and the Developer signs in with `/login` through Anthropic's own
  flow;
- the app never reads Claude Code's credentials, never runs a sign-in command, and never types
  into the terminal.

This builds on spec 0001's code: `vmSecrets` in `src/core/sessions/open.ts`, `ensureClaude` and
`resume` in `resume.ts`, the agent's `configureClaude` and `claudeLaunch` (`src/agent/claude.ts`)
and `write-secrets` (`src/agent/secrets.ts`), and the Settings dialog's GitHub choice. It adds no IPC
channel and no cloud resource.

## Fit with the design

It uses the session lifecycle as it stands: Preparing writes the secrets and configures Claude
Code, and Resume writes the secrets again. Only what's written changes. It keeps "No server", "The
user's own sign-ins" and the renderer isolation, and it narrows what the app may store.

`docs/design.md` changes in the same pull request:
- **"Credentials", the Claude Code row:**
  - It becomes: an Anthropic API key, or the Developer's own Claude subscription, signed in with
    `/login` inside the session through Anthropic's own flow. The cloud's own Claude stays a later
    option.
  - "Given to the VM": the key in the tmpfs file, or nothing.
- **"Credentials", the open question:** it's replaced by the rule from Anthropic's terms, with the
  link: the app never collects, stores or passes on a claude.ai sign-in. The sentence "Users can
  still set any environment variable" becomes: any variable except the ones that carry or bypass a
  Claude sign-in.
- **"Session lifecycle", step 2:** a subscription session gets no key and no `apiKeyHelper`.
- **"Security", Secrets:** Claude Code keeps a subscription sign-in on the session VM's disk until
  the session ends; the app never handles it.
- **"The VM agent":** "Claude Code runs it to read the API key" says "in API key mode".

## Reuse

- `src/core/sessions/open.ts`: `vmSecrets` already gathers and checks what a VM gets; it gains the mode.
- `src/core/sessions/resume.ts`: `ensureClaude` and `resume` already write the secrets again; they pass the session's mode.
- `src/agent/claude.ts`: `configureClaude` writes `apiKeyHelper`; `claudeLaunch` already deletes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` before adding the Developer's variables, so stripping after them is a small change.
- `src/agent/secrets.ts`: `parseSecrets` and `apiKey` (the `api-key` command).
- `src/core/settings/settings.ts`: `githubAuth` is the pattern for the new setting; `sessionEnvSchema` stays the shape check.
- `src/main/ipc-handlers.ts`: `secrets:save` already saves `githubAuth` with the credentials; `claudeAuth` follows it.
- `src/renderer/settings/SettingsDialog.tsx`: the GitHub fieldset's radio pattern and hint style.
- `src/renderer/tabs/SessionTab.tsx`: the banner above the terminal (`terminal-banner`).
- `src/core/providers/fake/fake-claude.ts` and `fake-vm.ts`: the fake Claude Code runs on the fake VM with the real agent.

## Modules

| Where | New or changed | Responsibility |
|---|---|---|
| `src/core/settings/claude-auth.ts` | new | `ClaudeAuth` type, `resolveClaudeAuth(settings, hasApiKey)`, the refused names, `sessionEnvProblem(env, mode)` returning the AC-7 or AC-8 message or nothing |
| `src/core/settings/settings.ts` | changed | `claudeAuth` optional in `settingsSchema`, with no default, so an older profile is told apart from a choice |
| `src/core/store/migrations/002-claude-auth.ts` | new | `alter table sessions add column claude_auth text not null default 'api-key'` |
| `src/core/store/migrations/index.ts`, `store/sessions.ts`, `sessions/types.ts` | changed | the migration listed; `claudeAuth` on `SessionRecord`, in `COLUMNS` and on `SessionSummary` |
| `src/core/sessions/open.ts` | changed | `planOpen` resolves the mode and records it; `vmSecrets(ctx, settings, mode)`: no key needed in subscription mode, refuses with the AC-8 message, always drops `CLAUDE_CODE_OAUTH_TOKEN`; `configureClaude` gets the mode |
| `src/core/sessions/resume.ts`, `close.ts` | changed | `ensureClaude`, `resume` and the write before a wip push (spec 0001's T46) pass the session's recorded mode |
| `src/core/sessions/agent-client.ts` | changed | `VmSecrets.anthropicApiKey` optional; `VmSessionInfo.claudeAuth` |
| `src/core/sessions/session-manager.ts` | changed | the summary carries `claudeAuth` (null for an orphan) |
| `src/agent/session.ts` | changed | `SessionInfo.claudeAuth`, validated |
| `src/agent/secrets.ts` | changed | the key is optional; `api-key` fails with "This session signs in with a Claude subscription" when there is none |
| `src/agent/claude.ts` | changed | `configureClaude` sets `apiKeyHelper` for `"api-key"` and removes it for `"subscription"`; `claudeLaunch` strips the refused names for the session's mode after adding the Developer's variables |
| `src/shared/ipc.ts` | changed | the schemas below |
| `src/main/ipc-handlers.ts` | changed | `settings:get` returns the resolved mode; `secrets:save` takes `claudeAuth`, checks the variables (being saved, or already saved) with `sessionEnvProblem`, then saves; `settings:save` keeps the stored `claudeAuth` |
| `src/main/index.ts` | changed | at startup, removes a saved `CLAUDE_CODE_OAUTH_TOKEN` variable (deleting the secret if none is left), and logs the name only |
| `src/renderer/settings/SettingsDialog.tsx` | changed | a "Claude Code" fieldset, subscription first, with the AC-1 hint; the API key field only for `"api-key"`; `envErrors` uses `sessionEnvProblem`; shows the `"variable"` failure under the variables; saves credentials when the mode changes |
| `src/renderer/dialogs/NewSessionDialog.tsx` | changed | asks for "an Anthropic API key" only in `"api-key"` mode |
| `src/renderer/tabs/tabs.ts`, `SessionTab.tsx` | changed | the reducer marks a subscription session it saw go from starting to running; the tab shows the AC-3 note until Dismiss (in memory only) |
| `src/core/providers/fake/fake-claude.ts` | changed | prints whether it has a key or is signed out; a fake `/login` takes a pasted code and writes a fake credential to the fake VM's `~/.claude/.credentials.json`; it reads that file at start to know it's signed in |

- `src/core` keeps no Electron imports.
- No change to `src/preload` (no new channel), the providers or `roles/`.

## IPC channels

No new channel. Three change shape:

| Channel | Direction | Request | Response | Validation | Notes |
|---|---|---|---|---|---|
| `settings:get` | renderer → main | none | settings with `claudeAuth` always set | schema | resolved: saved choice, else "api-key" if a key is saved, else "subscription" |
| `secrets:save` | renderer → main | adds `claudeAuth: "subscription" \| "api-key"` (required) | adds `{ ok: false, error: "variable", reason }` | schema in main, then `sessionEnvProblem` on the variables being saved or, if none are sent, the saved ones | the only path that changes the mode, so AC-8 can't be skipped |
| `sessions:list`, `sessions:changed` | main → renderer | as before | the summary adds `claudeAuth: "subscription" \| "api-key" \| null` | schema | null for an orphan |

`settings:save` keeps its shape. It ignores an incoming `claudeAuth` and keeps the stored one.

## Data on the computer

- **SQLite:**
  - Migration 002 adds `sessions.claude_auth`, `not null default 'api-key'`.
  - Existing sessions all opened with an API key, so they keep using it.
- **Settings:**
  - `claudeAuth` in the settings JSON.
  - A profile without it resolves to "api-key" when a key is saved, else "subscription". It's
    written the first time the Developer saves credentials.
- **Secrets:**
  - None new.
  - The saved API key is kept when the Developer switches to the subscription.
  - A saved `CLAUDE_CODE_OAUTH_TOKEN` variable is deleted at startup; only its name is logged.
  - Nothing about the Claude sign-in is ever stored.

## Cloud resources

None new. A subscription session uses the same VM, NIC, public IP and disk as any session.
- **Cleanup:** unchanged. Claude Code's sign-in lives on the OS disk, which is deleted with the
  session.
- **Cost:** unchanged in Azure. Claude usage draws on the Developer's plan.
- **Roles:** no change.

## Security

Checked against "Security" in `docs/design.md`.
- **Secrets:**
  - A subscription session gets only the GitHub token and the allowed variables, in `/run/ccc` as
    today.
  - The Claude sign-in is written by Claude Code to `~/.claude/.credentials.json` (mode 600) on the
    VM's disk. The app never reads, copies, logs or stores it. The transcript download takes only
    `~/.claude/projects/<repo>` (`transcript.ts`), so it never includes the credentials.
- **Anthropic's terms:**
  - No field takes a claude.ai token.
  - `CLAUDE_CODE_OAUTH_TOKEN` is refused, and removed at startup.
  - Nothing automates `/login`.
- **Terminal input:** the pasted code reaches the VM through `terminal:input` like any keystroke.
  Terminal input is never logged or stored; a test sends a marker through it and searches the log.
- **Host keys, firewall:** no change.
- **Renderer isolation:** no new channel. The renderer only sees whether a session is on the
  subscription.
- **Untrusted input:**
  - A prompt-injected repo can read the VM's sign-in, as it can read the GitHub token, and use the
    Developer's plan from that VM until the sign-in ends. The spec says so.
  - `claudeAuth` is validated as an enum in the agent too.
  - The agent strips the refused names even if a variable got past Settings.

## Windows, macOS and Linux

Same on all three. The copy and paste keys AC-4 names already exist: Ctrl+Shift+C and Ctrl+Shift+V
on Windows and Linux (`Terminal.tsx`), and the Edit menu on macOS. CI runs the end-to-end tests on
all three.

## Test strategy

| AC | Level | Test or command | What it proves |
|---|---|---|---|
| AC-1 | Unit | `src/core/settings/claude-auth.test.ts` | the default: no choice and a key → "api-key"; no choice and no key → "subscription"; a choice wins |
| AC-1 | Unit | `src/main/ipc.test.ts` | `settings:get` returns the resolved mode; `secrets:save` saves the choice |
| AC-1 | End to end | `tests/e2e/settings.spec.ts` | a fresh profile shows "My Claude subscription" chosen, the hint, and no API key field; choosing "An Anthropic API key" shows it; both by keyboard |
| AC-2 | Integration | `tests/integration/open-session.test.ts` | with "subscription" and no key saved, a session opens to running |
| AC-2 | End to end | `tests/e2e/session.spec.ts` | New session doesn't list an API key as missing, and the tab opens |
| AC-3 | Unit | `src/agent/claude.test.ts`, `src/agent/secrets.test.ts` | subscription: no `apiKeyHelper` (an old one removed), refused names stripped from the launch environment, `api-key` fails, no key in the secrets |
| AC-3 | Integration | `tests/integration/open-session.test.ts` | the VM's `/run/ccc` holds no Anthropic key, Claude Code's settings have no `apiKeyHelper`, and the fake Claude Code says it's signed out |
| AC-3 | End to end | `tests/e2e/session.spec.ts` | the note's text shows when the tab reaches the terminal, is announced, and Dismiss (by keyboard too) hides it |
| AC-3 | Live cloud | `tests/live/azure-session.test.ts` | the second session opens on the subscription: on the real VM, `claude auth status` exits 1 with `authMethod` `"none"`, and there's no Anthropic key in `/run/ccc` |
| AC-4 | Integration | `tests/integration/open-session.test.ts` | the app sends no terminal input of its own, and runs no command that reads `~/.claude`; the fake `/login`, typed and pasted through the attached terminal, signs the fake Claude Code in |
| AC-4 | Manual check | `pnpm dev` on Azure, in subscription mode (decision 2) | the real `/login`: copy the link with Ctrl+Shift+C, sign in in the browser, paste the code; Claude Code answers a prompt; `! claude auth status` shows `authMethod` `"claude.ai"` |
| AC-5 | Integration | `tests/integration/reattach.test.ts`, `stopped.test.ts` | after the fake sign-in, restarting the app and stopping then resuming the VM leave the fake credential in place and the fake Claude Code signed in |
| AC-5 | Manual check | as AC-4 | after quitting and restarting the app, and after stopping the VM in Azure and choosing Resume, Claude Code is still signed in |
| AC-6 | Integration | `tests/integration/close-session.test.ts` | after the fake sign-in and a close, the fake credential appears in no file of the profile: SQLite, the log, the secrets folder, the transcripts |
| AC-6 | Unit | `src/main/ipc.test.ts` | text sent through `terminal:input` never reaches the log |
| AC-7 | Unit | `claude-auth.test.ts`, `ipc.test.ts` | `CLAUDE_CODE_OAUTH_TOKEN` is refused with the AC-7 message, in either mode |
| AC-7 | Integration | `tests/integration/open-session.test.ts` | the startup clean-up deletes a saved one and keeps the other variables; a session never gets it |
| AC-7 | End to end | `tests/e2e/settings.spec.ts` | adding it shows the message, and nothing is saved |
| AC-8 | Unit | `claude-auth.test.ts`, `ipc.test.ts` | each name is refused in subscription mode and allowed with the key; refused whether it's being added or already saved, and when switching to the subscription |
| AC-8 | Integration | `tests/integration/open-session.test.ts` | a subscription session with such a variable saved doesn't start, says the same, and creates nothing |
| AC-8 | End to end | `tests/e2e/settings.spec.ts` | the message names the variable |
| AC-9 | Integration | `tests/integration/stopped.test.ts`, `reattach.test.ts` | a key session and a subscription session; switch the setting; stop and resume both: each keeps its mode (key written or not, `apiKeyHelper` or not) |
| AC-9 | Live cloud | `tests/live/azure-session.test.ts` | the first session, opened with the key before the switch, still reports `authMethod` `"api_key_helper"` while the second is on the subscription |

Tests carry the tag `Spec 0002 AC-n`. AC-3 and AC-9 are proven on Azure by the live test. AC-4
and AC-5 need a person at a browser, so their real-cloud proof is the manual check (decision 2),
and their app side is proven by integration tests.

## Release

- Nothing to apply in Azure, and no role change.
- Migration 002 runs at startup and keeps every session.
- The README's "Running from source" says an API key is optional: a Claude plan that includes
  Claude Code works, signed in in each tab.
- Before the first release: the manual check (AC-4, AC-5) on a real subscription.

## Risks

- **Claude Code's signed-out screen:** what it shows with its first-run screens marked done isn't
  documented. Its error list includes "Not logged in · Please run /login". The live run records
  the screen, and the app's note says what to do whichever one shows. If that screen offers no way
  to sign in, the agent leaves `hasCompletedOnboarding` unset for subscription sessions, so Claude
  Code shows its own login screen. That would be recorded under Deviations.
- **Existing end-to-end tests:** a fresh profile now starts on the subscription, but
  `configureApp` (`tests/e2e/helpers.ts`) and `settings.spec.ts` type an API key. They pass
  `claudeAuth: "api-key"` or choose it first.
- **Claude Code's copy key:** its `c` key may not reach the computer's clipboard through the tab.
  Selecting the link and pressing Ctrl+Shift+C works. That key is out of scope.
- **Spec 0001's T46:** it adds a write of the secrets before a wip push. This plan makes that write
  use the session's mode (T4).
- **One spec at a time:** the build waits until spec 0001 is `done`.

## Decisions

Both decided by the Developer at gate 2 (2026-12-16), as recommended.

1. **Sign out when a session closes?**
   - **Recommended: no.** The docs don't say that signing out of a subscription revokes it at
     Anthropic, or that it leaves the Developer's other tabs signed in. A sign-out at close would
     add a step to the close flow that may do nothing.
   - **Otherwise:** a best-effort sign-out before the delete, with a short time limit, that never
     blocks the close.
2. **Proving a real sign-in:**
   - **Recommended:** the live test proves AC-3 and AC-9 on its second session. The Developer
     signs in by hand once (the manual check above) for AC-4 and AC-5, and `check.md` records it.
   - **Otherwise:** fakes only, with no real sign-in before release.

## Deviations

<!-- Filled in by /spec-build when the build has to depart from this plan. -->
- **2026-12-16, pre-flight: the branch starts from spec 0001's branch, not `origin/main`.** Spec
  0001 is `done` and committed locally (`f8873c9`), but not pushed or merged yet: its live Azure
  run is still owed. The Developer asked to finish spec 0001 and then move on to this spec while
  they were away, so `spec/0002-claude-subscription-sign-in` was made from
  `spec/0001-session-tabs-on-azure`. Once 0001's pull request merges, bring `main` into this branch
  (`gh pr update-branch`, or a merge) before its own pull request, so it shows only this spec's
  changes.

## Changes

<!-- Dated lines added after approval. -->
- 2026-12-16 (plan, gate 2): approved. No sign-out at close (decision 1). The live test proves
  AC-3 and AC-9, and a manual sign-in on Azure proves AC-4 and AC-5 (decision 2).
