# Tasks: 0001 Session tabs on Azure

Plan: [plan.md](plan.md). `/spec-build` works through these in order and ticks each one when its
tests pass.

- [x] **T1** Set up the project and tooling
  - Note: pnpm 12 records build-script approvals as `allowBuilds` in `pnpm-workspace.yaml`. ssh2's optional native add-ons are denied: the pure JavaScript crypto is used everywhere. Electron 45 downloads its binary on first use. Scripts that call other scripts use `node --run`, so they work without pnpm on the PATH. `pnpm vitest` is a script that runs Vitest under Electron's Node.
  - Tests first:
    - `src/smoke.test.ts`: Vitest runs under Electron's Node and loads better-sqlite3;
    - `tests/e2e/window.spec.ts`: the window opens with context isolation, sandbox, no Node
      integration and the CSP, and blocks navigation and new windows.
  - Files:
    - project and tooling: `package.json` (exact versions from the plan's Risks, `packageManager`
      pnpm 12.24.0), `pnpm-workspace.yaml` (`minimumReleaseAge`), `tsconfig.json`,
      `tsconfig.node.json`, `tsconfig.web.json`;
    - build, tests and lint: `electron.vite.config.ts` (main, preload, renderer, agent),
      `vitest.config.ts`, `playwright.config.ts`, `eslint.config.js`, `.prettierrc.json`;
    - code: `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/index.html`,
      `src/renderer/main.tsx`;
    - scripts: `dev`, `build`, `test`, `test:e2e`, `test:live`, `test:all`, `typecheck`, `lint`,
      `format:check`.
- [x] **T2** Add CI on Windows, macOS and Linux
  - Note: the workflow parses and has one `checks` job on the three OSes. Actions are pinned to commit SHAs, each the newest release at least 14 days old. The build never pushes, so the first green run comes with the pull request at `/spec-check`.
  - Tests first: command check: `gh workflow view ci.yml` lists the `checks` job for the three
    OSes, and a pushed branch runs it green.
  - Files: `.github/workflows/ci.yml`. It runs pnpm install, typecheck, lint, the Prettier check,
    the unit and integration tests, the build, and the end-to-end tests. Linux runs them under
    `xvfb-run` and `dbus-run-session` with gnome-keyring unlocked.
- [x] **T3** (AC-1, AC-14, AC-18) Settings and stored data
  - Note: the session types live in `src/core/sessions/types.ts`, and the settings store in `src/core/store/settings.ts`.
  - Tests first:
    - `src/core/settings/settings.test.ts`: the defaults (idle limit 120 minutes); the idle limit
      from 10 to 1440 minutes; variable-name validation;
    - `src/core/store/store.test.ts`: migration 001 on a new file, a migration runs once, the
      sessions table is written and read back, and the installation ID is made once.
  - Files: `src/core/settings/settings.ts`, `src/core/store/db.ts`,
    `src/core/store/migrations/001-init.ts`, `src/core/store/sessions.ts`.
- [x] **T4** (AC-3, AC-7, AC-18) Secrets and the redacting log
  - Tests first:
    - `src/core/secrets/secret-store.test.ts`: only encrypted bytes reach the files; refusal and
      reason when the encryptor is unavailable; delete; the session environment round trip;
    - `src/core/log.test.ts`: a known secret inside a message or error is written as `[redacted]`.
  - Files: `src/core/secrets/secret-store.ts`, `src/core/secrets/memory.ts`, `src/core/log.ts`.
- [x] **T5** (AC-4, AC-10) Session IDs and names
  - Note: `randomId` moved to `src/core/random.ts` (unbiased `randomInt`), shared by the store and session names.
  - Tests first: `src/core/sessions/names.test.ts`:
    - session name `<repo>-<4 characters>`, with only `[a-z0-9-]`;
    - `wip/<session name>` and `wip/<session name>--<branch>`;
    - Azure resource names and the role assignment GUID derived from the session ID;
    - the resource group name from installation and region.
  - Files: `src/core/sessions/names.ts`.
- [x] **T6** (AC-6, AC-12) SSH
  - Note: the test SSH server (with a small SFTP server) is `tests/integration/helpers/ssh-server.ts`. Directory entries are judged by their mode bits, because the listing comes from the untrusted VM.
  - Tests first:
    - `src/core/ssh/keys.test.ts`: ed25519 session and host keys in OpenSSH format;
    - `tests/integration/host-key.test.ts` (ssh2 server): the right host key connects and the
      wrong one is refused; only the session key is offered, never a password; exec returns
      parsed JSON and an exit code; stdin carries input; SFTP downloads a folder and refuses `..`
      and links; a pty channel carries data and resizes.
  - Files: `src/core/ssh/keys.ts`, `src/core/ssh/connection.ts`, `src/core/ssh/terminal.ts`,
    `src/core/ssh/download.ts`.
- [x] **T7** (AC-5, AC-7, AC-18) VM agent: secrets, clone and Claude Code
  - Tests first, run through a fake `System`:
    - `src/agent/secrets.test.ts`: `write-secrets` reads stdin and writes `/run/ccc/secrets.json`
      with mode 600, and never echoes values;
    - `src/agent/claude.test.ts`:
      - `configure-claude` writes `apiKeyHelper`, the `UserPromptSubmit` and `Stop` hooks, the
        finished onboarding, git's `gh` credential helper and the git name and email;
      - `run-claude` sets `GH_TOKEN` and the Developer's variables;
      - `start-claude [--continue]` runs it in tmux session `claude` in
        `/home/dev/work/<owner>/<repo>`;
    - `src/agent/status.test.ts`: setup steps parsed from the status file; Claude Code running or
      not.
  - Files: `src/agent/cli.ts`, `src/agent/system.ts`, `src/agent/secrets.ts`, `src/agent/claude.ts`,
    `src/agent/status.ts`, `src/agent/clone.ts`.
  - Note: the commands are dispatched in `src/agent/commands.ts` (so the fake VM can call them without a process), the session file in `src/agent/session.ts`, and small file helpers in `src/agent/files.ts`. The agent validates its input by hand, without zod, to stay small: 2.9 KB gzipped so far. `src/agent/test-system.ts` runs it over a temp folder with real git and stubbed tmux. Git writes its objects read-only, which Node's `rmSync` can't delete on Windows, so tests remove folders with `tests/support/remove-tree.ts`.
- [x] **T8** (AC-9, AC-10) VM agent: unsaved work and the wip push
  - Tests first, in real temp git repos with a local bare remote:
    - `src/agent/work.test.ts`: changed and untracked files, not ignored ones; commits on any
      local branch not on a remote; stashes; a clean repo reports nothing;
    - `src/agent/wip.test.ts`: everything committed and pushed to `wip/<session name>`, other
      branches to `wip/<session name>--<branch>`, hooks skipped, and a rejected push reported with
      git's message.
  - Files: `src/agent/work.ts`, `src/agent/wip.ts`.
  - Note: the wip commit is made from a temporary index (`write-tree`, `commit-tree`), so if the push fails the Developer's branch, index and files are untouched. Stashes are pushed too, to `wip/<session name>--stash-<n>`, because deleting the VM would lose them. Everything goes in one `--atomic` push. Shared git helpers are in `src/agent/repo.ts`; the test repo helper in `src/agent/test-repo.ts`.
- [x] **T9** (AC-14) VM agent: idle check and self-stop
  - Tests first: `src/agent/idle.test.ts`:
    - idle only when there has been no SSH connection, and Claude Code has been waiting since its
      last `Stop` hook, both for the limit, and the 15-minute load is under 0.5;
    - a prompt or a connection resets it;
    - when idle, it gets a token from IMDS and posts `deallocate` for its own resource ID (fake
      fetch).
  - Files: `src/agent/idle.ts`, `src/agent/imds.ts`, `src/agent/hook.ts`.
  - Note: idle time is counted from the last boot at most, so a resumed VM always gets the whole limit before it can stop itself again. If Claude Code's tmux session is gone, it counts as waiting from the last check that saw it. After asking Azure to deallocate, the check doesn't ask again for 10 minutes. `hook` always exits 0 and prints nothing: exit code 2 would block the prompt, and output would be added to it.
- [x] **T10** (AC-6, AC-7, AC-14) Custom data and the setup script
  - Tests first: `src/core/vm/custom-data.test.ts`:
    - sshd allows only `dev` by public key, with only our host key; the image's host keys are
      deleted;
    - no swap; `/run/ccc` from tmpfiles;
    - the agent is installed, with its idle timer every 2 minutes;
    - none of the secrets appears, even when they're set;
    - the size stays under 60 KB, and `setup.sh` and the agent have LF line endings.
  - Files: `src/core/vm/custom-data.ts`, `src/core/vm/setup.sh`.
  - Note: the custom data is JSON after the `#cloud-config` line (JSON is YAML), so tests parse it exactly; it's about 13 KB with the real agent. The session key comes through Azure's admin-user settings and `ssh_authorized_keys`, never a `users:` list, which would replace Azure's admin user. The idle timer is enabled before setup runs, so a VM whose setup fails still stops, and the idle check uses the 2-hour default on a VM that was never configured. Setup skips `apt-get upgrade` and the reboot that may follow, for a faster first boot; unattended-upgrades still installs security updates. `bash -n` runs on Windows too, with Git for Windows' bash.
