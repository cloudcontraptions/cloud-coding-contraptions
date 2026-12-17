---
id: "0001"
title: Session tabs on Azure
status: done
created: 2026-12-12
review: "https://claude.ai/artifact/HpcfUzLw2qii5Z3yYS1e56"
---

# 0001: Session tabs on Azure

## Summary

A Developer opens a tab, picks a GitHub repo, and gets Claude Code running in that repo on a new
Azure VM, with no sign-in prompts. Closing the tab saves or discards the work, keeps the
transcript, and deletes the VM. Sessions keep running when the app quits or crashes, and reopen
when it starts again.

## Problem

Running several Claude Code sessions on one computer puts every build, test suite and container
on the same memory. When it runs out, the computer can freeze and every session is lost. This
happened on 2026-12-12. A single shared cloud VM moves the problem without solving it, and still
needs signing in to Claude Code, GitHub and the cloud by hand. Sessions also can't be kept apart:
one session's work, or a prompt injection in its repo, can reach every other session.

The app doesn't exist yet. This first spec covers the whole session lifecycle on one cloud, so
later specs can add clouds, images and automatic choice on top of it.

## Users and roles

- **Developer**: the person running the app on their own Windows, macOS or Linux computer, with
  their own Azure subscription and GitHub account. They need sessions that are isolated, survive
  crashes, cost nothing once closed, and never lose work silently.

## User stories

- As a Developer, I want each new tab to be Claude Code on its own new VM, so that one session
  can't slow down, crash or reach another one or my computer.
- As a Developer, I want sessions to start without any sign-in prompts, so that opening one is as
  quick as opening a terminal tab.
- As a Developer, I want closing a tab to save my work or ask me first, then delete the VM, so
  that I never pay for a forgotten VM or lose changes.
- As a Developer, I want my sessions to keep running when the app or my computer crashes, so that
  I can pick them up where they were.

## Acceptance criteria

Each criterion is observable from outside the code and testable. No module, file or resource
names.

- **AC-1** Connect Azure
  - **Given** the Developer is signed in with the Azure CLI on their computer
  - **When** they open Settings, choose an Azure subscription, a region and a default VM size (8 vCPUs
    and 32 GB is suggested), and save
  - **Then** Settings shows "Connected" with the subscription's name, and the app never asked for an
    Azure password, key or secret
- **AC-2** Not signed in to Azure
  - **Given** the Azure CLI isn't installed or isn't signed in
  - **When** the Developer opens Settings or chooses "New session"
  - **Then** the app says how to sign in (`az login`), and creates nothing in Azure
- **AC-3** Credentials kept safe on the computer
  - **Given** the Developer enters an Anthropic API key, and a GitHub token or "Use my GitHub CLI
    sign-in"
  - **When** the app saves them
  - **Then** they're encrypted with the operating system's keychain and appear in plain text in none of
    the app's files. On Linux with no keyring available, the app refuses to save them and says why.
- **AC-4** Open a session
  - **Given** Azure is connected and the credentials are set
  - **When** the Developer chooses "New session", picks a GitHub repo they can push to, and confirms
  - **Then** a new tab, titled with the session's name (the repo's name and a short random suffix),
    shows each step: creating the VM, installing tools, cloning the repo, starting Claude Code. It
    ends with Claude Code running in that repo on a new VM.
- **AC-5** No sign-in prompts
  - **Given** a session tab running Claude Code
  - **When** Claude Code answers a prompt, runs `gh` and pushes a commit to a new branch
  - **Then** none of them asks to sign in
- **AC-6** Only the app can reach a session
  - **Given** a running session
  - **When** anyone tries to connect to its VM
  - **Then** the VM accepts SSH only from the Developer's current public IP, only with that session's
    key, and never with a password. The app refuses to connect if the VM's host key isn't the one it
    made for that session.
- **AC-7** Tokens stay out of the VM's records
  - **Given** a running session
  - **When** its VM's creation data in Azure, its disk and the app's logs are searched for the API
    key and the GitHub token
  - **Then** neither is found; they exist only in the VM's memory-only storage
- **AC-8** Sessions are kept apart
  - **Given** one session is running
  - **When** the Developer opens a second session
  - **Then** it gets its own new VM, and neither VM can open a network connection to the other
- **AC-9** Closing with unsaved work
  - **Given** a session whose repo has uncommitted changes or unpushed commits
  - **When** the Developer closes its tab, or Claude Code exits
  - **Then** the app lists the changed files and unpushed commits, and offers "Push to a wip branch",
    "Discard changes" and "Keep running"
- **AC-10** Push to a wip branch
  - **Given** the dialog from AC-9
  - **When** the Developer chooses "Push to a wip branch"
  - **Then** the changes are committed and pushed to `wip/<session name>` on GitHub before the VM is
    deleted. If the push fails, the VM is kept, the tab stays open, and the error is shown.
- **AC-11** Ending a session deletes everything it created
  - **Given** a session with no unsaved work, or whose work was pushed or discarded
  - **When** it closes
  - **Then** the Claude Code transcript is saved on the Developer's computer, and the VM and every
    Azure resource created for that session are deleted, and the tab closes
