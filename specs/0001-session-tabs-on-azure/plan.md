# Plan: 0001 Session tabs on Azure

Spec: [spec.md](spec.md)

## Approach

There is no code yet: this spec creates the project and builds the whole session lifecycle on
Azure, against the design in `docs/design.md`.

The app has three parts, and every test level reaches them the same way:

- **The core** (`src/core`, no Electron imports): settings, stored data, secrets, SSH, the Azure
  provider and a fake provider, and the session manager, which runs each session through the
  lifecycle in the design.
- **The Electron shell:**
  - `src/main` wires the core to Electron;
  - `src/preload` exposes a typed IPC allowlist;
  - `src/renderer` is the React UI: tabs, xterm.js and the dialogs.
- **A small agent on each VM** (`src/agent`, built into one Node script). The app runs its
  commands over SSH and gets JSON back: setup progress, writing the session's secrets, starting
  Claude Code, listing unsaved work, pushing a wip branch, and the idle check. That keeps the
  VM-side logic in TypeScript, unit-tested like the rest. It also lets the fake VM in the tests
  run the same code.

## Fit with the design

This plan follows the principles, architecture, session lifecycle, credentials and security model
in `docs/design.md`. It settles details the design left open, and these changes go into
`docs/design.md` in the same pull request (T26):