- [x] **T11** (AC-1, AC-2) Azure provider: sign-in, subscriptions, regions and sizes
  - Tests first: `src/core/providers/azure/account.test.ts`, with fake ARM clients:
    - signed in, with the identity's object ID and the subscriptions by name;
    - not installed or not signed in gives the `az login` help;
    - sizes filtered to the region and subscription, with restrictions removed and 8 vCPUs and
      32 GB suggested.
  - Files: `src/core/providers/provider.ts`, `src/core/providers/azure/azure-provider.ts`,
    `src/core/providers/azure/clients.ts`, `src/core/providers/azure/account.ts`.
  - Note: the identity (object ID, tenant, name) comes from the claims of the Azure CLI's own ARM token. Sizes must offer Gen 2 (for Trusted Launch), x64 and Premium SSD, and not be restricted for the subscription in that region; zone-only restrictions don't exclude a size, because sessions don't use zones. `provider.ts` grows with each task: T11 adds `AccountProvider`. `TokenCredential` is imported from `@azure/identity`, which re-exports it, so `@azure/core-auth` isn't a new direct dependency.
- [x] **T12** (AC-6, AC-8, AC-14, AC-16) Azure provider: account preparation and firewall
  - Tests first:
    - `src/core/providers/azure/network.test.ts`: the resource group, VNet, subnet and security
      group with tags; `ssh-from-developer` is TCP 22 from the IP/32 and the only inbound allow;
      deny-from and deny-to the subnet; `allowSshFrom` replaces the rule's source;
    - `src/core/providers/azure/roles.test.ts`: the self-stop role is created when missing; a 403
      gives the admin command.
  - Files: `src/core/providers/azure/network.ts`, `src/core/providers/azure/roles.ts`.
  - Note: the security group is written whole (its three rules) each time the account is prepared; an existing virtual network is left alone, because sessions may be using its subnet. The SSH rule accepts only a public IPv4 address. The self-stop role gets a GUID derived from the subscription, so creating it twice is harmless; `derivedGuid` in `src/core/sessions/names.ts` makes both that and the role assignment's name.
- [x] **T13** (AC-11, AC-13, AC-14, AC-15) Azure provider: session VMs and cleanup
  - Tests first:
    - `src/core/providers/azure/vm.test.ts`: the IP, NIC and VM requests (image, Trusted Launch,
      identity, `dev`, key, custom data, disk with delete option, tags); the role assignment
      scoped to the VM with `principalType` and retries; start;
    - `src/core/providers/azure/sessions.test.ts`: listing reads only this installation's
      resource group and requires both tags; power state is mapped;
    - `src/core/providers/azure/cleanup.test.ts`: the delete order; "not found" ignored; partial
      creates cleaned; anything still tagged afterwards is deleted.
  - Files: `src/core/providers/azure/vm.ts`, `src/core/providers/azure/sessions.ts`,
    `src/core/providers/azure/cleanup.ts`.
  - Note: the VM's NIC reference also has delete option Delete, so deleting the VM takes its NIC with it; cleanup still deletes each resource by name. The provider refuses to create a VM when the self-stop role is missing, since the VM couldn't stop itself. Listing also requires the VM's name to match its session tag, and reads each VM's instance view, because a list by resource group can't include it. A leftover of an unexpected type stops the cleanup with its ID rather than being deleted blindly. Tests share a recording fake in `src/core/providers/azure/fake-clients.ts`; `AzureProvider` now implements the whole `CloudProvider`.
- [x] **T14** Fake provider and fake VM
  - Tests first: `tests/integration/fake-provider.test.ts`:
    - the fake runs the provider contract: create, list by tag, start, stop and delete;
    - its VM accepts the session key and presents the host key from the custom data;
    - it runs the agent's commands with git in a temp folder against a local bare "GitHub";
    - its fake Claude Code echoes prompts and keeps printing while detached;
    - failures can be injected at each step, and another owner or installation can be seeded.
  - Files: `src/core/providers/fake/fake-provider.ts`, `src/core/providers/fake/fake-vm.ts`,
    `src/core/providers/fake/fake-claude.ts`, `tests/integration/provider-contract.ts`.
  - Note: the fake VM runs the agent's code in-process over a folder standing in for its disk, with real git against bare repos (`tests/integration/helpers/github.ts`). Until its fake setup reaches the `node` step, `ccc-agent` fails as it would without Node, and `cat` works, so the app can read the setup status from the first moment. It emulates tmux, a fake IMDS (so `deallocateSelf` stops it) and SFTP; the SFTP server moved to `src/core/providers/fake/sftp.ts`, which the test SSH server now shares, as does `remove-tree.ts`. `SessionVm` gained an optional `sshPort`, because fake VMs listen on ephemeral ports. The test found a bug in `Terminal`: a channel nobody read never reported its close, so it now always reads and holds output until a listener comes.
- [x] **T15** (AC-3, AC-4, AC-16) GitHub and the public IP
  - Tests first:
    - `src/core/github/github.test.ts`: repos the token can push to, through pages; name and
      no-reply email; `gh auth token` with a missing `gh` giving the install-or-token help;
    - `src/core/net/public-ip.test.ts`: ipify, then the fallback, a cache for 60 seconds, and
      invalid answers refused.
  - Files: `src/core/github/github.ts`, `src/core/net/public-ip.ts`.
  - Note: the GitHub client uses `fetch` directly (no new dependency). It follows only next-page links on api.github.com, because the token goes with them, and reads at most 10 pages (1,000 repos). Commits use GitHub's no-reply address, so the token needs no email scope. `gh` runs through `execFile`, without a shell. `isPublicIPv4` moved into `src/core/net/public-ip.ts`.
