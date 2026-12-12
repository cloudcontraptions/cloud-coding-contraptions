# CLAUDE.md

This file guides Claude Code when working in this repository.

## Project Overview

Cloud Coding Contraptions is an open-source desktop app (Apache-2.0) for Windows, macOS and Linux. Each tab is a Claude Code session running on its own new VM in the user's own Azure, AWS or Google Cloud account. Closing the tab saves the work and deletes the VM. There is no server: the app talks straight to the user's clouds with their own CLI sign-ins.

- **The user** in specs is the **Developer**: the person running the app on their computer.
- **Design:** `docs/design.md` holds the principles, stack, architecture, security model and roadmap. Read it before planning or building anything.
- **Stack:** Electron, TypeScript (strict), React, xterm.js, ssh2, the Azure, AWS and Google Cloud SDKs for JavaScript, the Anthropic TypeScript SDK, SQLite, electron-vite, pnpm, Vitest, Playwright for Electron, electron-builder.
- **Repository:** github.com/cloudcontraptions/cloud-coding-contraptions (public).

## Build Commands

None yet. Spec 0001 sets up the project. Its plan defines `pnpm dev`, `pnpm build`, `pnpm test:all` (the full suite, `specs/README.md`, "Tests"), `pnpm test:e2e` and `pnpm test:live`, and this section lists them once they exist.

## Specs

Features go through the spec workflow in `specs/README.md`: `/spec-new`, `/spec-plan`, `/spec-build` and `/spec-check`, with a review page at each gate (the `review-page` skill). Bug fixes, upgrades, refactors and docs don't need a spec.

## Git Workflow

- **Every change reaches `main` through a pull request,** merged with a squash (linear history). Once the repository is on GitHub, a "Protect main" ruleset enforces that: no direct pushes, no force pushes, no deleting `main`.
- Commit, push and open a pull request only when the user asks. Open it with `gh pr create`, then turn on auto-merge with `gh pr merge --auto --squash`, from the user's own `gh` login. It merges once the required checks pass and every review conversation is resolved.
  - Required checks: none yet. Spec 0001 adds the CI workflow (type check, lint, the tests on Windows, macOS and Linux), and its check names become required in the ruleset.
  - Handle each review comment: fix it and push, or reply with the reason it doesn't apply, then resolve the conversation. Never resolve one without a fix or a reply.
- **Every commit comes from the user.** Commits use the local git identity and pull requests the user's `gh` login.
- Tag `v*` releases only when the user asks. A tag builds the installers and publishes the GitHub Release.
- On a pull request branch, bring in `main` with a merge (`gh pr update-branch`), not a rebase, so no force push is needed. After the merge: `git switch main && git pull --ff-only origin main` and delete the local branch.

## Working on the app

- **Never weaken the security model** in `docs/design.md` ("Security") without a spec. Context isolation, the IPC allowlist, pinned host keys, SSH open only to the user's IP, and no tokens in user-data, logs or SQLite are all requirements.
- **Real clouds cost money.** Never create cloud resources while building or testing, except through `pnpm test:live` when the user asks for it. Everyday tests use the fake provider and the local SSH server.
- **Same on every OS.** No shell-outs to OS-specific tools; paths through `node:path`; anything platform-specific goes behind a small interface with a test on each OS.

## Current Status

Design phase. `docs/design.md` is written. Spec 0001 (session tabs on Azure) is approved; its plan (`/spec-plan 0001`) comes next. There is no code yet.
