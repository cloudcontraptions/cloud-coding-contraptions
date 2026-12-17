# Check: 0002 Sign in with a Claude subscription

Checked 2026-12-16 on branch `spec/0002-claude-subscription-sign-in` (made from spec 0001's
branch, `f8873c9`; see "Deviations").

**Verdict: done, with the live run and the manual sign-in still owed.** Every criterion is proven
by tests that ran against the fake cloud. The fresh review found one gap in AC-8, which was fixed
and tested (T14). The Azure checks for AC-3 and AC-9 are written but not run (`pnpm test:live`
costs money and needs the `CCC_LIVE_*` variables). The real `/login` for AC-4 and AC-5 needs a
person at a browser (decision 2). Both are owed before the pull request, as spec 0001's live run
is.

## Acceptance criteria

| AC | Criterion | Tests (tag `Spec 0002 AC-n`) or command checks | Result |
|---|---|---|---|
| AC-1 | Choose how Claude Code signs in | `claude-auth.test.ts` "defaults to the key when one is saved, else to the subscription"; `settings.test.ts` "keeps how Claude Code signs in, with no default"; `ipc.test.ts` "gives Settings how Claude Code signs in: the choice, else the key if one is saved", "keeps the stored choice when Settings are saved"; e2e `settings.spec.ts` "a new installation signs in with the Claude subscription, and asks for a key only for the key", "the Claude Code choice works by keyboard" | ✅ covered |
| AC-2 | No Anthropic secret needed | `open-session.test.ts` "opens with no API key saved, and records that it signs in with the subscription"; `stopped.test.ts` "pushes a stopped subscription session's work with no API key saved"; e2e `session.spec.ts` "on the Claude subscription, a session opens with no key and says to sign in with /login" | ✅ covered |
| AC-3 | A subscription session opens ready to sign in | `claude.test.ts` "writes no apiKeyHelper for a subscription session, and removes one already there"; `secrets.test.ts` "accepts secrets without an API key, and then has no key to print"; `tabs.test.ts` "marks a subscription session seen going from starting to running" (and the two tests after it); `fake-provider.test.ts` "starts signed out without a key or a sign-in, and asks for /login"; `open-session.test.ts` "gives the VM no API key, even with one saved", "starts Claude Code signed out, with no key on the VM and no apiKeyHelper"; e2e `session.spec.ts` the subscription test above, and "a session signing in with the API key shows no sign-in note"; live `azure-session.test.ts` "starts the subscription session signed out with no key, and leaves the key session on its key" (not run) | ✅ covered (the Azure check not run) |
| AC-4 | Signing in through Anthropic's own flow | `open-session.test.ts` "signs in with /login typed and pasted through the terminal, the app typing and reading nothing of it"; `fake-provider.test.ts` "signs in with /login and a pasted code, keeping a fake credential in ~/.claude"; manual check on Azure (decision 2): not done | ✅ covered against the fake; the real sign-in owed |
| AC-5 | Staying signed in | `reattach.test.ts` "is still signed in when the app starts again", "starts Claude Code again signed in when it stopped meanwhile"; `stopped.test.ts` "resumes a signed-in subscription session still signed in, with no new /login"; `fake-provider.test.ts` "starts signed in when it finds its credential"; manual check: not done | ✅ covered against the fake; the real check owed |
| AC-6 | The app never holds a Claude sign-in | `close-session.test.ts` "leaves the Claude sign-in in nothing the app keeps"; `ipc.test.ts` "never logs terminal input" | ✅ covered |
| AC-7 | No subscription tokens in Settings | `claude-auth.test.ts` "refuses CLAUDE_CODE_OAUTH_TOKEN in either mode, with the AC-7 message", "lists the variables Claude Code never gets in each mode", "deletes a saved CLAUDE_CODE_OAUTH_TOKEN, keeps the other variables, and logs only the name" (and the two after it); `ipc.test.ts` "refuses a CLAUDE_CODE_OAUTH_TOKEN variable in %s mode, saving nothing"; `open-session.test.ts` "never reaches a session that signs in with %s"; `claude.test.ts` "strips the refused variables from a subscription session's Claude Code", "strips only the subscription token from an API key session's Claude Code"; e2e `settings.spec.ts` "Settings refuses a CLAUDE_CODE_OAUTH_TOKEN variable, and saves nothing" | ✅ covered |
| AC-8 | Nothing bills around the subscription | `claude-auth.test.ts` "refuses the variables that bill around the subscription, naming each, only in subscription mode"; `ipc.test.ts` "refuses variables that bill around the subscription, added or already saved", "refuses to save Settings on the subscription with a billing variable already saved" (T14); `open-session.test.ts` "doesn't start with %s saved, says why, and creates nothing"; `claude.test.ts` "strips the refused variables from a subscription session's Claude Code"; e2e `settings.spec.ts` "Settings refuses variables that bill around the subscription, naming them" | ✅ covered (after T14) |
| AC-9 | Running sessions keep how they signed in | `store.test.ts` "adds how each session signs in, keeping the key for sessions made before"; `claude.test.ts` "treats a session with no claudeAuth as an API key session, and refuses an unknown one"; `stopped.test.ts` "resumes each session the way it opened, whatever Settings says now", "resumes a signed-in subscription session still signed in, with no new /login", "pushes a stopped subscription session's work with no API key saved"; live `azure-session.test.ts` (not run) | ✅ covered (the Azure check not run) |