- [x] **T16** (AC-4, AC-5, AC-7, AC-15, AC-18) Session manager: open
  - Tests first:
    - `src/core/sessions/state-machine.test.ts`: transitions, and failure from each step;
    - `tests/integration/open-session.test.ts`: the steps in order; Claude Code running in the
      repo; secrets only through `write-secrets`; the Developer's variables visible to Claude
      Code;
    - `tests/integration/failed-start.test.ts`: failures at create, setup, clone and start each
      leave nothing, and the step and reason are shown.
  - Files: `src/core/sessions/state-machine.ts`, `src/core/sessions/session-manager.ts`,
    `src/core/sessions/open.ts`.
  - Note: `src/core/sessions/agent-client.ts` (in the planned `src/core/sessions/` module) holds the zod schemas for the agent's answers, as the plan's Security section asks. `SessionError` says what's missing before anything is created (sign-in, Settings, credentials, GitHub). Setup's progress is read with `cat` of its status file, because the agent needs Node, which setup installs; a setup failure quotes the end of its log. While a VM boots the app retries SSH for up to 5 minutes, including a host key mismatch (sshd may briefly have the image's keys), but never sends anything over a mismatched connection. A failed start's reason is redacted before it reaches SQLite, and when its cleanup fails too, the reason says so and the session key is kept for the retry at startup. Small additions elsewhere: `redactSecrets` exported from `log.ts`, `SECRET_NAMES` and `sessionKeySecret` in `secret-store.ts`, and a 4 MB output cap on `SshConnection.exec`, since the VM is untrusted. The fake VM gained a command log, a setup log, `tail -n` and a `$NAME` echo in the fake Claude Code.
- [x] **T17** (AC-9, AC-10, AC-11) Session manager: close
  - Tests first: `tests/integration/close-session.test.ts`:
    - unsaved work returns the list, and so does Claude Code exiting;
    - push puts the branch in the bare repo before the delete;
    - a rejected push keeps the VM;
    - discard deletes;
    - the transcript is copied to `transcripts/<session name>/`;
    - nothing tagged remains.
  - Files: `src/core/sessions/close.ts`, `src/core/sessions/transcript.ts`.
  - Note: a session's last `sessions:changed` event has the state `deleted`, so its tab closes; the summary also carries the unsaved `work` while the dialog is open. Claude Code exiting runs the same check as closing the tab, and with nothing unsaved it closes the session; a dropped connection doesn't. A transcript that can't be saved keeps the VM, like a failed push, so nothing is lost. A delete the cloud refuses leaves the session `deleting` with the reason, and closing again retries. Closing a session that's still starting waits for the start to stop, so nothing is created after the delete. The download now makes its local folder only once the VM's folder exists. These tests also found a bug in ssh2: its generator drops a leading zero byte from about 1 ed25519 public key in 256, and the key doesn't parse. `generateKeyPair` now checks each pair and makes another, with a test over 2,000 keys.
- [x] **T18** (AC-12, AC-13, AC-14, AC-16) Session manager: reattach, IP change, stopped and resume
  - Tests first:
    - `tests/integration/reattach.test.ts`: reattach after a restart, with output written while
      detached shown; a VM whose Claude Code stopped is restarted with `--continue`; others'
      sessions are ignored; leftover `creating`, `failed` and `deleting` sessions are finished;
    - `tests/integration/ip-change.test.ts`;
    - `tests/integration/stopped.test.ts`: Stopped; Resume rewrites the secrets and runs
      `--continue`; Close starts a stopped VM first.
  - Files: `src/core/sessions/reattach.ts`, `src/core/sessions/resume.ts`,
    `src/core/sessions/session-manager.ts`.
  - Note: `start()` runs at app start. Attaching starts Claude Code again with `--continue` (writing the secrets first) whenever it isn't running, which also covers "Keep running" after Claude Code exited. A dropped connection reattaches by itself when a window was attached. Every connect first points the SSH rule at the current IP when it differs, and looks the IP up again, uncached, after a failed attempt. When Claude Code's terminal ends, the app checks the VM's power state before treating it as an exit, because a VM shutting down ends Claude Code too. A VM in `stopping` counts as stopped. A running session whose VM no longer exists is forgotten, with a log line. The orphan tab from the plan's Cleanup section is here: `SessionSummary.orphan`, and closing it deletes the VM. The fake cloud now enforces the SSH rule against the computer's IP, so the IP-change test proves the rule changes before the reconnect.
- [x] **T19** IPC contract, preload and handlers
  - Tests first: `src/main/ipc.test.ts`:
    - every channel's schema refuses bad input;
    - the preload exposes exactly the channels in `src/shared/ipc.ts`;
    - no response type has a field for a secret's value.
  - Files: `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/ipc-handlers.ts`.
  - Note: the channel names are in `src/shared/channels.ts`, which imports nothing, and `src/shared/ipc.ts` holds the zod schemas. The split is needed because electron-vite leaves dependencies like zod as `require` calls, which a sandboxed preload can't run; the built preload is 1.3 KB with only `require("electron")`. Every invoke answers `{ kind: "ok", value }` or `{ kind: "error", message, reason? }`. A request from any page but the app's own is refused. `settings:save` answers `{ ok: true, setup }`, where `setup` says whether the region is ready, or gives the `az role definition create` command an admin must run, as the plan's Cloud resources section asks. That runs through a new `SessionManager.prepare`. Terminal output is batched every 16 ms. Settings field errors are named fields, not a free-form record, so the test that no response can carry a secret holds without exceptions.
- [x] **T20** (AC-3, AC-17) Main process wiring
  - Tests first:
    - `src/main/quit.test.ts`: the count of running sessions, Quit and Cancel;
    - `src/main/safe-storage.test.ts`: `basic_text` on Linux counts as unavailable.
  - Files:
    - `src/main/index.ts`: security settings, the single-instance lock, startup reattach, and the
      fakes switch only when unpackaged and `CCC_TEST_FAKES=1`;
    - `src/main/safe-storage.ts`, `src/main/quit.ts`.
  - Note: the built app wouldn't start: the main process is native ESM, and Node finds only some of ssh2's CommonJS exports (`Client`, but not `Server` or `utils`). The unit tests run through Vite, so they passed. Every runtime import of ssh2 now uses its default export, and a test in `keys.test.ts` fails on a named one. Test mode (`src/main/test-fakes.ts`) uses the fake provider, a fake GitHub (`src/core/providers/fake/fake-github.ts`, bare repos under the test profile) and a fixed public IP. It exposes them to the end-to-end tests as `globalThis.cccTestFakes`, and only when the app is unpackaged. The `dev` script now builds the agent bundle first, because the main process reads it at startup. Closing the window counts as quitting, on every OS, so the quit question covers both.
- [x] **T21** (AC-1, AC-2, AC-3, AC-18) Renderer: Settings
  - Tests first: `tests/e2e/settings.spec.ts`:
    - Connected with the subscription name, and no Azure secret field;
    - signed out shows the `az login` help, with no create;
    - the key and token aren't in plain text in any profile file;
    - the Linux `--password-store=basic` refusal;
    - variables saved;
    - by keyboard only.
  - Files: `src/renderer/settings/SettingsDialog.tsx`, `src/renderer/api.ts`,
    `src/renderer/styles.css`.
  - Note: 6 end-to-end tests. Five pass on Windows. The Linux `--password-store=basic` test is skipped off Linux, so it first runs in CI's Linux job; the `basic_text` refusal itself is unit-tested in `safe-storage.test.ts`. The renderer can never read a saved secret, so Settings says whether each one is saved. Saving variables replaces the whole saved set, and "Clear saved variables" removes it: an empty set now deletes the secret (`ipc-handlers.ts`, with a test). `settings:save` now checks only Azure choices that changed against Azure's lists, so Settings still saves the idle limit and GitHub choice when signed out (AC-2, with a test). `src/renderer/App.tsx` is a minimal shell, which T22 extends with the tabs. The stylesheet is linked from `index.html`, so TypeScript needs no CSS module declaration. Light and dark follow the system setting.
- [x] **T22** (AC-4, AC-15) Renderer: tabs, New session, progress and the terminal
  - Tests first: `tests/e2e/session.spec.ts`:
    - New session, pick a repo, confirm: the tab name, the steps, then the terminal echoing input;
    - a failure shows the step and reason;
    - the platform's shortcuts for new, next, previous and close;
    - the dialogs' labels and roles.
  - Files: `src/renderer/App.tsx`, `src/renderer/tabs/TabStrip.tsx`,
    `src/renderer/tabs/SessionTab.tsx`, `src/renderer/terminal/Terminal.tsx`,
    `src/renderer/dialogs/NewSessionDialog.tsx`, `src/renderer/shortcuts.ts`.
  - Note: 5 end-to-end tests, plus unit tests for the shortcuts, the tab state (`tabs/tabs.ts`) and the menu. Electron's default menu bound Ctrl+W (close the window) and Ctrl+R (reload) ahead of the terminal. `src/main/menu.ts` now gives Windows and Linux no menu bar, and macOS only the app and Edit menus, so Cmd+T and Cmd+W reach the app's shortcuts. Ctrl+Shift+C and Ctrl+Shift+V copy and paste in the terminal on Windows and Linux. In test mode only, the page loads with `?terminal=dom`, so xterm.js uses its DOM renderer and the tests can read the terminal (`--disable-webgl` didn't turn WebGL off); real use keeps WebGL. Fixed a resize loop: xterm's fit add-on counts the container's padding as space, so the padding now goes on the terminal, and the page itself never scrolls. Also added in `src/renderer`: `format.tsx` (code in messages) and `dialogs/Modal.tsx` (the native modal `<dialog>`, which Settings uses too). The end-to-end helper now ends the app with `app.exit`, so cleanup doesn't wait on the quit question, and test mode's setup steps take 300 ms each, so the steps can be seen.
- [x] **T23** (AC-9, AC-10, AC-11, AC-12, AC-14, AC-17) Renderer: closing, Stopped, quitting and reopening
  - Tests first:
    - `tests/e2e/session.spec.ts`: the close dialog lists the work and the three choices work;
      the tab closes after a push or discard;
    - `tests/e2e/stopped.spec.ts`: Stopped, then Resume and Close session;
    - `tests/e2e/quit.spec.ts`: the count, then Cancel or Quit;
    - `tests/e2e/reopen.spec.ts`: kill the app and start it again; the tab is reattached with the
      current screen.
  - Files: `src/renderer/dialogs/CloseDialog.tsx`, `src/renderer/dialogs/QuitDialog.tsx`,
    `src/renderer/tabs/StoppedView.tsx`.
  - Added 2026-12-12 (plan, "Deviations"): the end-to-end fake cloud runs in the Playwright
    process, so it outlives the app. Test first: `tests/integration/remote-fake-provider.test.ts`
    runs the provider contract through `RemoteFakeProvider`. Files:
    `src/core/providers/fake/remote.ts`, `src/core/providers/fake/test-cloud.ts`,
    `src/main/test-fakes.ts` (`CCC_TEST_FAKE_CLOUD`), `tests/e2e/fake-cloud.ts`,
    `tests/e2e/helpers.ts`.
  - Note: 10 end-to-end tests (close 3, Stopped 2, quit 3, reopen 2) and 4 integration tests for the remote fake cloud. This is the deviation recorded in the plan (2026-12-12), which the Developer approved. The end-to-end fake cloud now runs in the Playwright process. So the reopen test can kill the app and reattach to the same fake Claude Code, whose ticks went on meanwhile, and the quit test can see the session still running after Quit. `globalThis.cccTestFakes` is gone: tests drive `app.cloud.provider` directly. The close dialog is driven by the session's state, "closing" with `work`, so closing the tab and Claude Code exiting show the same dialog. Escape and the first focus are "Keep running". The running tab's error banner gained Reconnect and Dismiss, because a failed push also lands there and "Try again" read as retrying the push. `Modal` focuses `[data-autofocus]` after `showModal`.
- [x] **T24** Roles
  - Tests first: `src/core/providers/azure/role-actions.test.ts`: every ARM operation the Azure
    provider calls maps to an action in `roles/azure/ccc-app.json`, and the role has nothing
    else. The self-stop role has exactly `virtualMachines/read` and `deallocate/action`.
  - Files: `roles/azure/ccc-app.json`, `roles/azure/ccc-session-stop.json`,
    `src/core/providers/azure/actions.ts`.
  - Note: 6 tests. `actions.ts` maps each method of the four client interfaces to its actions, typed as `Record<keyof ...>`, and the test checks the real clients' methods against it. The role file is generated from the map. All 36 action names were checked against `az provider operation show`. Following the task's rule ("nothing else"), the role differs from the plan's prose in five ways. It has no `virtualMachines/deallocate/action`: the app never stops a VM; only the VM does. It has no `roleAssignments/read` and no `disks/read`: the app reads neither. It adds `disks/write`, because the OS disk is created with the VM, and `subnets/write`, because the subnet is in the virtual network's request. It also adds the Compute and Network operation-status reads, which the SDK polls during long-running calls. `roleDefinitions/write` is left out on purpose (`OWNER_ONLY_ACTIONS`): an Owner runs the command Settings shows. `roles.ts` gained `selfStopRoleDefinition`, which `adminCommand` and the role file share. `cleanup.ts` exports `API_VERSIONS`, so the test can check that every kind of leftover can be deleted. The live test runs as the Developer, not under this role, so the role itself isn't proven on Azure yet.
- [x] **T25** (AC-1, AC-4, AC-5, AC-6, AC-7, AC-8, AC-11, AC-14, AC-15, AC-16) Live test on Azure
  - Tests first: `tests/live/azure-session.test.ts`, which skips unless the `CCC_LIVE_*` variables
    are set. It always deletes what it created, in `afterAll`. Run it only when the user asks
    (`pnpm test:live`).
  - Files: `tests/live/azure-session.test.ts`, `tests/live/helpers.ts`.
  - Note: written, not run: it costs money, so it runs only when the Developer asks. With the four variables removed, all 11 tests skip. It uses East US (the plan's cost figures) and `Standard_D8as_v5`. The failed start uses `Standard_D8as_v99`, a size no region offers, so the start fails at create-vm with no risk of creating a costly VM. Claude Code's `!` mode runs `gh` and `git push` in Claude Code's own environment, so no prompt is needed. AC-16 points the rule at a documentation IP through the app's own IP lookup, drops the VM's SSH sessions, and checks that the app puts the real IP back and reconnects. B goes idle while A's checks run, so a run takes about 40 minutes and costs about $0.50, a little over the plan's 30 minutes and $0.40. afterAll deletes every session it opened, then the run's own resource group (only if it carries this run's installation tag), then the pushed branch. It leaves the self-stop role definition: it's free, shared by every installation in the subscription, and found by name. `test:live` now builds the agent bundle first.
- [x] **T26** Update docs:
  - `docs/design.md` gets the six changes in the plan's "Fit with the design";
  - `README.md` gets running from source, setting up Azure (roles and the conditioned
    assignment), and a privacy note about the IP lookup;
  - `CLAUDE.md` gets the Build Commands and the Current Status.
  - Note: `docs/design.md` has the plan's six changes. It also got three small accuracy fixes: the two extra Azure SDK packages in the stack, git using gh's credential helper (not `gh auth setup-git`), and end-to-end tests that run the built app against the fake provider. The README's Azure setup has the role files, how to find the self-stop role's ID, the condition (only the self-stop role, only to service principals, for both assigning and removing) with bash, PowerShell and portal variants, and the costs. Those commands haven't been run against Azure. CLAUDE.md lists the commands and the `CCC_TEST_*` and `CCC_LIVE_*` variables, `CCC_TEST_FAKE_CLOUD` included.
- [x] **T27** Run `pnpm test:all`; all checks pass
  - Note: 2026-12-12: type check, lint and format clean; 39 files and 261 unit and integration tests passed; 22 end-to-end tests passed, 1 skipped (the Linux keyring test, which runs in CI's Linux job). The live test (11 tests) isn't part of it and hasn't been run.

## From /spec-check (2026-12-12)

- [x] **T28** Make the integration tests' polls wait long enough under load
  - Note: `test.expect.poll.timeout` in `vitest.config.ts`. The integration tests passed twice (73 each) while a full `pnpm test` (261) ran alongside; `pnpm test:all` runs at the end of the build.
  - Found by: `pnpm test:all` during `/spec-check`. "closes a failed session's tab, deleting
    anything a failed cleanup left" (`tests/integration/close-session.test.ts:190`) failed:
    its `expect.poll` uses Vitest's default 1-second timeout to wait for a whole start, a failed
    clone and a failed cleanup. It passes alone and failed with other tests running at the same
    time. `tests/integration/failed-start.test.ts:75` waits the same way.
  - Fix: a default `expect.poll` timeout of 10 seconds in `vitest.config.ts`, the same as
    `waitFor` in `tests/integration/helpers/session-env.ts`.
  - Check: `pnpm test:all` passes, and the integration tests pass twice in a row while a second
    `pnpm test` runs alongside.
  - Files: `vitest.config.ts`.

- [x] **T29** (AC-17) The quit question counts every session whose VM keeps costing money
  - Note: `quitCount` gives two numbers. "Running" covers running and closing sessions, which reopen next time. "Unfinished" covers starting and deleting ones: that work stops, and the next start deletes their VMs. The question's title counts both, and each group gets its own sentence. The `app:quitRequested` event carries both numbers, so `src/shared/ipc.ts` and `src/renderer/App.tsx` changed too. The end-to-end test holds a start by pointing the fake SSH rule elsewhere, which found the `connectSsh` hang recorded under Deviations (fixed here, with its test in `tests/integration/host-key.test.ts`).
  - Found by: the `/spec-check` review. `runningSessions` (`src/main/quit.ts`) counts only
    `running` sessions. Quitting while a session is starting, closing or being deleted aborts
    that work and leaves its VM billing until the app's next start, and with no running session
    the app quits without asking at all.
  - Tests first: `src/main/quit.test.ts` counts `creating`, `preparing`, `closing` and
    `deleting` sessions too (still not orphans, stopped or failed ones);
    `tests/e2e/quit.spec.ts` quits while a session is still starting and gets the question.
  - Files: `src/main/quit.ts`, `src/renderer/dialogs/QuitDialog.tsx` if the wording needs it.
- [x] **T30** (AC-3, AC-7) Saved transcripts hold no secret
  - Note: `downloadFolder` takes a `transform`. With it, each file is read into memory through `pipeline` (so the SFTP handle closes first) and written once, already redacted, so no secret reaches the disk. `redactTranscriptFile` uses the log's redaction: each secret, its JSON-escaped form, and token-shaped values. A file that isn't UTF-8 is redacted as latin1, byte for byte. Before saving, closing adds the stored credentials to the redaction list, plus gh's token with "Use my GitHub CLI sign-in", because after a restart the app hasn't read them yet. Not covered: a variable that was changed in Settings, across a restart, before the session closed. Its old value is redacted only if it looks like a token. New unit test: `src/core/sessions/transcript.test.ts`. Also changed: `src/core/ssh/download.ts`, `src/core/ssh/connection.ts`.
  - Found by: the `/spec-check` review. `saveTranscript` (`src/core/sessions/transcript.ts`)
    copies Claude Code's transcripts unchanged, so a token a session printed (`env`, say) lands
    in plain text under `<userData>/transcripts`.
  - Tests first: `tests/integration/close-session.test.ts`: the fake Claude Code prints the API
    key, the GitHub token and a variable's value into its transcript; after closing, the saved
    transcript has each replaced by the redaction marker, and no file under the profile holds
    any of them.
  - Files: `src/core/sessions/transcript.ts`, `src/core/sessions/close.ts`.
- [x] **T31** (AC-11) A session whose VM can't be reached can still be closed
  - Note: when closing can't reach the VM, `sessions:close` returns `{ unreachable: <reason> }` and the session stays as it was. The renderer then shows "Can't reach <name>" (`UnreachableDialog` in `CloseDialog.tsx`, opened from `App.tsx`), and its "Delete without saving" sends the new `delete` close choice. The manager accepts that choice only straight after an unreachable close, stops any reconnect still running, then deletes. When the work check fails on a connection that had dropped unnoticed, closing reconnects once before calling the VM unreachable. An orphan whose delete fails keeps the reason (`Orphan.error`, `reattach.ts`). Its tab now shows a status view with that reason and "Delete its VM" instead of trying to attach a terminal. The end-to-end test uses a stopped session whose VM can't be started, because the app waits 60 seconds before deciding it can't reach a running VM; the integration tests cover the running case.
  - Found by: the `/spec-check` review. When closing can't reach the VM to check for unsaved
    work (deleted in the portal, a different host key, sshd down), `beginClose`
    (`src/core/sessions/close.ts`) fails every time and the tab can never be closed. A failed
    orphan delete (`deleteOrphan` in `src/core/sessions/session-manager.ts`) is only logged.
  - Behavior (spec "Changes", 2026-12-12): the error offers "Delete without saving", which says
    the work can't be checked or saved, then deletes the VM and everything created for the
    session, without a transcript. A failed orphan delete shows its reason in the tab, and
    closing again retries.
  - Tests first: `tests/integration/close-session.test.ts`: a VM that refuses SSH, then
    "Delete without saving" leaves nothing tagged and the session gone; an orphan whose delete
    fails shows the reason and a second close deletes it. `tests/e2e/session.spec.ts`: the
    choice appears after the work check fails, and works from the keyboard.
  - Files: `src/core/sessions/close.ts`, `src/core/sessions/session-manager.ts`,
    `src/shared/ipc.ts` (a new close choice, validated like the others),
    `src/main/ipc-handlers.ts`, `src/renderer/tabs/SessionTab.tsx`.
- [x] **T32** The IPC sender check has tests, and the design says how the OS disk is found
  - Note: `trustedSender({ rendererIndex, devUrl, platform })` returns the check that `index.ts` passes to the IPC handlers. It behaves as before: the dev URL is still parsed on each message, so a malformed one refuses everything rather than stopping the app. 8 tests, which use the platform as a parameter so the case rules run on every OS. `docs/design.md` now names the two untagged resources: the OS disk, and the self-stop role assignment. Both are found by names that come from the session's ID.
  - Found by: the `/spec-check` review. `isTrustedSender` (`src/main/index.ts`) has no test,
    and `docs/design.md` says every resource a session creates is tagged, but the OS disk is
    found by name, through its VM (the plan's cloud resources table).
  - Tests first: `src/main/trusted-sender.test.ts`: the dev server's origin only in dev; in a
    build, only the renderer's own `index.html` (case-insensitive except on Linux); any other
    file, a remote URL, a missing frame and a malformed URL are refused.
  - Files: `src/main/trusted-sender.ts` (new: the check, out of `index.ts`), `src/main/index.ts`,
    `docs/design.md`.

## From /spec-check (2026-12-13)

- [x] **T33** (AC-11, AC-12, AC-13) A change of Azure sign-in never makes the app forget a session
  whose VM still exists
  - Found by: the `/spec-check` review (B1). At startup, `reconcile`
    (`src/core/sessions/reattach.ts`) forgets every running or stopped session missing from
    `listSessionVms`, and deletes its key. The list keeps only VMs tagged with the signed-in
    identity (`src/core/providers/azure/sessions.ts`), so after an `az login` as another account
    that can use the subscription, the next start forgets every session. Their VMs keep billing,
    and nothing shows or deletes them. The same branch forgets a session whose VM was deleted
    outside the app without deleting what's left (its public IP, NIC, disk or role assignment).
  - Behavior: a session missing from the list keeps its record and key while its VM still exists
    in this installation's resource group. Its tab shows an error saying the VM belongs to another
    Azure sign-in, and to sign in as the account that started it and restart the app. When the
    VM is really gone, the app deletes what the session left, through the provider's delete, before
    forgetting it. A delete that fails keeps the session with the reason, for a retry at the next
    start.
  - Tests first: `tests/integration/reattach.test.ts`:
    - after a restart signed in as another identity, the session is kept with its key and the
      error, and nothing is deleted; signed in as the first identity again, it reattaches;
    - a session whose VM was deleted outside the app is forgotten after the provider's delete runs
      for it.
    - The fake provider's `getSessionVm` checks the owner, and Azure's doesn't. The fake must behave
      like Azure here, and `tests/integration/provider-contract.ts` should say which.
  - Files: `src/core/sessions/reattach.ts`, `src/core/providers/fake/fake-provider.ts`,
    `tests/integration/provider-contract.ts`; `src/core/providers/provider.ts` if the interface
    needs to say what `getSessionVm` checks.
  - Note: the fake's start and delete now find a VM by its resource group too, as Azure's do, and
    `provider.ts` says so. Only the list checks the owner. A session kept under another sign-in
    isn't reconnected at startup; a later start that finds it in the list clears the error.
- [x] **T34** (AC-13) A session opened during the startup check is never taken for an orphan
  - Found by: the `/spec-check` review (B4). `reconcile` notes the known sessions before it awaits
    the sign-in and the list (`reattach.ts`). A session opened in that window whose VM is in the
    list becomes an orphan too. Its tab then says it isn't from this computer, and closing it
    deletes the VM without checking for unsaved work.
  - Tests first: `tests/integration/reattach.test.ts`: with the fake's list held until a new
    session's VM exists, the new session is a normal session, not an orphan, and closing it checks
    for unsaved work.
  - Files: `src/core/sessions/reattach.ts`; `src/core/providers/fake/fake-provider.ts` if the test
    needs a way to hold the list.
- [x] **T35** (AC-10) The close dialog shows the wip push while it runs
  - Found by: the `/spec-check` review (B5). `chooseClose` (`src/core/sessions/close.ts`) clears the
    unsaved work before the push, and the dialog is driven by it, so the dialog closes at once.
    Its "Pushing to GitHub…" line never shows, and the tab sits in "closing" without progress while
    the push runs.
  - Behavior: after "Push to a wip branch", the dialog stays open with "Pushing to GitHub…" and its
    buttons disabled until the push ends. On success the tab closes; on failure the dialog closes
    and the tab shows the error, as now (AC-10).
  - Tests first: `tests/integration/close-session.test.ts`: while the push runs, the session's
    summary still carries the work and says it's pushing; `tests/e2e/session.spec.ts`: with a slow
    push, the dialog shows "Pushing to GitHub…" and then the tab closes.
  - Files: `src/core/sessions/close.ts`, `src/core/sessions/session-manager.ts`,
    `src/shared/ipc.ts` (the summary, if it needs a field), `src/renderer/dialogs/CloseDialog.tsx`,
    `src/renderer/App.tsx`; the fake VM if the test needs a slow push.
  - Note: a session summary now carries `pushing` (`src/shared/ipc.ts`, `types.ts`), and another
    choice is refused while it's set. The fake provider's `hold("push-wip")` holds the VM's
    `git push` until the test lets it go; `shutdown` lets go of any hold left. `App.tsx` needed no
    change: `SessionTab.tsx` shows the dialog and now says "Pushing its work". The integration
    test failed before the change; the end-to-end test was first run after it.
- [x] **T36** (AC-17) The quit question counts every VM that keeps billing
  - Found by: the `/spec-check` review (B7). `quitCount` (`src/main/quit.ts`) leaves out orphan tabs
    and failed sessions whose cleanup failed, though their VMs keep billing. With only those, the
    app quits without asking.
  - Behavior: failed sessions whose cleanup failed count with the starting and deleting ones (the
    next start deletes their VMs). Orphans get their own sentence: their VMs keep costing money
    until their tabs are closed.
  - Tests first: `src/main/quit.test.ts` (update T29's "not orphans or failed ones" with an
    `Updated:` comment); `tests/e2e/quit.spec.ts`: quitting with only an orphan tab asks, and names
    it.
  - Files: `src/main/quit.ts`, `src/renderer/dialogs/QuitDialog.tsx`, `src/shared/ipc.ts` (the
    `app:quitRequested` payload), `src/main/index.ts`; `src/core/sessions/session-manager.ts` if a
    summary must say that a failed session's cleanup failed.
  - Note: a summary now carries `leftover` (a failed session whose key, and so its VM, is still
    there), and the payload names the running orphan tabs. `index.ts` needed no change. The fake
    provider keeps `lastPrepared`, so the end-to-end test seeds this installation's orphan; that
    test was first run after the change. `failed-start.test.ts` checks `leftover` both ways.

## From the live run (2026-12-13)

- [x] **T37** (AC-4, AC-5) A new session opens on Claude Code, not its folder-trust prompt
  - Found by: the live Azure test. Claude Code asks "Do you trust this folder?" the first time it
    starts in the cloned repo. `configureClaude` (`src/agent/claude.ts`) skips the first-run
    screens (`hasCompletedOnboarding` in `~/.claude.json`) but not this prompt, so every new tab
    opens on it. Choosing "No, exit" ends Claude Code. The app takes that as a close (AC-9) and,
    with no unsaved work, deletes the session.
  - Behavior (decided by the Developer, 2026-12-13): `configure-claude` marks only the session's
    repo folder (`repoDir`) as trusted in `~/.claude.json`
    (`projects["<repo folder>"].hasTrustDialogAccepted: true`). It keeps every other key, and every
    other project's entry, as they were. No other folder is trusted.
  - Security: the repo's own `.claude` settings, hooks and MCP servers then run without Claude
    Code's warning. That stays inside the current model: the repo is untrusted, anything running in
    a session can already read its tokens, and the VM is the boundary. `docs/design.md`
    ("Security") gets a line saying so.
  - Tests first: `src/agent/claude.test.ts`: after `configure-claude`, `~/.claude.json` marks the
    repo's folder trusted and keeps `hasCompletedOnboarding`, other keys and other projects'
    entries; no other folder is marked. The next live run (T38) checks that Claude Code opens
    without the prompt.
  - Files: `src/agent/claude.ts`, `src/agent/claude.test.ts`, `docs/design.md`.
  - Note: an existing entry for the repo folder keeps its other keys. Whether Claude Code skips the
    prompt on a real VM is for the next live run (T38).
- [x] **T38** (AC-5, AC-16) The live test reads the terminal as Claude Code draws it
  - Found by: the live Azure test. `plainText` (`tests/live/helpers.ts`) strips escape sequences,
    but Claude Code draws some spaces as cursor moves (`ESC[nC`). So "Claude Code" read as
    "ClaudeCode", and the AC-5 test's first wait could never match. The test also typed into a
    prompt it didn't expect, which ended Claude Code and failed three more tests.
  - Behavior:
    - `plainText` turns a cursor-forward move into that many spaces, then strips the other escape
      sequences. No new dependency.
    - Before it types, the AC-5 test fails at once, with the screen, if Claude Code shows its
      folder-trust prompt. An unexpected prompt then fails one test instead of four.
  - Tests first: `tests/live/screen.test.ts` (no cloud; runs first in `pnpm test:live`, and alone
    with `node scripts/vitest-electron.mjs run --config vitest.live.config.ts tests/live/screen.test.ts`):
    a cursor-forward move becomes spaces; other sequences are dropped. Then, when the Developer
    asks, `pnpm test:live` again.
  - Files: `tests/live/helpers.ts`, `tests/live/screen.test.ts`, `tests/live/azure-session.test.ts`.
  - Note: `expectNoQuestion` checks for the trust prompt and for any "Enter to confirm" question,
    before the AC-5 test types and before the AC-16 test does. An unexpected question then fails
    those two tests, but no keys answer it, so the session survives for the AC-14 and AC-11 tests.
    Without the `CCC_LIVE_*` variables, the live config runs the 4 screen tests and skips the 11
    Azure ones.

## From /spec-check (2026-12-14)

- [x] **T39** (AC-11, AC-12) A sign-in that can't see a session's subscription never makes the app
  forget it
  - Found by: the third `/spec-check` (C1 in `check.md`). `isNotFound`
    (`src/core/providers/azure/clients.ts`) treats every 404 as "not found", whatever its error
    code. Azure answers 404 `SubscriptionNotFound` for a subscription the caller can't see. Then
    `listSessionVms` returns `[]`, `getSessionVm` returns `undefined`, and `deleteSessionVm`
    "succeeds" without deleting anything. So after an `az login` as an account that can't see a
    session's subscription, the startup check forgets the session and deletes its key, and closing
    its tab reports it deleted, while its VM keeps billing.
  - Behavior (decided by the Developer, 2026-12-14):
    - A 404 whose code is `SubscriptionNotFound` is never "not found" in the Azure provider. Every
      call that ignores "not found" (list, get, each delete, the leftover search) fails with it
      instead, with a message that names the subscription and says to run `az login` as an account
      that can use it.
    - The session layer already keeps a session when the provider fails: the startup check keeps
      it, with its key and the error (`COULDNT_CHECK`), and a failed close keeps it, with the error,
      and retries the delete later (AC-11).
    - A 404 with any other code (`ResourceNotFound`, `ResourceGroupNotFound`) still means gone.
  - Tests first:
    - `src/core/providers/azure/cleanup.test.ts`: `deleteSessionVm` rejects on a 404
      `SubscriptionNotFound` from any delete or from the leftover search, and still ignores a 404
      `ResourceNotFound`.
    - `src/core/providers/azure/sessions.test.ts`: `listSessionVms` rejects on a 404
      `SubscriptionNotFound`, and still returns `[]` for a 404 `ResourceGroupNotFound`.
    - `src/core/providers/azure/vm.test.ts` (or the clients' test): `getSessionVm` rejects on a 404
      `SubscriptionNotFound`, and still returns `undefined` for a 404 `ResourceNotFound`.
    - `tests/integration/reattach.test.ts` and `close-session.test.ts`: with the fake provider made
      unable to see the subscription, the startup check keeps the session and its key with the
      error, and closing it keeps the session with the error; once the subscription is visible
      again, the session reattaches or the close finishes. These guard the session layer and may
      pass before the change; the Azure tests above are the ones that must fail first.
  - Files: `src/core/providers/azure/clients.ts`, `cleanup.ts`, `sessions.ts`, their tests, the fake
    provider (`src/core/providers/fake/fake-provider.ts`: a way to hide the subscription),
    `tests/integration/reattach.test.ts`, `tests/integration/close-session.test.ts`.
  - Then, when the Developer asks: `pnpm test:live` (decided 2026-12-14: after T39, as part of the
    next `/spec-check`).
  - Note: `inSubscription` (`clients.ts`) turns a 404 `SubscriptionNotFound` into "Your Azure
    sign-in can't see subscription <id>. Run `az login` as an account that can use it." The list,
    get, start and delete go through it, and `isNotFound` no longer matches that code anywhere,
    the network's `getVnet` included. The four Azure tests failed first (the list gave `[]`, the
    delete resolved, the get threw the raw code, `isNotFound` was true). The fake provider's
    `hiddenSubscriptions` fails its get, list, start and delete in the same way; the two
    integration tests with it passed before the change, as expected, and guard the session layer.
    New test file: `src/core/providers/azure/clients.test.ts`.

## From the fourth /spec-check (2026-12-14)

- [x] **T40** (AC-11) A transcript that can't be saved never leaves a session with no way to close
  - Found by: the fourth `/spec-check` (D1 in `check.md`). `finishClose` (`close.ts`) keeps the VM
    when the transcript can't be saved and asks the Developer to close again, but closing again,
    Discard and Push all save the transcript first, and "Delete without saving" is offered only
    when the VM can't be reached. A transcripts folder over its 1 GB limit, a full disk or a folder
    the app can't write leaves the VM running with no way out in the app; while the app is open,
    the VM never counts as idle.
  - Behavior (decided by the Developer, 2026-12-14; a spec change, under `## Changes`):
    - After a close fails to save the transcript, the session stays running with the error, and its
      tab offers "Delete without saving" as well as closing again, which tries the save again.
    - "Delete without saving" asks first: it says the transcript can't be saved, and why, then
      deletes the VM and everything created for the session, without a transcript. It reuses the
      existing dialog and IPC channel; `deleteWithoutSaving` accepts a session in this state as it
      does one whose VM can't be reached.
    - A close that then saves the transcript clears the offer.
  - Tests first:
    - `tests/integration/close-session.test.ts`: with the transcripts folder unwritable (a file
      where the folder should be), closing keeps the session running with the error and offers
      Delete without saving; Delete without saving then deletes everything, with no transcript;
      once the folder is writable, closing again saves the transcript and deletes the VM.
    - `tests/e2e/session.spec.ts`: a tab whose transcript can't be saved shows the error and
      "Delete without saving", which asks first, then closes the tab.
  - Files: `src/core/sessions/close.ts`, `session-manager.ts`, `types.ts`, `src/shared/ipc.ts`,
    `src/renderer/tabs/SessionTab.tsx`, `src/renderer/App.tsx` and the Delete-without-saving dialog
    (its wording takes the reason), the tests above, and fixtures in `src/renderer/tabs/tabs.test.ts`.
  - Note: the session summary has `saveFailed`, kept in memory only, with no change to stored data.
    A new close clears it, since it checks the work again. Delete without saving checks the work
    once more first, when the VM can be reached. If there is unsaved work again, it refuses with
    "The session has unsaved work again", and a test covers that (AC-9). The tab's error banner gets
    the button, and the existing dialog takes a reason: its title is "Can't save <name>'s
    transcript" and its text changes with it. The three integration tests failed first (no
    `saveFailed`). The end-to-end test failed first at the missing button. The quit test's fixture
    gained the field.
- [x] **T41** (AC-14, AC-17) A VM shut down but still allocated is never shown as no longer billed
  - Found by: the fourth `/spec-check` (D2 in `check.md`). Azure's `PowerState/stopped` is a VM
    whose OS shut down (`sudo poweroff` in the session) or that `az vm stop` stopped: it is still
    allocated, and Azure bills its compute in full. `powerState` (`azure/vm.ts`) maps it to
    `stopped`, like a deallocated VM, so the app shows the session as Stopped and says Azure no
    longer bills it. Its idle check runs on the VM, which is off, so nothing deallocates it.
  - Behavior (decided by the Developer, 2026-12-14: say it's still billed, no new Azure right):
    - A new power state, `off`, for a VM that is stopped but still allocated. Azure's
      `PowerState/stopped` maps to it; `PowerState/deallocated` stays `stopped`.
    - The session still shows as Stopped, with Resume and Close session, but its tab says the VM
      was shut down and is still allocated, so Azure still bills for its compute until it's
      resumed or closed. A deallocated VM keeps today's text.
    - The quit question counts such a session among those that keep costing money.
  - Tests first:
    - `src/core/providers/azure/vm.test.ts`: `PowerState/stopped` maps to `off`, and
      `PowerState/deallocated` to `stopped` (the existing mapping test, updated).
    - The fake provider can stop a VM without deallocating it.
    - `tests/integration/stopped.test.ts`: a VM shut down but still allocated shows as stopped and
      still billed, at startup and when an attach finds it off; Resume starts it again.
    - `src/main/quit.test.ts`: such a session counts as costing money.
    - `tests/e2e/stopped.spec.ts`: its tab says Azure still bills it, with Resume and Close session.
  - Files: `src/core/providers/provider.ts`, `azure/vm.ts`, `fake/fake-provider.ts` (and the
    remote fake for the end-to-end tests), `src/core/sessions/resume.ts`, `session-manager.ts`,
    `reattach.ts`, `types.ts`, `src/shared/ipc.ts`, `src/renderer/tabs/StoppedView.tsx`,
    `src/main/quit.ts`, the tests above, and fixtures in `src/renderer/tabs/tabs.test.ts`.
  - Then, when the Developer asks: `pnpm test:live` (decided 2026-12-14: after T40 and T41, as part
    of the next `/spec-check`).
  - Note: Azure's `PowerState/stopping` maps to `off` as well as `PowerState/stopped`.
    Stopping without deallocating always ends allocated, and deallocating is its own state
    (`PowerState/deallocating`, still `stopping`). Without that, the app checks a VM whose
    connection just dropped while it is still stopping, records "no longer billed", and never looks
    again. The integration test that does this failed until the mapping changed. The fake cloud's
    `stopVm(id, { deallocate: false })` goes straight to `off`. The flag (`stillBilled`) is kept
    in memory only, with no change to stored data. The startup check and a failed attach set it
    from the VM's power state, and starting the VM clears it. An orphan tab whose VM is `off`
    counts in the quit question too.

    The unit tests (the mapping, the quit count) and the integration tests failed first. The
    end-to-end test was first run after the change: without it, the tab says "no longer bills".
    The quit test's expected counts gained `allocated: 0`, with an Updated comment.

- [x] **T42** The end-to-end helper that opens a session returns the new tab, never the one before
  - Found by: `pnpm test:all` after T40 and T41. The reopen test ("quitting and starting again
    reopens every running session") failed once under the full suite's load and passed 3 times
    out of 3 alone. `newSession` (`tests/e2e/helpers.ts`) reads the selected tab once the dialog
    closes. When the new tab isn't selected yet, it gets the previous tab, whose name matches the
    same pattern, so the test expected two tabs with the same name. Test-only; decided by the
    Developer, 2026-12-14.
  - Behavior: `newSession` notes the tabs before opening and waits for a selected tab that wasn't
    there before. It returns a locator for that tab by its ID, not "the selected tab".
  - Tests: the end-to-end suite, with the reopen test repeated, then `pnpm test:all`.
  - Files: `tests/e2e/helpers.ts`.
  - Note: the race was never caught failing on demand, only once under the full suite's load, so
    no test can be shown to fail first. Afterwards `pnpm test:all` passed (28 end to end). The two
    tests that open more than one tab ("reopens every running session", "the shortcuts open a
    session…") passed 4 times each.

## From the fifth /spec-check (2026-12-14)

- [x] **T43** (AC-11, AC-14) Closing a session whose VM stopped while the app wasn't connected starts
  it to check the work
  - Found by: the fifth `/spec-check`'s live run, whose AC-11 close failed, and its review (E1 in
    `check.md`). A running session's close connects first (`beginClose`, `close.ts`). When that
    fails, it offers "Delete without saving" without asking the provider for the VM's power state.
    A tab whose attach or reconnect failed holds no connection, so its VM can stop itself while
    the app is open, and the app still shows it as running. The live run's second session did
    exactly that: its connect timed out, and the app offered to delete work it could have checked.
  - Behavior (decided by the Developer, 2026-12-14):
    - When closing a running session can't connect, the app asks the provider for the VM's power
      state before offering "Delete without saving".
    - A VM that is stopped, stopping or off: the session is marked Stopped (still billed when off,
      T41), and the close goes on as for a stopped session. It starts the VM, checks for unsaved
      work, then saves and deletes, or shows the unsaved-work dialog.
    - A VM that no longer exists: the close deletes what the session left and forgets it, as the
      startup check does (T33). A subscription the sign-in can't see is an error, never "gone"
      (T39).
    - A VM that runs, or a power-state check that fails: as today, "Can't reach" with "Delete
      without saving".
  - Tests first:
    - `tests/integration/close-session.test.ts` (or `stopped.test.ts`): a running session with
      no connection whose VM the fake cloud deallocates. Closing it starts the VM, finds nothing
      unsaved, saves the transcript and deletes everything. With unsaved work, it returns the work
      for the dialog. A VM shut down but still allocated goes the same way. A VM deleted outside
      the app is cleaned up and forgotten. The existing tests keep "Can't reach" for a running VM
      that can't be reached.
    - `tests/live/azure-session.test.ts` already covers it: its AC-11 test closes a session whose
      VM deallocated itself.
  - Files: `src/core/sessions/close.ts`, and the tests above.
  - Note: the check lives in `close.ts` (`stoppedOrGone`), not shared with `checkStopped` in
    `session-manager.ts`: it needs only what `SessionContext` already offers, and it deletes in
    the gone case where `checkStopped` throws. It runs only after the connect has failed, so the
    Developer still waits up to 60 seconds first (the existing follow-up). A failed power-state
    check keeps "Can't reach". The four integration tests failed first: each close returned
    `unreachable`, as in the live run. The VM shut down but still allocated is one case of an
    `it.each`.
- [x] **T44** (AC-9, AC-11) A check for unsaved work that keeps failing still leaves a way to close
  - Found by: the fifth `/spec-check` review (E2 in `check.md`). `beginClose` (`close.ts`) checks
    twice, then puts the session back to running with "couldn't check for unsaved work", and
    "Delete without saving" needs a VM the app can't reach or a transcript it couldn't save. So
    when `git status` keeps failing in the repo (its folder deleted, or `.git` damaged), every
    close ends the same way.
  - Behavior (decided by the Developer, 2026-12-14; a spec change, under `## Changes`):
    - When the check fails again on a new connection, the session stays running with the error,
      and its tab offers "Delete without saving" as well as closing again, as after a failed
      transcript save (T40).
    - "Delete without saving" asks first: it says the app couldn't check the session for unsaved
      work, and why. It then saves the transcript as any close does, and deletes the VM and
      everything created for the session. A transcript that can't be saved then goes as in T40.
    - A new close clears the offer, since it checks the work again.
  - Tests first:
    - `tests/integration/close-session.test.ts`: with the repo broken on the fake VM, closing
      keeps the session running with the error and offers Delete without saving. Delete without
      saving saves the transcript and deletes everything. Once the repo works again, closing
      checks the work as before.
    - `tests/e2e/session.spec.ts`: the tab shows the error and "Delete without saving", and the
      dialog says the work couldn't be checked, with Cancel focused. Deleting closes the tab.
  - Files: `src/core/sessions/close.ts`, `session-manager.ts`, `types.ts`, `src/shared/ipc.ts`,
    `src/renderer/dialogs/CloseDialog.tsx` (a third reason), `SessionTab.tsx`, `App.tsx`, the
    tests above, and fixtures in `src/main/quit.test.ts` and `src/renderer/tabs/tabs.test.ts`.
  - Then, when the Developer asks: `pnpm test:live` (decided 2026-12-14: after T43 and T44, as part
    of the next `/spec-check`).
  - Note: the session summary has `checkFailed`, kept in memory only like `saveFailed`, with no
    change to stored data. A new close clears it. Closing still rejects with the error, as before,
    and the tab's banner now offers "Delete without saving" with it. The dialog's third reason
    has the title "Can't check <name> for unsaved work", and says the repo can be repaired from
    the session's terminal. Delete without saving checks the work once more first, as after a
    failed save (T40): if the check now works and finds unsaved work, it refuses. Otherwise the
    session goes to `closing` and the usual close runs: the transcript is saved, then everything
    is deleted, and a transcript that can't be saved goes as in T40. The tests break the repo by
    replacing `.git` with a file pointing at a folder that doesn't exist, so git fails instead of
    looking in a parent folder. The three integration tests failed first (no `checkFailed`, and
    the delete refused). The end-to-end test was first run after the change, then failed with the
    banner's button taken out. The quit and tab fixtures gained the field, with Updated comments.

## From the sixth /spec-check (2026-12-14)

- [x] **T45** (AC-10, AC-11) A dismissed error shows again when it happens again, and "Delete
  without saving" stays reachable
  - Found by: the sixth `/spec-check` review (F1 in `check.md`). `SessionTab.tsx` hides the error
    equal to `dismissed`; Dismiss and Reconnect set it to the error's text, and nothing clears it.
    "Delete without saving" after a failed transcript save or work check is a button in that
    banner. So after a Reconnect, a close that fails again with the same text shows nothing: no
    error and no way to delete, while the VM bills. A push that fails twice the same way is hidden
    too (AC-10: "the error is shown").
  - Behavior (decided by the Developer, 2026-12-14):
    - Dismiss and Reconnect hide only that occurrence of the error. The same error happening again
      shows again. Key the dismissal to the occurrence (for example a counter or time on the
      session summary, kept in memory only), not the text.
    - While the session's transcript save or work check has failed (`saveFailed`, `checkFailed`),
      the tab offers "Delete without saving" even after the banner is dismissed.
  - Tests first:
    - `tests/e2e/session.spec.ts`: a session whose transcript can't be saved. Dismiss the banner,
      then close again: the error and "Delete without saving" show again. The same after
      Reconnect. A push rejected twice with the same error shows the error both times.
    - A renderer unit test for the dismissal, if it's cheaper than end to end.
  - Files: `src/renderer/tabs/SessionTab.tsx`, and if the summary gains a field,
    `src/core/sessions/session-manager.ts`, `types.ts`, `src/shared/ipc.ts` and the fixtures that
    build summaries; the tests above.
- [x] **T46** (AC-10, AC-14) A wip push after the app starts a stopped VM has the GitHub token
  - Found by: the sixth `/spec-check` review (F2 in `check.md`). Closing a stopped session, or one
    whose VM stopped itself (T43), starts the VM with `startVm` (`resume.ts`), which doesn't write
    the secrets. A stop empties `/run/ccc`, a tmpfs, and `push-wip` reads `GH_TOKEN` only from
    there (`src/agent/repo.ts`), so "Push to a wip branch" fails and the VM is kept.
  - Behavior (decided by the Developer, 2026-12-14): before a wip push, the app writes the
    session's secrets to the VM again (`writeSecrets`, as `ensureClaude` does), over stdin into
    `/run/ccc` as today. That also covers a VM that rebooted.
  - Tests first:
    - The fake VM refuses a wip push without the token in `/run/ccc`, as GitHub does, so the new
      test fails first. The existing push tests keep passing: a running session's secrets are
      written when it starts.
    - `tests/integration/stopped.test.ts` (or `close-session.test.ts`): a stopped session with
      unsaved work. Close, then Push to a wip branch pushes `wip/<session name>` and deletes
      everything.
  - Files: `src/core/sessions/close.ts`, the fake VM or fake GitHub in `src/core/providers/fake`,
    and the tests above.
- [x] **T47** (AC-9) After a failed transcript save, "Delete without saving" keeps the session when
  it can't reach the VM to check again
  - Found by: the sixth `/spec-check` review (F3 in `check.md`). The dialog says "If it has unsaved
    work again, the app asks about that first", but `checkWorkAgain` (`close.ts`) treats a failed
    connect as nothing to check, and the delete goes ahead. Claude Code keeps working while the VM
    is kept, so work made after the failed save can be deleted unasked.
  - Behavior (decided by the Developer, 2026-12-14): when the transcript save failed and the VM
    can't be reached to check again, "Delete without saving" deletes nothing. The session stays
    running with an error that says the VM can't be reached to check for unsaved work, and to
    close the tab to try again. That close then goes as for any running session the app can't
    reach (T43): a stopped VM is started and checked; a running one that can't be reached gets
    "Can't reach", whose "Delete without saving" says the work can't be checked. The check-failed
    path (T44) already needs the VM, for its transcript.
  - Tests first: `tests/integration/close-session.test.ts`: a session whose transcript can't be
    saved, then its VM stops answering SSH. Delete without saving refuses with that error, and the
    VM and the session are kept. Once the VM answers again, it works as before (T40).
  - Files: `src/core/sessions/close.ts`, and the test above.
  - Note: a check that fails because the connection dropped mid-check counts as not reached; only
    the agent's own error (a broken repo, T44) counts as reached.
- [x] **T48** (AC-11) The live close test waits for Azure's resource list to catch up
  - Found by: the sixth `/spec-check`'s live run (F4 in `check.md`). The AC-11 test read Azure's
    list of what's tagged with the session once, right after the close. The app had deleted
    everything (Azure's activity log), but the list still showed the public IP, so the test failed
    before it closed the session whose VM had stopped itself (T43).
  - Behavior (decided by the Developer, 2026-12-14): the test polls for nothing tagged with the
    session, and for no role assignment, for up to 5 minutes, instead of reading each once.
  - Tests: the live test itself. Without the `CCC_LIVE_*` variables its Azure tests skip; the type
    check and ESLint cover the change.
  - Files: `tests/live/azure-session.test.ts`.
  - Note: the close test's time limit grew from 45 to 55 minutes, for the two 5-minute polls.
  - Then, when the Developer asks: `pnpm test:live` (decided 2026-12-14: after T45 to T48, as part
    of the next `/spec-check`).
- [x] **T49** (Non-functional requirements, "Security and abuse") Settings recommends an API key
  with a spend limit
  - Found by: the seventh `/spec-check` review (G1 in `check.md`). The spec says "Settings
    recommends a GitHub token limited to chosen repos and an API key with a spend limit". The
    token's hint does; the API key's hint only said "Claude Code in each session uses it."
  - Added at the seventh check, while the Developer was away: they asked to finish building and
    checking this spec (2026-12-16), and the fix is the spec's own wording.
  - Tests first: `tests/e2e/settings.spec.ts` "Settings recommends a narrow GitHub token and an API
    key with a spend limit" (the fields' accessible descriptions).
  - Behavior: the API key's hint adds "A key in a workspace with a spend limit is best: anything
    running in a session can read it.", as the README says.
  - Files: `src/renderer/settings/SettingsDialog.tsx`, and the test above.
- [x] **T50** (AC-14) An interrupted or failed turn lets an idle VM stop
  - Found by: the seventh `/spec-check` review (G2 in `check.md`). The idle check counts Claude
    Code as working from its UserPromptSubmit hook until its Stop hook. Claude Code's hooks
    reference says Stop "does not run if the stoppage occurred due to a user interrupt", and that
    API errors run StopFailure instead. So after the Developer presses Esc, or a turn ends on an
    API error, Claude Code waits for input but the idle check thinks it's working, and the VM
    never stops.
  - Added at the seventh check, while the Developer was away, as for T49: the fix uses the hooks
    the design already relies on.
  - Tests first: `src/agent/claude.test.ts` "tells the idle check Claude Code is waiting after an
    interrupted or failed turn".
  - Behavior: `configure-claude` also adds Claude Code's Interrupt and StopFailure hooks, which run
    `ccc-agent hook stop`, as Stop does. (Interrupt needs Claude Code 2.1.335 or later; setup
    installs the latest.)
  - Files: `src/agent/claude.ts`, `src/agent/idle.ts` (comments), and the test above.
  - Note: a turn waiting at a permission prompt still counts as working, so a VM left on one doesn't
    stop. Left for the Developer (a follow-up in `check.md`).

## Not part of this spec

<!-- /spec-build lists here any files that already had uncommitted changes when the build
started, so /spec-check leaves them out of the review and the commit. -->
- `specs/0002-claude-subscription-sign-in/`: the next spec, written and planned while this one was
  building (2026-12-16). Its own build commits it.