- **AC-12** Sessions outlive the app
  - **Given** sessions are running
  - **When** the app quits or crashes and is started again
  - **Then** it reopens a tab for each running session started from this computer, attached to the
    same Claude Code, which kept working meanwhile, and showing its current screen
- **AC-13** Only the Developer's own sessions
  - **Given** another person's sessions in the same Azure subscription
  - **When** the app starts, lists sessions or cleans up
  - **Then** it doesn't show, reattach, stop or delete them
- **AC-14** Idle sessions stop
  - **Given** no app is connected to a session, and Claude Code has been waiting for input with
    nothing running for the idle limit (2 hours unless changed in Settings)
  - **When** the limit passes
  - **Then** the VM stops, its compute is no longer billed, its disk and work are kept, and the app
    shows the session as "Stopped", with "Resume" and "Close session"
- **AC-15** A failed start leaves nothing behind
  - **Given** a session fails to start at any step (no quota, a network error, a setup error)
  - **When** the failure happens
  - **Then** the tab shows which step failed and why, and every Azure resource created for that
    session is deleted
- **AC-16** The Developer's IP changed
  - **Given** a running session, and the Developer's public IP has changed
  - **When** the app next connects to it
  - **Then** it lets the new IP reach SSH in place of the old one and reconnects, without the
    Developer doing anything
- **AC-17** Quitting with sessions running
  - **Given** sessions are running
  - **When** the Developer quits the app
  - **Then** the app says how many sessions will keep running, and costing money, until they're closed
    or go idle, and that they'll reopen next time, with "Quit" and "Cancel"
- **AC-18** Extra environment variables for sessions
  - **Given** the Developer adds environment variables for sessions in Settings
  - **When** a new session starts
  - **Then** Claude Code in that session sees them. They're stored and handled like the other
    credentials: encrypted on the computer, and only in memory-only storage on the VM.

## Non-functional requirements

- **Security and abuse:**
  - SSH is the only way in, from one IP, with per-session keys and pinned host keys.
  - The app's window can't run Node code or load remote content.
  - The app never runs with more Azure rights than the minimal role the repo publishes for it.
  - Anything inside a session can read that session's tokens, so Settings recommends a GitHub token
    limited to chosen repos and an API key with a spend limit.
- **Privacy:**
  - The app has no server and no telemetry.
  - Code, tokens and transcripts go only to the Developer's own computer, their Azure subscription,
    GitHub and Anthropic (from the VM).
  - Transcripts stay on the computer.
- **Data:**
  - **On the computer:** settings, the list of sessions, transcripts, and credentials (encrypted).
  - **In Azure:** for each region, a resource group with the network and firewall, which cost
    nothing; for each session, its VM and the resources attached to it, deleted when the session ends.
- **Platforms:** the same behavior on Windows, macOS and Linux. CI runs the end-to-end tests on all
  three.
- **Accessibility:**
  - Keyboard shortcuts for new session, next and previous tab, and close tab: Ctrl or Cmd.
  - Every dialog works from the keyboard and has labels a screen reader announces.
- **Performance:**
  - A new session is ready within 8 minutes, while tools are installed at first boot.
  - A typed key appears in the terminal within one network round trip to the VM, plus 50 ms.

## Out of scope

- AWS and Google Cloud.
- Prebuilt VM images (sessions install their tools at first boot).
- Installers, code signing and automatic updates. The app runs from source in this spec.
- Choosing the cloud automatically, and showing what a session costs.
- Resuming a closed session on a new VM. The transcript is saved for that later spec.
- Claude through Microsoft Foundry, Amazon Bedrock or Google Vertex AI, and claude.ai sign-in.
- Repos outside GitHub, and more than one repo per session.
- Previewing a web app running on the VM, and copying files between the computer and the VM.

## Changes

<!-- Dated lines added after approval, e.g. "- 2026-12-14 (plan): AC-3 now covers deleted files." -->
- 2026-12-12 (spec, gate 1): approved with the open questions settled. Claude Code signs in with an
  Anthropic API key plus environment variables the Developer sets (AC-18 added). The idle limit is
  2 hours. Settings suggests 8 vCPUs and 32 GB.
- 2026-12-12 (plan, gate 2): AC-12 now says "each running session started from this computer", because
  each computer keeps its own session keys.
- 2026-12-12 (check): when closing can't reach a session's VM to check for unsaved work, the app
  offers "Delete without saving". It says the work can't be checked or saved, then deletes the VM
  and everything created for the session, without a transcript (task T31).
- 2026-12-14 (check): "Delete without saving" is also offered after a close fails to save the
  transcript (a full disk, say), so a session never has no way to close. It says the transcript
  can't be saved, and why (task T40).
- 2026-12-14 (fifth check): "Delete without saving" is also offered when the check for unsaved work
  keeps failing on a VM the app can reach (its repo broken, say). It says the work couldn't be
  checked, and why, and still saves the transcript (task T44).