No tag names a criterion that doesn't exist. The plan has no command checks.

## Test results

- `pnpm test:all`: exit 0, with the type check, ESLint and Prettier clean. 399 tests passed:
  unit 240, integration 121, end to end 38. One end-to-end test was skipped: the Linux-only
  keyring test.
- Before T14, the same run passed with 360 unit and integration tests.
- End to end ran on: Windows 11. CI runs all three operating systems.
- Live cloud: not run. `pnpm test:live` without the `CCC_LIVE_*` variables skips its Azure tests
  and creates nothing (4 screen tests passed, 12 skipped). The type check and ESLint cover the new
  live test.
- Manual check (AC-4, AC-5): not done.

## Review findings

From a fresh review that read only `spec.md`, `docs/design.md` and the change. Each was checked
against the code.

1. **Fixed (T14): a plain Settings save didn't check saved variables (AC-8).** A profile from
   spec 0001 with `ANTHROPIC_API_KEY` saved as a variable and no key starts on the subscription.
   Saving only, say, the idle limit went through, because only saving credentials checked the
   variables. A new session still refused to start, so nothing could bill. Now `settings:save`
   checks the saved variables against the mode too, and the refusal shows under the variables.
2. **Kept: a profile with no stored choice follows whether a key is saved.** That's AC-1's rule.
   Removing the key (the keychain store reset, say) moves new sessions to the subscription. A key
   session without its key couldn't start anyway. Listed under Follow-ups.
3. **Kept: the sign-in note is in memory, and shows only for a session this window saw finish
   starting.** A reload or a restart in the middle of an open loses it. The spec asks for the note
   "when a new session finishes starting", and that's met. Listed under Follow-ups.
4. **Didn't hold: untested failure paths.**
   - The agent's handling of a missing or unknown mode is tested (`claude.test.ts` "treats a
     session with no claudeAuth as an API key session, and refuses an unknown one").
   - A bad `claudeAuth` sent to `secrets:save` is in the refused inputs of `ipc.test.ts`.
   - Orphan summaries, which have no mode, go through the IPC schema and the tabs in the end-to-end
     test "quitting with only an orphan tab asks, and names it".
   - What's left: a `claude_auth` value outside the list in SQLite isn't checked when read. Only
     the app writes it. Listed under Follow-ups.
5. **By design: the agent accepts a secrets file with no API key for any session.** An API key
   session without one fails when Claude Code asks for the key, saying why. The secrets file
   alone can't tell the two modes apart.

Checked, with nothing found:
- No app code collects, stores, logs, types into or reads a Claude sign-in.
- No path gives a subscription session an Anthropic key or a billing variable: not open, resume,
  the wip push before a close, nor a session opened before the switch.
- No new IPC channel, and the preload allowlist is unchanged.
- The renderer reaches no Node code.
- Nothing in `src/core` is specific to one OS.
- Migration 002 keeps every session, recording it as an API key session.

## Deviations from the plan

- **2026-12-16, pre-flight: the branch starts from spec 0001's branch, not `origin/main`.** Spec
  0001 is `done` and committed locally (`f8873c9`), but not pushed or merged yet: its live Azure
  run is still owed. The Developer asked to finish spec 0001 and then move on to this spec while
  they were away, so `spec/0002-claude-subscription-sign-in` was made from
  `spec/0001-session-tabs-on-azure`. Once 0001's pull request merges, bring `main` into this branch
  (`gh pr update-branch`, or a merge) before its own pull request, so it shows only this spec's
  changes.

Smaller differences, recorded in `tasks.md`:
- The startup clean-up is tested as a unit (`claude-auth.test.ts`), not in
  `open-session.test.ts`, because it runs in the main process.
- T14 was added after the review.
- `tests/live/helpers.ts` didn't need to change.

## Release steps

- Nothing to apply in Azure, and no role change.
- Migration 002 runs at startup and keeps every session.
- The README's "Running from source" says an API key is optional: a Claude plan that includes
  Claude Code works, signed in in each tab.
- Before the first release: the manual check (AC-4, AC-5) on a real subscription.

## Follow-ups

- **Owed before the pull request:**
  - `pnpm test:live` on Azure. It checks AC-3 and AC-9 on real VMs, and prints session B's
    signed-out screen for the risk in `plan.md`.
  - The manual sign-in for AC-4 and AC-5: `pnpm dev` on Azure in subscription mode, `/login`
    with the link copied by Ctrl+Shift+C, then quit and restart, and stop the VM and Resume.
- Merge `main` into this branch once spec 0001's pull request merges (see "Deviations").
- The sign-in note doesn't come back after a reload or a restart in the middle of an open.
- A profile with no stored choice moves to the subscription if its key disappears.
- `claude_auth` values read from SQLite aren't checked against the list.
- The startup clean-up's call in `src/main/index.ts` has no test of its own; the function it calls
  does.
- Claude Code's own `c` key for copying the link may not reach the clipboard through the tab
  (`plan.md`, "Risks"). Selecting the link and pressing Ctrl+Shift+C works.
