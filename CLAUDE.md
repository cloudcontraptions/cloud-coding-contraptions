# CLAUDE.md

This file guides Claude Code when working in this repository.

## Project Overview

Cloud Coding Contraptions is an open-source desktop app (Apache-2.0) for Windows, macOS and Linux. Each tab is a Claude Code session running on its own new VM in the user's own Azure, AWS or Google Cloud account. Closing the tab saves the work and deletes the VM. There is no server: the app talks straight to the user's clouds with their own CLI sign-ins.

- **The user** in specs is the **Developer**: the person running the app on their computer.
- **Design:** `docs/design.md` holds the principles, stack, architecture, security model and roadmap. Read it before planning or building anything.
- **Stack:** Electron, TypeScript (strict), React, xterm.js, ssh2, the Azure, AWS and Google Cloud SDKs for JavaScript, the Anthropic TypeScript SDK, SQLite, electron-vite, pnpm, Vitest, Playwright for Electron, electron-builder.
- **Repository:** github.com/cloudcontraptions/cloud-coding-contraptions (public).

## Build Commands

pnpm comes through Corepack: run each command as `corepack pnpm <script>` (or `corepack enable pnpm` once, then `pnpm <script>`). Node 24 or later.

- `pnpm install`: dependencies. Its postinstall rebuilds `better-sqlite3` for Electron.
- `pnpm dev`: builds the VM agent, then runs the app with hot reload.
- `pnpm build`: the main, preload and renderer bundles in `out/`, and the agent in `out/agent/ccc-agent.mjs`.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check` (`pnpm format` to fix).
- `pnpm test`: unit and integration tests, under Electron's own Node so native modules load as in the app. One file: `pnpm vitest run <file> -t "<name>"`.
- `pnpm test:e2e`: builds, then drives the app with Playwright against the fake cloud. One test: `pnpm exec playwright test <file> -g "<name>"`. On Linux it needs a display (`xvfb-run`).
- `pnpm test:all`: everything above, in the order CI runs it (`specs/README.md`, "Tests").
- `pnpm test:live`: the live test on Azure (`tests/live`). It creates real VMs and costs money: run it only when the user asks. It needs `az login` and `CCC_LIVE_AZURE_SUBSCRIPTION`, `CCC_LIVE_ANTHROPIC_API_KEY`, `CCC_LIVE_GITHUB_TOKEN` and `CCC_LIVE_GITHUB_REPO` (a scratch repo), and skips without them.

Test-only environment variables, honoured only by an unpackaged build:
- `CCC_TEST_FAKES=1`: the fake cloud, GitHub and IP lookup instead of the real ones.
- `CCC_TEST_USER_DATA`: the profile folder, so each test gets a fresh one.
- `CCC_TEST_FAKE_CLOUD`: the URL of a fake cloud served by another process (`tests/e2e/fake-cloud.ts`), so sessions outlive the app. Without it, the fake cloud runs inside the app.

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

Spec 0001 (session tabs on Azure) is done: the app runs from source on Windows, macOS and Linux. A `pnpm test:live` run on Azure is still owed before its pull request (`specs/0001-session-tabs-on-azure/check.md`). Spec 0002 (sign in with a Claude subscription) is done, on a branch made from spec 0001's: its live run and a manual `/login` check are owed before its pull request (`specs/0002-claude-subscription-sign-in/check.md`). Installers, signing and updates follow (`docs/design.md`, "Roadmap").
