---
id: "0002"
title: Sign in with a Claude subscription
status: done
created: 2026-12-16
review: "https://claude.ai/artifact/4pgkYvbeetx8oEjxE72trd"
---

# 0002: Sign in with a Claude subscription

## Summary

A Developer who pays for a Claude plan (Pro, Max, Ultra, Team or Enterprise) can have Claude Code
in their sessions use it, instead of an Anthropic API key billed per token. They sign in to Claude
Code themselves, with `/login` in each new tab, through Anthropic's own flow. The app never asks
for, keeps or passes on their Claude sign-in. The API key stays available as the other choice.

## Problem

Today every session's Claude Code uses the Anthropic API key saved in Settings, and a session can't
open without one. Each token every tab uses is billed to that key, on top of any Claude plan the
Developer already pays for. Running several sessions at once makes that expensive.

The app can't fix this by taking a subscription token. Anthropic's terms
([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance.md), "Authentication
and credential use") don't let third-party developers offer claude.ai sign-in in their apps, and
say that "developers may not collect, store, or intermediate Claude.ai credentials or session
tokens — sign-in to a Claude account must complete through Anthropic's own flow." They do allow
"an end user signing in to the unmodified Claude Code binary with their own Claude subscription,
including where a platform hosts Claude Code."

Two things in the app today go against that or block it:
- A Developer could save a `claude setup-token` token as a session variable (`CLAUDE_CODE_OAUTH_TOKEN`).
  The app would then store it and pass it on, which the terms forbid. It wouldn't even work, since
  the API key takes precedence over it.
- The design's open question on claude.ai sign-in ("Credentials") is still open, and says the
  Developer "can still set any environment variable for their sessions themselves".

## Users and roles

- **Developer**: has a Claude plan that includes Claude Code, and wants their sessions to use it
  without paying for API tokens as well, within Anthropic's terms.

## User stories

- As the Developer, I want Claude Code in my sessions to use my Claude subscription, so that I
  don't pay per token on top of my plan.
- As the Developer, I want to sign in through Anthropic's own flow, so that my Claude sign-in never
  passes through or stays in a third-party app.
- As the Developer, I want the app to stop me from saving anything that would quietly bill an API
  key or a cloud instead, so that subscription mode really uses my subscription.

## Acceptance criteria

Each criterion is observable from outside the code and testable. No module, IPC channel, SDK or
file names.

- **AC-1** Choose how Claude Code signs in
  - **Given** Settings is open
  - **When** the Developer looks at Credentials
  - **Then** a "Claude Code" choice offers "My Claude subscription" and "An Anthropic API key". A
    new installation starts on "My Claude subscription"; a profile that already has an API key
    saved starts on "An Anthropic API key". The API key field shows only for the key choice. The
    subscription choice's hint reads: "Sign in with /login in each new session's tab. Your Claude
    sign-in stays between Claude Code and Anthropic: the app never asks for it or keeps it. Claude
    Code keeps it on the session's VM until the session ends."
- **AC-2** No Anthropic secret needed
  - **Given** "My Claude subscription" is chosen and no API key is saved
  - **When** the Developer chooses "New session"
  - **Then** the dialog doesn't ask for an Anthropic API key, and the session opens
- **AC-3** A subscription session opens ready to sign in
  - **Given** "My Claude subscription" is chosen
  - **When** a new session finishes starting
  - **Then** the tab shows Claude Code running in the repo, not signed in, with a note above the
    terminal: "Sign in to Claude Code with your Claude subscription: type /login and follow its
    steps." and "Dismiss". The VM was given no Anthropic API key, and Claude Code has no way to get
    one from the app.
- **AC-4** Signing in through Anthropic's own flow
  - **Given** the tab from AC-3
  - **When** the Developer types `/login`, copies its link from the terminal (Ctrl+Shift+C, or Copy
    on macOS), signs in in their browser, and pastes the code back (Ctrl+Shift+V, or Paste)
  - **Then** Claude Code says it's signed in with their Claude subscription and answers prompts.
    The app typed nothing into the sign-in, opened none of its links and read nothing from it.
- **AC-5** Staying signed in
  - **Given** a subscription session the Developer has signed in to
  - **When** the app quits and starts again, or the session's VM stops for being idle and the
    Developer resumes it
  - **Then** Claude Code is still signed in, with no new `/login`
- **AC-6** The app never holds a Claude sign-in
  - **Given** a subscription session the Developer has signed in to
  - **When** it closes, and the app's settings, stored data, logs and the saved transcript are
    searched for the Claude sign-in
  - **Then** it's in none of them. It existed only on the session's VM, and was deleted with it.
- **AC-7** No subscription tokens in Settings
  - **Given** Settings is open
  - **When** the Developer adds a session variable named `CLAUDE_CODE_OAUTH_TOKEN` and saves
  - **Then** Settings refuses, with: "The app can't store a Claude subscription token. Choose \"My
    Claude subscription\" and sign in with /login in the session's tab instead." A variable with
    that name saved by an earlier version of the app is deleted when the app starts, and no
    session gets it.
- **AC-8** Nothing bills around the subscription
  - **Given** "My Claude subscription" is chosen, or the Developer is switching to it
  - **When** they save Settings while the session variables include `ANTHROPIC_API_KEY`,
    `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or
    `CLAUDE_CODE_USE_FOUNDRY`, whether being added or already saved
  - **Then** Settings refuses, naming the variable: "Your session variables include
    ANTHROPIC_API_KEY, which would make Claude Code bill something other than your Claude
    subscription. Remove or clear it, or choose \"An Anthropic API key\"." A new session in
    subscription mode with such a variable saved doesn't start, and says the same.
- **AC-9** Running sessions keep how they signed in
  - **Given** sessions are running, some started with the API key and some with the subscription
  - **When** the Developer changes the choice in Settings
  - **Then** only new sessions use the new choice. Each running session, including after it's
    resumed, keeps signing in the way it started.

## Non-functional requirements

- **Security and abuse:**
  - **Anthropic's terms.** The app never asks for, stores, passes on, or reads a Claude
    subscription sign-in in any form, and never automates `/login`. The sign-in completes in the
    unmodified Claude Code and the Developer's own browser. The pasted code passes through the
    terminal like any keystroke, and like them it's never logged or stored.
  - **The sign-in on the VM.** Claude Code keeps its sign-in on the session VM's disk, not in the
    memory-only storage that holds the app's tokens. That's a deliberate exception: the app can't
    move it there without handling it. The disk keeps Azure's encryption at rest and is deleted
    with the session.
  - **Prompt injection.** Anything running in a session can read that sign-in, as it can read the
    session's other tokens. A prompt-injected repo could use the Developer's plan from that VM
    until the sign-in ends.
- **Privacy:** the only new thing stored on the computer is the choice itself. No telemetry.
- **Data:**
  - A profile with an API key saved and no choice yet is treated as "An Anthropic API key".
  - The saved API key is kept when the Developer switches to the subscription, so switching back
    needs no new key. It's never given to a subscription session.
  - A saved `CLAUDE_CODE_OAUTH_TOKEN` variable is deleted (AC-7).
- **Cost:** no new cloud resources. All of a Developer's subscription sessions draw on their plan's
  usage limits, so several busy tabs reach those limits sooner.
- **Accessibility:** the choice works by keyboard and is announced like the GitHub choice. The
  note's "Dismiss" works by keyboard, and the note is announced when it appears.
- **Performance:** no change to the time to a ready tab. Signing in adds the Developer's own time.

## Out of scope

- The app storing a `claude setup-token` token, or any other claude.ai sign-in, in any form, which
  Anthropic's terms forbid unless Anthropic approves it.
- Signing in once for all sessions.
- Clickable links in the terminal, and passing Claude Code's own "copy" key through to the
  computer's clipboard.
- Claude through Microsoft Foundry, Amazon Bedrock or Google Vertex AI (a later spec).
- Showing the plan's usage or limits in the app.

## Open questions

Both settled at planning (see "Changes").

- Does Claude Code's own sign-out end the sign-in at Anthropic, not only on the VM? If it does,
  closing a subscription session could sign out first, so a sign-in a session leaked stops working
  sooner. Planning checks this.
- A real sign-in needs a person at a browser, so the live test can't complete one by itself.
  Planning decides how a live run proves AC-4 and AC-5.

## Changes

<!-- Dated lines added after approval, e.g. "- 2026-12-16 (plan): AC-3 now covers a deleted VM." -->
- 2026-12-16 (spec, gate 1): approved. The tab only shows a note about `/login`; in subscription
  mode Settings refuses variables that would bill around the subscription; a new installation
  starts on "My Claude subscription". The two open questions are left for planning.
- 2026-12-16 (plan, gate 2): both open questions settled. Closing a subscription session doesn't
  sign Claude Code out: the docs don't say a sign-out is revoked at Anthropic, or that it leaves
  other sessions signed in, and the VM's disk is deleted either way. AC-3 and AC-9 are proven by
  the live test; AC-4 and AC-5 by a manual sign-in on Azure, recorded in `check.md`.