1. **One resource group per installation of the app per region**, named `ccc-<install>-<region>`,
   not one per region. Each computer's firewall then has exactly one SSH rule, for that computer's
   IP (AC-6). Each computer only ever touches its own resource group (AC-13). Every resource is
   also tagged `ccc-session`, `ccc-owner` (the signed-in Azure identity's object ID) and
   `ccc-install`.
2. **The VM agent** (`ccc-agent`) joins the architecture. It's built with the app and delivered in
   the VM's custom data, and the app talks to it only over SSH.
3. **The memory-only storage is `/run/ccc`** (tmpfs, mode 700, owned by `dev`). Session VMs have
   **no swap**, so memory pages holding tokens never reach the disk (AC-7).
   - Claude Code gets its API key through its `apiKeyHelper` setting, which runs the agent to read
     it from `/run/ccc`. So there's no key prompt and no key in Claude Code's config files (AC-5,
     AC-7).
   - A stopped VM loses `/run/ccc`, so the app writes the secrets again on Resume.
4. **Custom data, not IMDS user data.** Only root can read Azure custom data on the VM. IMDS user
   data is readable by every process. The custom data carries the session's public key, its host
   key, the setup script and the agent, and never a token.
5. **The `CloudProvider` interface changes:**
   - `checkSignIn()` also returns the signed-in identity;
   - it gains `listSubscriptions()` and `startSessionVm(id)` (Resume);
   - `prepareAccount()` also creates the VM's self-stop role.
6. **No encryption at host.** It needs a feature registered on each subscription, which most
   Developers won't have. Disks keep Azure's default encryption at rest.

## Reuse

Nothing in this repository yet. The session VM's setup script is adapted from the Cloud
Contraptions dev VM's `setup.sh`, as the design says:
- It keeps the step-by-step status file, earlyoom and capped build jobs.
- It drops swap, Java, .NET, PowerShell and the PostgreSQL client.

## Modules

| Where | New or changed | Responsibility |
|---|---|---|
| `package.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `electron.vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `eslint.config.js`, `.prettierrc.json` | new | Project and tooling. Exact versions pinned; pnpm's `minimumReleaseAge` set to 7 days; four build targets (main, preload, renderer, agent) |
| `.github/workflows/ci.yml` | new | Type check, lint, Prettier, unit and integration tests, build, and end-to-end tests on Windows, macOS and Linux |
| `src/shared/ipc.ts` | new | Every IPC channel's name, zod request and response schemas, and types |
| `src/core/settings/` | new | Settings types, defaults (idle limit 120 minutes, suggested size 8 vCPUs and 32 GB) and validation |
| `src/core/store/` | new | SQLite through better-sqlite3: open, migrations at startup, the sessions and settings tables |
| `src/core/secrets/` | new | `SecretStore` over an `Encryptor` interface: encrypted files in `<userData>/secrets/`, an availability check, an in-memory store for tests |
| `src/core/log.ts` | new | The app's log file, with every known secret value redacted before writing |
| `src/core/ssh/` | new | ed25519 key pairs (session key and host key), connections with the pinned host key, exec with JSON results, SFTP directory download, pty terminals |
| `src/core/vm/` | new | The cloud-init custom data: the setup script, the sshd settings, the host key, `/run/ccc`, the agent and its idle timer |
| `src/core/vm/setup.sh` | new | First-boot setup: base packages, Node 24 (for the agent), git, GitHub CLI, tmux, Docker, Python with uv, Rust, Claude Code and earlyoom, writing each step's status |
| `src/agent/` | new | `ccc-agent`: `status`, `write-secrets`, `clone`, `configure-claude`, `start-claude [--continue]`, `run-claude`, `api-key`, `work`, `push-wip`, `hook`, `idle-check`. It runs commands through a `System` interface, so the fake VM runs the same code |
| `src/core/providers/provider.ts` | new | The `CloudProvider` interface (changes in "Fit with the design") |
| `src/core/providers/azure/` | new | The Azure provider: sign-in and identity, subscriptions, regions and sizes, `prepareAccount`, `allowSshFrom`, create, list, get, start, delete and cleanup by tag. The ARM clients sit behind small interfaces, so unit tests record requests |
| `src/core/providers/fake/` | new | The fake provider and fake VM: an ssh2 server on localhost per VM, built from the custom data it's given. It runs the agent's code with git in a temp folder, and a fake Claude Code |
| `src/core/github/` | new | Repos the token can push to, the user's name and no-reply email for git, and the token from `gh auth token` |
| `src/core/net/public-ip.ts` | new | The computer's public IP, from ipify with Amazon's checkip as a fallback, cached for 60 seconds |
| `src/core/sessions/` | new | Session IDs and names, the state machine, and the session manager: open, progress, attach, close, wip push, transcript, delete, reattach, IP change, stopped and resume, and cleanup of failed starts |
| `src/main/` | new | Window and security settings, IPC handlers that validate every request, the `safeStorage` encryptor, quit handling, the single-instance lock, and the test-only fakes switch |
| `src/preload/index.ts` | new | `contextBridge` API generated from `src/shared/ipc.ts`; nothing else is exposed |
| `src/renderer/` | new | `App`, tab strip, terminal (xterm.js, fit and WebGL add-ons), Settings, New session, close, quit and failure dialogs, the Stopped view, and keyboard shortcuts |
| `roles/azure/ccc-app.json`, `roles/azure/ccc-session-stop.json` | new | The app's minimal custom role, and the VM's self-stop role |
| `tests/integration/`, `tests/e2e/`, `tests/live/` | new | See "Test strategy" |

- `src/core` has no Electron imports; `src/agent` imports nothing from `src/core` except shared
  pure helpers.
- **Keyboard shortcuts:**
  - macOS: Cmd+T (new session) and Cmd+W (close tab);
  - Windows and Linux: Ctrl+Shift+T and Ctrl+Shift+W, because Ctrl+W deletes a word in the
    terminal;
  - Ctrl+Tab and Ctrl+Shift+Tab move between tabs everywhere.

## IPC channels

Every channel is typed in `src/shared/ipc.ts` and on the preload allowlist, and every request is
validated by its zod schema in the main process. The renderer never gets Node access, and no
channel ever returns a secret's value.

| Channel | Direction | Request | Response | Validation | Notes |
|---|---|---|---|---|---|
| `settings:get` | renderer → main | none | `Settings` | none | Non-secret settings: subscription, region, VM size, idle limit, GitHub sign-in choice |
| `settings:save` | renderer → main | `Settings` | `{ ok }` or field errors | schema; subscription, region and size must come from the lists; idle limit 10 to 1440 minutes | AC-1, AC-14 |
| `secrets:status` | renderer → main | none | `{ available, reason?, set: { anthropicApiKey, githubToken, sessionEnv } }` | none | Booleans only. `available` is false on Linux without a keyring (AC-3) |
| `secrets:save` | renderer → main | `{ anthropicApiKey?, githubAuth: "token" \| "gh-cli", githubToken?, sessionEnv? }` | `{ ok }` or `{ error: "no-keyring" }` | schema; env names match `^[A-Za-z_][A-Za-z0-9_]*$`; values at most 32 KB | AC-3, AC-18 |
| `azure:status` | renderer → main | none | `{ signedIn: true, account, subscriptions }` or `{ signedIn: false, reason }` | none | AC-1, AC-2 |
| `azure:regions` | renderer → main | `{ subscriptionId }` | `Region[]` | ID from the list | |
| `azure:sizes` | renderer → main | `{ subscriptionId, region }` | `VmSize[]`, one marked suggested | IDs from the lists | Only sizes available to the subscription in that region |
| `github:repos` | renderer → main | `{ query? }` | `{ fullName }[]` the token can push to | query at most 100 characters | AC-4 |
| `sessions:list` | renderer → main | none | `SessionSummary[]` | none | |
| `sessions:open` | renderer → main | `{ repo: "owner/name" }` | `{ sessionId }` | GitHub owner and name rules | Progress arrives as `sessions:changed` (AC-4) |
| `sessions:close` | renderer → main | `{ sessionId }` | `{ work }` if unsaved, otherwise `{ closing: true }` | a known session ID | AC-9, AC-11 |
| `sessions:closeChoice` | renderer → main | `{ sessionId, choice: "push" \| "discard" \| "keep" }` | `{ ok }` or `{ error }` | schema | AC-10 |
| `sessions:resume` | renderer → main | `{ sessionId }` | `{ ok }` | a stopped session | AC-14 |
| `sessions:changed` | main → renderer | none | `SessionSummary`: state, step, error, work | none | One event per change |
| `terminal:attach` | renderer → main | `{ sessionId, cols, rows }` | `{ ok }` | integers from 2 to 1000 | AC-4, AC-12 |
| `terminal:input` | renderer → main | `{ sessionId, data }` | none | at most 64 KB | |
| `terminal:resize` | renderer → main | `{ sessionId, cols, rows }` | none | integers from 2 to 1000 | |
| `terminal:data` | main → renderer | none | `{ sessionId, data }` | none | Batched per animation frame |
| `app:quitRequested` | main → renderer | none | `{ running }` | none | AC-17 |
| `app:quitAnswer` | renderer → main | `{ quit }` | none | boolean | AC-17 |

## Data on the computer

- **SQLite** at `<userData>/ccc.sqlite`. Migration `001` creates:
  - `schema_migrations (version)`;
  - `settings (key, value)` with JSON values, including the installation ID, made once at the
    first start;
  - `sessions (id, name, repo, subscription_id, region, resource_group, vm_name, public_ip,
    host_key_public, state, step, error, created_at, updated_at)`.

  There's no existing data. Later migrations keep data, because installed apps update in place.
- **Secrets:** each in its own file in `<userData>/secrets/`, encrypted with `safeStorage`:
  - the Anthropic API key;
  - the GitHub token, unless "Use my GitHub CLI sign-in" is chosen: then nothing is stored, and
    the app reads `gh auth token` when a session starts or resumes;
  - the session environment variables (AC-18);
  - each session's SSH private key.

  On Linux, `safeStorage.getSelectedStorageBackend()` returning `basic_text` means there's no
  keyring. The app then refuses to save secrets and says why (AC-3). Nothing secret goes in
  SQLite or the log.
- **Settings and files:**
  - transcripts in `<userData>/transcripts/<session name>/`, copied from the VM's
    `~/.claude/projects/<key>/` (AC-11);
  - the log at `<userData>/logs/main.log`, redacted.

## Cloud resources

What the app creates in the Developer's own Azure subscription. The project deploys no
infrastructure.

| Cloud | Resource | Created when | Tagged with | Deleted when |
|---|---|---|---|---|
| Azure | Role definition "Cloud Coding Contraptions session self-stop (`<sub>`)": read and deallocate a VM | Settings is saved, if missing (once per subscription) | none (role definitions take no tags) | Never by the app; README says how to remove it |
| Azure | Resource group `ccc-<install>-<region>` | Settings is saved, or the first session in a region | owner, install | Never by the app (it costs nothing) |
| Azure | Virtual network `ccc-vnet` (10.80.0.0/16) with subnet `sessions` (10.80.0.0/20), no default outbound access | Same | owner, install | With the resource group |
| Azure | Network security group `ccc-nsg`, on the subnet. Rules: `ssh-from-developer` (priority 100, TCP 22 from the computer's IP/32); `deny-from-sessions` (200, inbound, from the subnet); `deny-to-sessions` (200, outbound, to the subnet). They name the subnet's range, not the `VirtualNetwork` tag, which also covers Azure's own platform address | Same; `ssh-from-developer` is updated when the IP changes | owner, install | With the resource group |
| Azure | Public IP `ccc-<id>-ip` (Standard, static) | Creating | session, owner, install | Closing, or a failed start |
| Azure | NIC `ccc-<id>-nic` | Creating | session, owner, install | Same |
| Azure | VM `ccc-<id>`: Ubuntu 24.04, Trusted Launch, a system-assigned identity, admin `dev`, key-only SSH; default Standard_D8as_v5 (8 vCPUs, 32 GB) | Creating | session, owner, install | Same |
| Azure | OS disk `ccc-<id>-osdisk` (128 GB Premium SSD, delete option Delete) | With the VM | via the VM | With the VM; deleted by name if it's left over |
| Azure | Role assignment: self-stop role, scoped to the VM, for its identity. Its name is a GUID derived from the session ID | Creating, after the VM | none (found by its derived name) | Closing, or a failed start, before the VM |

- **Cleanup:**
  - Every delete goes through one routine. It removes the role assignment, the VM, the NIC, the
    public IP and any leftover disk, ignoring "not found", then lists the resource group for
    anything still tagged with the session ID.
  - A session's row is marked `deleting` before the deletes start. At startup, the app finishes
    any `creating`, `failed` or `deleting` session it finds.
  - A VM tagged with this installation but missing from SQLite gets a tab saying "This computer
    has no record of this session", with "Delete" behind a confirmation. Its work can't be checked
    without its key.
- **Cost** (East US, Linux, pay-as-you-go, about):
  - a running session on the default size: $0.344/hour for the VM, $0.027/hour for the disk and
    $0.005/hour for the IP;
  - a stopped session: the disk and IP only, about $0.03/hour;
  - a failed start: nothing once cleaned up;
  - the per-region network: free.
- **Roles:**
  - **The app's role** is `roles/azure/ccc-app.json`. It allows reading and writing resource
    groups, virtual networks, subnets, security groups and rules, public IPs, NICs and VMs (start,
    deallocate, delete), and reading disks (delete too) and VM SKUs. It can read role definitions,
    and read, write and delete role assignments. The README gives the assignment with a condition
    that lets it assign only the self-stop role.
  - **The VM's identity** gets `roles/azure/ccc-session-stop.json`: `virtualMachines/read` and
    `virtualMachines/deallocate/action`, on its own VM only.
  - **Creating the self-stop role** needs `roleDefinitions/write`, which an Owner has. Without it,
    Settings shows the one `az role definition create` command an admin runs once.

## Security

Checked against "Security" in `docs/design.md`.

- **Secrets:**
  - **On the computer:** `safeStorage` files only.
  - **On the VM:** `/run/ccc/secrets.json` (mode 600). The app writes it through `ccc-agent
    write-secrets` on stdin over SSH, never in command arguments.
  - **Claude Code:**
    - its key comes from `apiKeyHelper` (`ccc-agent api-key`);
    - `ccc-agent run-claude` reads the file and starts `claude` with `GH_TOKEN` and the
      Developer's variables in its environment, so they're never in `argv` or tmux's options.
  - **git:** it uses `gh auth git-credential`, set in `~/.gitconfig` with no token in it.
  - **Not on disk:** there's no swap, and the agent writes no logs containing values. A unit test
    checks the custom data contains none of the secrets.
- **Host keys:**
  - The app generates the ed25519 host key and puts it in the custom data.
  - cloud-init deletes the image's host keys and generates no others. sshd then uses only that
    key.
  - The app's `hostVerifier` accepts only that key, even the first time, and refuses with a clear
    error otherwise.
- **Firewall:**
  - SSH is the only inbound rule, from the computer's current IP/32.
  - sshd allows only `dev`, by public key: no password, no keyboard-interactive, no root.
  - Before connecting, the app compares its current public IP with the rule. When they differ, it
    replaces the rule's source and retries for up to 60 seconds (AC-16).
  - Session VMs can't reach each other's private addresses (AC-8). They can't reach each other's
    public SSH either, because only the computer's IP is allowed.
- **Renderer isolation:**
  - `contextIsolation`, `sandbox`, no `nodeIntegration`, `webSecurity` on;
  - a CSP of `default-src 'self'`, with `style-src 'self' 'unsafe-inline'` for xterm.js's inline
    styles and no inline scripts;
  - navigation and new windows denied, and every permission request denied.
  - The preload exposes only the channels above.
- **Untrusted input:** the VM and the repo are untrusted. A prompt-injected repo can:
  - read that session's tokens (narrow tokens are recommended in Settings);
  - use `sudo` on its own VM;
  - read or deallocate its own VM through its identity;
  - reach nothing else in the subscription, no other session, and not the computer, because no
    connection is ever opened from the VM to the computer.

  The app treats everything from the VM as data:
  - agent output is parsed with zod;
  - transcript file names from SFTP are checked, so `..`, absolute paths and links are refused;
  - terminal output goes only to xterm.js, with no link or clipboard add-ons in this spec.
- **Test-only fakes:** the fake cloud, GitHub and IP lookup are used only when `CCC_TEST_FAKES=1`
  and the app isn't packaged.

## Windows, macOS and Linux

- **Secrets:**
  - `safeStorage` uses DPAPI on Windows and the Keychain on macOS.
  - On Linux it uses the Secret Service, or refuses to save when it finds only `basic_text`.
  - The CI Linux job runs the end-to-end tests under `xvfb-run` and `dbus-run-session`, with
    gnome-keyring unlocked. A Linux-only end-to-end test starts the app with
    `--password-store=basic` and expects the refusal.
- **CLIs:**
  - `@azure/identity` finds `az` on each OS.
  - `gh auth token` runs through `execFile`. If `gh` isn't found, Settings says to install it or
    use a token.
- **Paths:** everything goes through `node:path` and Electron's `userData`. Session names use only
  `[a-z0-9-]`, so folder names are valid everywhere.
- **SSH:** ssh2 is pure JavaScript, so no OpenSSH is needed on any OS.
- **Terminal:** xterm.js is the same everywhere. On macOS `macOptionIsMeta` is on, so Option
  shortcuts reach Claude Code. Shortcuts differ by OS (see "Modules"), tested by an end-to-end
  case that uses the platform's keys.
- **Native module:**
  - `better-sqlite3` is rebuilt for Electron's Node with `@electron/rebuild` on install.
  - Vitest runs under Electron's Node (`ELECTRON_RUN_AS_NODE=1`), so one build serves the app and
    the tests on all three OSes.
- **Files sent to the VM** (`setup.sh` and the agent) have LF line endings, enforced by
  `.gitattributes` and checked by a unit test.

## Test strategy

| AC | Level | Test or command | What it proves |
|---|---|---|---|
| AC-1 | Unit | `src/core/providers/azure/account.test.ts` | Subscriptions and their names come from the CLI credential. Sizes are filtered to the region and subscription, with 8 vCPUs and 32 GB suggested |
| AC-1 | End to end | `tests/e2e/settings.spec.ts` | Choosing subscription, region and size and saving shows "Connected" and the subscription name. No Azure secret field exists |
| AC-1 | Live cloud | `tests/live/azure-session.test.ts` | Connects to a real subscription with the Developer's `az login` |
| AC-2 | Unit | `src/core/providers/azure/account.test.ts` | A missing `az` or no sign-in gives "not signed in", with the `az login` help |
| AC-2 | End to end | `tests/e2e/settings.spec.ts` | With the fake signed out, Settings and New session show how to sign in, and the fake records no create call |
| AC-3 | Unit | `src/core/secrets/secret-store.test.ts` | Values are stored only encrypted; with `basic_text` the store refuses and gives the reason |
| AC-3 | End to end | `tests/e2e/settings.spec.ts` | After saving a key and token, no file under the profile folder contains either in plain text. On Linux with `--password-store=basic`, saving is refused with the reason |
| AC-4 | Unit | `src/core/sessions/names.test.ts`, `src/core/sessions/state-machine.test.ts` | Names are `<repo>-<4 characters>`. The steps run in order: creating the VM, installing tools, cloning, starting Claude Code |
| AC-4 | Integration | `tests/integration/open-session.test.ts` | A whole open against the fake provider and ssh2 VM ends with the fake Claude Code running in the cloned repo, emitting each step |
| AC-4 | End to end | `tests/e2e/session.spec.ts` | New session, then pick a repo, then confirm: a tab named after the session shows the steps, then the terminal |
| AC-4 | Live cloud | `tests/live/azure-session.test.ts` | A real VM runs Claude Code in the repo within 8 minutes |
| AC-5 | Unit | `src/agent/claude.test.ts` | Claude Code's settings set `apiKeyHelper` and the hooks, onboarding is marked done, git's credential helper is `gh`, and `run-claude` passes `GH_TOKEN` |
| AC-5 | Integration | `tests/integration/open-session.test.ts` | The fake VM receives the secrets only through `write-secrets`, and its `claude` gets the environment |
| AC-5 | Live cloud | `tests/live/azure-session.test.ts` | Claude Code answers a prompt, `gh api user` works, and a commit pushes to a new branch (deleted afterwards), all without a sign-in prompt |
| AC-6 | Unit | `src/core/vm/custom-data.test.ts`, `src/core/providers/azure/network.test.ts` | sshd: key-only, `dev` only, our host key only. The firewall rule is TCP 22 from the IP/32, the only inbound allow |
| AC-6 | Integration | `tests/integration/host-key.test.ts` | Connecting to a VM presenting another host key is refused with an error. The client never offers a password |
| AC-6 | Live cloud | `tests/live/azure-session.test.ts` | Password and wrong-key logins are refused. Azure's IP flow verify (or the effective rules, if Network Watcher is off) reports port 22 from another IP as denied |
| AC-7 | Unit | `src/core/vm/custom-data.test.ts`, `src/core/log.test.ts` | Custom data and log lines contain no secret, even when an error message carries one |
| AC-7 | Live cloud | `tests/live/azure-session.test.ts` | A search of the VM's whole disk (outside `/proc`, `/sys`, `/run`, `/dev`) finds neither token; `swapon` shows no swap |
| AC-8 | Unit | `src/core/providers/azure/network.test.ts` | The security group denies inbound from and outbound to the sessions subnet; each session creates its own VM |
| AC-8 | Live cloud | `tests/live/azure-session.test.ts` | From a second session, connecting to the first's private IP times out |
| AC-9 | Unit | `src/agent/work.test.ts` | In real temp git repos: changed and untracked files (not ignored ones), commits on any local branch not on a remote, and stashes are listed |
| AC-9 | Integration | `tests/integration/close-session.test.ts` | Closing with unsaved work returns the list and deletes nothing. Claude Code exiting starts the same check |
| AC-9 | End to end | `tests/e2e/session.spec.ts` | The dialog lists files and commits and offers the three choices, by keyboard too |
| AC-10 | Unit | `src/agent/wip.test.ts`, `src/core/sessions/names.test.ts` | It commits everything to `wip/<session name>`, other local branches with unpushed commits to `wip/<session name>--<branch>`, and pushes without hooks. A failed push is reported |
| AC-10 | Integration | `tests/integration/close-session.test.ts` | The branch reaches the bare "GitHub" repo before the VM is deleted. A rejected push keeps the VM and the tab, with the error |
| AC-11 | Unit | `src/core/providers/azure/cleanup.test.ts` | Delete covers the role assignment, VM, NIC, IP and disk, tolerates "not found", and checks the tag afterwards |
| AC-11 | Integration | `tests/integration/close-session.test.ts` | The transcript lands in `transcripts/<session name>/`, the fake cloud has nothing left with the session tag, and the session is gone |
| AC-11 | Live cloud | `tests/live/azure-session.test.ts` | After closing, the resource group has nothing tagged with the session, and no role assignment for it remains |
| AC-12 | Integration | `tests/integration/reattach.test.ts` | A new session manager on the same SQLite reattaches to the running fake VM. The screen shows output written while detached. A VM whose Claude Code stopped is restarted with `--continue` |
| AC-12 | End to end | `tests/e2e/reopen.spec.ts` | Killing the app and starting it again reopens the tab, attached, with the current screen |
| AC-13 | Unit | `src/core/providers/azure/sessions.test.ts` | Listing reads only this installation's resource group and requires matching owner and install tags |
| AC-13 | Integration | `tests/integration/reattach.test.ts` | Another owner's and another installation's VMs in the fake cloud aren't shown, reattached, stopped or deleted |
| AC-14 | Unit | `src/agent/idle.test.ts`, `src/core/providers/azure/vm.test.ts` | Idle needs three things: no SSH connection for the limit, Claude Code waiting since its last `Stop` hook for the limit, and the 15-minute load under 0.5. It then deallocates through IMDS. The VM's identity gets the self-stop role on that VM only |
| AC-14 | Integration | `tests/integration/stopped.test.ts` | A deallocated fake VM shows as Stopped. Resume starts it, writes the secrets again and runs `claude --continue`. Close on a stopped session starts it first to check for work |
| AC-14 | End to end | `tests/e2e/stopped.spec.ts` | A stopped session's tab shows "Stopped" with "Resume" and "Close session" |
| AC-14 | Live cloud | `tests/live/azure-session.test.ts` | With the limit at 10 minutes and no client connected, the VM deallocates itself |
| AC-15 | Unit | `src/core/sessions/state-machine.test.ts`, `src/core/providers/azure/cleanup.test.ts` | Any step's failure goes to Failed with the step and reason, then deletes. A partial create (IP only, or IP and NIC) is cleaned up |
| AC-15 | Integration | `tests/integration/failed-start.test.ts` | Failures injected at create, setup, clone and start each leave nothing in the fake cloud |
| AC-15 | End to end | `tests/e2e/session.spec.ts` | The tab shows which step failed and why |
| AC-15 | Live cloud | `tests/live/azure-session.test.ts` | A start with a size the region doesn't offer fails, and leaves nothing tagged |
| AC-16 | Unit | `src/core/net/public-ip.test.ts`, `src/core/providers/azure/network.test.ts` | IP lookup with fallback; `allowSshFrom` replaces the rule's source rather than adding one |
| AC-16 | Integration | `tests/integration/ip-change.test.ts` | When the fake reports a new IP, the rule is updated before the reconnect, with no prompt |
| AC-16 | Live cloud | `tests/live/azure-session.test.ts` | With the rule set to a documentation IP, the next connect puts the real IP back and connects |
| AC-17 | Unit | `src/main/quit.test.ts` | The quit message counts running sessions only. Quit lets the app exit and Cancel keeps it |
| AC-17 | End to end | `tests/e2e/quit.spec.ts` | Quitting with two sessions shows the count and cost warning. Cancel keeps the app open, and Quit closes it with the sessions still running in the fake cloud |
| AC-18 | Unit | `src/core/settings/settings.test.ts`, `src/agent/claude.test.ts` | Variable names are validated. The variables are stored as a secret and reach `run-claude`'s environment |
| AC-18 | Integration | `tests/integration/open-session.test.ts` | A variable set in Settings is visible to the fake Claude Code and appears only in `/run/ccc` |
| AC-18 | End to end | `tests/e2e/settings.spec.ts` | Variables are added and saved in Settings and stored like the other secrets |

Tests carry the tag `Spec 0001 AC-n`. The live test is one file: `pnpm test:live`, opt-in.
- **Needs:** `az login`, plus `CCC_LIVE_AZURE_SUBSCRIPTION`, `CCC_LIVE_ANTHROPIC_API_KEY`,
  `CCC_LIVE_GITHUB_TOKEN` and `CCC_LIVE_GITHUB_REPO` (a scratch repo).
- **Runs:** two VMs, for about 30 minutes, costing about $0.40.
- **Afterwards:** it deletes everything it created, even when a check fails.

## Release

Nothing ships yet: the app runs from source in this spec, and installers are the next spec. After
the merge:
- **Required checks:** the CI check names (`ci / checks (windows-latest)`, `macos-latest`,
  `ubuntu-latest`) go into the "Protect main" ruleset as required checks, once the ruleset exists.
- **Before the first real use:** run `pnpm test:live` once against a real subscription.

## Risks

- **New dependencies**, each the newest release at least 14 days old (pnpm's `minimumReleaseAge`
  enforces 7 days from now on):
  - **Runtime:** react 19.3.1, react-dom 19.3.1, @xterm/xterm 6.0.0, @xterm/addon-fit 0.11.0,
    @xterm/addon-webgl 0.19.0, ssh2 1.17.0, better-sqlite3 13.2.0, @azure/identity 4.14.1,
    @azure/arm-compute 25.3.0, @azure/arm-network 39.2.0, @azure/arm-resources 8.0.0,
    @azure/arm-resources-subscriptions 3.0.0, @azure/arm-authorization 9.0.0, zod 4.6.7.
  - **Development:**
    - app and build: electron 45.5.0, electron-vite 6.0.0, vite 8.4.0,
      @vitejs/plugin-react 6.3.0, @electron/rebuild 4.2.1;
    - TypeScript and types: typescript 6.0.3, @types/node 24.19.4, @types/react 19.3.3,
      @types/react-dom 19.3.0, @types/ssh2 1.15.6, @types/better-sqlite3 9.6.0;
    - tests: vitest 5.1.2, @playwright/test 1.65.1;
    - lint and format: eslint 10.16.0, @eslint/js 10.0.1, typescript-eslint 8.74.0,
      eslint-plugin-react-hooks 7.1.1, prettier 3.10.1;
    - the package manager: pnpm 12.24.0.
- **TypeScript 7:** typescript-eslint supports only TypeScript below 6.1, so the project uses
  6.0.3 until it supports 7.
- **Claude Code's settings may change** (`apiKeyHelper`, hooks, the onboarding flag). The live test
  catches a prompt. The settings are written in one module (`src/agent/claude.ts`).
- **First boot may take longer than 8 minutes** on 8 vCPUs, because Rust and Docker are the slow
  steps. The live test measures it. If it's over, Rust moves to a background step that doesn't
  block Claude Code.
- **Custom data is limited to 64 KB.** The agent is bundled without dependencies and gzipped. A
  unit test fails if the custom data is over 60 KB.
- **Custom role names are unique per tenant.** The role's name includes the subscription's first 8
  characters.
- **A new identity's role assignment can fail for a minute** while Entra ID replicates it. The
  provider sends `principalType: ServicePrincipal` and retries for 2 minutes.
- **IP lookup:** ipify (and Amazon's checkip) see the computer's IP. The README's privacy section
  says so.
- **Quota:** a subscription without DASv5 quota in the region fails at create (AC-15 covers the
  failure). Settings lists only sizes the subscription can use there.
- **macOS keychain in CI:** if `safeStorage` prompts on the macOS runner, the job creates and
  unlocks a temporary keychain first.
- **One app per computer:** a second launch focuses the first window (single-instance lock), so two
  apps never drive the same sessions.

## Deviations

<!-- Filled in by /spec-build when the build has to depart from this plan. -->

- **2026-12-12, T23: the end-to-end fake cloud runs outside the app.** The AC-12 test kills the
  app and starts it again, and the AC-17 test checks that sessions keep running after Quit. Both
  need the fake cloud to outlive the app, but the test mode in T20 ran it inside the app's main
  process. Approved by the Developer: the end-to-end tests now run the fake cloud in the
  Playwright process, and serve it on `127.0.0.1` with a random token in the URL. In test mode,
  with `CCC_TEST_FAKE_CLOUD=<url>` set, the app uses `RemoteFakeProvider`, which implements
  `CloudProvider` over that connection. Without the variable, test mode keeps the in-process
  fake, for `pnpm dev`. It's honoured only when unpackaged with `CCC_TEST_FAKES=1`, like the other
  fakes, and accepts only `http://127.0.0.1` URLs. New files:
  - `src/core/providers/fake/remote.ts`: the server and the client;
  - `src/core/providers/fake/test-cloud.ts`: the test mode's fake cloud, shared by both;
  - `tests/e2e/fake-cloud.ts`;
  - `tests/integration/remote-fake-provider.test.ts`: the provider contract through the client.
- **2026-12-12, T29: an SSH connect ends when the server closes the connection early.** T29's
  end-to-end test found that when a server sends its version line and then closes the connection,
  ssh2 reports no error and stops its ready timer, so `connectSsh` never returned. A start would
  sit at "Creating the VM" past its boot deadline, and closing the session would wait for it
  forever. On Azure this can happen while sshd restarts during first boot. Approved by the
  Developer, as part of T29: `connectSsh` (`src/core/ssh/connection.ts`) fails when the connection
  closes before the handshake, so the connect loop tries again. Test:
  `tests/integration/host-key.test.ts`.
- **2026-12-13, T37: the session's repo folder is pre-trusted in Claude Code.** The live Azure test
  found that Claude Code asks "Do you trust this folder?" the first time it starts in the cloned
  repo, so every new tab opened on that prompt, and "No, exit" ended the session. Approved by the
  Developer: `configure-claude` marks only the session's repo folder as trusted in
  `~/.claude.json`. The repo's own `.claude` settings, hooks and MCP servers then run without Claude
  Code's warning. That stays inside the security model above, because the repo is untrusted and
  the VM is the boundary. `docs/design.md` ("Security") says so.

## Changes

<!-- Dated lines added after approval. -->
- 2026-12-12 (gate 2): approved. The dependency list in Risks and the six changes to `docs/design.md`
  in "Fit with the design" are approved as written. AC-12's wording changed in `spec.md`.
