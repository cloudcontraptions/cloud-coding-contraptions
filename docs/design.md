# Design

Cloud Coding Contraptions is a desktop app for Windows, macOS and Linux. Each tab is a Claude Code session running on its own new virtual machine in Azure, AWS or Google Cloud. Closing the tab saves the work and deletes the machine.

This document is the project-wide design: the principles, the stack and the architecture that every spec builds on. A spec says *what and why* (`specs/NNNN-*/spec.md`); its plan says *how* for that change (`plan.md`). When a plan changes something here, it updates this document in the same pull request.

## Principles

- **No server.** The app runs on the user's computer and talks straight to their own cloud accounts. There is nothing to host, and the project never sees anyone's code, tokens or data.
- **The user's own sign-ins.** The app uses the cloud CLIs' existing sign-ins (`az login`, `aws sso login`, `gcloud auth application-default login`). It stores no cloud credentials of its own.
- **One machine per session.** Sessions share nothing unless the user opts in (a build cache, later). A session that goes wrong can't reach another one or the user's computer.
- **Never lose work silently.** A machine is deleted only after its changes are pushed or the user chooses to discard them.
- **Sessions outlive the app.** Quitting or crashing the app never stops a machine. When the app starts, it finds its running machines and reopens their tabs.
- **Least privilege.** The repo publishes a minimal role for each cloud, so nobody runs the app with Owner rights. Each machine's own identity gets only what its session needs.
- **The same on every OS.** One code path. Platform differences live behind a small interface and are tested on all three systems in CI.

## Stack

| Concern | Choice | Why |
|---|---|---|
| Desktop shell | Electron | Ships its own Chromium, so the terminal renders and performs the same on Windows, macOS and Linux. Tauri uses each OS's web view, and Linux's (WebKitGTK) is the weak one for a terminal-heavy UI. |
| Language | TypeScript, strict | The only language with official SDKs from all four vendors the app talks to: Anthropic, Microsoft, AWS and Google. |
| UI | React | |
| Terminal | xterm.js, with its WebGL renderer and fit add-on | The terminal component VS Code uses. Claude Code's full-screen interface runs in it. |
| SSH | ssh2 | Pure JavaScript, the same on every OS, with no dependency on an installed OpenSSH. It also provides an SSH server, which the tests use. |
| Azure | `@azure/identity` (Azure CLI credential), `@azure/arm-compute`, `@azure/arm-network`, `@azure/arm-resources` | |
| AWS | AWS SDK for JavaScript v3: `@aws-sdk/client-ec2`, the credential providers | Later spec |
| Google Cloud | `@google-cloud/compute`, `google-auth-library` | Later spec |
| Claude API | `@anthropic-ai/sdk` | Automatic cloud choice, a later spec |
| Secrets on the computer | Electron `safeStorage` | Encrypts with the OS keychain: DPAPI on Windows, the Keychain on macOS, the Secret Service (GNOME Keyring or KWallet) on Linux. On Linux without a keyring it falls back to an unprotected key; the app detects that and refuses to store secrets until one is available. |
| Local data | SQLite (`better-sqlite3`) | Sessions, settings, cached prices and past resource use. Prebuilt for every OS. |
| Build | electron-vite, pnpm, Node 24 | |
| Tests | Vitest; Playwright for Electron | See "Testing" |
| Packaging and updates | electron-builder, electron-updater from GitHub Releases | Windows NSIS installer; macOS dmg for Apple silicon and Intel; Linux AppImage, deb and rpm. |
| Lint and format | ESLint, Prettier | |

## Architecture

```
┌──────────────── Electron app on the user's computer ────────────────┐
│ Renderer (React, xterm.js)    no Node access, strict CSP            │
│        │  typed IPC through the preload bridge (an allowlist)       │
│ Main process (Node)                                                 │
│   sessions   lifecycle and state machine, reattach, cleanup         │
│   providers  azure | aws | gcp, behind one interface                │
│   ssh        connections, terminals, file copy, command runs        │
│   secrets    safeStorage                                            │
│   store      SQLite                                                 │
│   selector   automatic cloud choice (later)                         │
└───────┬─────────────────────────────────────┬───────────────────────┘
        │ cloud SDKs, signed in with the      │ SSH, from the user's IP only,
        │ user's CLI sign-in                  │ host key known in advance
        ▼                                     ▼
  Cloud control plane ──── creates ────▶ Session VM (Ubuntu 24.04)
  (Azure, AWS, Google)                    tmux ▸ claude, in the repo
```

The `core` code (sessions, providers, ssh, secrets interface, store, selector) has no Electron imports, so it runs under Vitest and, later, in a command-line tool. The main process wires it to Electron.

### Providers

Each cloud implements one interface. Only the provider knows its cloud's resources and quirks.

```ts
interface CloudProvider {
  readonly id: "azure" | "aws" | "gcp";
  checkSignIn(): Promise<SignInStatus>;
  listRegions(): Promise<Region[]>;
  listSizes(region: string): Promise<VmSize[]>;
  prepareAccount(settings: AccountSettings): Promise<void>; // network, firewall, roles: once per region
  allowSshFrom(ip: string): Promise<void>;
  createSessionVm(spec: SessionVmSpec): Promise<SessionVm>; // tagged with the session ID
  getSessionVm(id: string): Promise<SessionVm | undefined>;
  listSessionVms(): Promise<SessionVm[]>; // by tag: reattach and cleanup
  deleteSessionVm(id: string): Promise<void>; // the VM and everything created for it
}
```

A session VM is tagged with the session's ID and the signed-in user's identity, so two people sharing a subscription see only their own sessions.

On Azure, each region gets a resource group holding a virtual network, a network security group and its SSH rule. The security group also denies traffic between session VMs. Azure allows it by default inside a virtual network, and sessions must not reach each other. Each VM gets a NIC, a public IP and an OS disk set to be deleted with it. AWS (a security group) and Google Cloud (a firewall rule with a target tag) follow the same shape.

### Session lifecycle

```
            open tab
               │
               ▼
 creating ──▶ preparing ──▶ running ◀──▶ detached (app closed or crashed)
    │            │            │   │
    ▼            ▼            │   └─ idle limit ─▶ stopped ── resume ─▶ running
  failed ◀───────┘            │                       │
    │                         ▼                       ▼
    └── delete ◀────── closing: save work ─────▶ deleted
```

1. **Creating.** The app generates the session's SSH key pair and an SSH host key, then creates the VM. Cloud-init user-data carries only the public key, the host key and the setup steps. It never carries a token: every process on the VM can read user-data, and the cloud keeps a copy.
2. **Preparing.** The app connects over SSH, verifying the host key it generated, so the first connection can't be intercepted. It writes the session's tokens to memory-only storage on the VM (a tmpfs file, mode 600), clones the repo, and starts `claude` in a tmux session. The tab shows progress for each step.
3. **Running.** The tab is an xterm.js terminal attached to the tmux session over SSH. Disconnecting never stops Claude Code.
4. **Closing.** When the tab closes or Claude Code exits, the app lists uncommitted and unpushed work. It pushes it to a `wip/` branch or discards it, as the user chooses. Then it copies the Claude Code transcript to the computer, and deletes the VM.
5. **Detached and stopped.** A VM with no client connected for the idle limit stops itself, keeping its disk, and costs no compute while stopped. AWS and Google Cloud stop a VM when its OS shuts down. On Azure an OS shutdown leaves the VM allocated and billed, so the VM's managed identity has a role, scoped to that VM only, that lets it deallocate itself.

Every VM uses the same paths, so a saved transcript can resume on a new VM in any cloud: the repo is at `/home/dev/work/<owner>/<repo>`.

### Credentials

| For | Kept on the computer | Given to the VM |
|---|---|---|
| The cloud control plane | Nothing: the cloud CLI's own sign-in | Nothing |
| Claude Code | One of three options: an Anthropic API key; the user's cloud's own Claude, through Claude Code's Bedrock, Vertex AI or Microsoft Foundry mode, signed in by the VM's identity; or a claude.ai token (open question below) | A key or token goes into the tmpfs file. With the cloud's own Claude, nothing: the VM's identity signs in. |
| GitHub | A fine-grained personal access token, or the user's GitHub CLI sign-in | The token, in the tmpfs file. git uses it through `gh auth setup-git`. |
| Cloud access from inside a session | Nothing | The VM's own identity (Azure managed identity, AWS instance role, Google service account), with only the roles the user grants |

Anything running in a session can read that session's tokens: a repo can carry a prompt injection. So the app recommends narrow tokens: a GitHub token limited to the repos the user works on, and a Claude API key in a workspace with a spend limit.

**Open question.** Anthropic doesn't let third-party apps offer claude.ai sign-in without approval. Until that's settled with Anthropic, the app doesn't ship a claude.ai option. Users can still set any environment variable for their sessions themselves.

### Automatic cloud choice (later spec)

- **The facts come from code.** For each connected cloud: prices for comparable sizes from the cloud's price API (Azure Retail Prices, the AWS Price List API, the Google Cloud Billing Catalog), cached daily. Also free quota per region, image availability, typical start time, and where the repo's own cloud resources are. A session that deploys to Azure works best on Azure, where its identity can reach them. Then the user's preferences: a preferred cloud, credits to use up first, a monthly budget. And how much CPU and memory past sessions on this repo used.
- **Claude makes the call.** It gets the candidates, the repo and the task, and returns a choice and a one-line reason as structured output (`output_config.format`). Model: `claude-opus-5-5` at low effort, about a cent per choice. The app checks that the choice is one of the candidates.
- **There's always a fallback.** Without Claude API credentials, or if the call fails, the app picks the cheapest candidate that fits.

### Images (later spec)

Until then a session VM starts from stock Ubuntu 24.04 and installs its tools at first boot: about 4 minutes on 16 vCPUs. The images spec has the app build an image in each user's own account. It starts a stock VM, runs the setup script, and saves the result as an Azure Compute Gallery image, an AMI or a Google Cloud image. The setup script is the user's to customize; the repo ships a default. That brings a new tab down to 1 or 2 minutes. The app builds images with the same SDKs. It doesn't bundle Packer, whose Business Source License makes redistribution unclear.

The default setup script starts from the Cloud Contraptions dev VM's `setup.sh`: Docker, git, the GitHub CLI, Node, Python with uv, Rust, Claude Code, tmux, earlyoom and swap, with build jobs capped so one session can't freeze its VM.

## Security

- **Renderer:** context isolation on, Node integration off, sandboxed, a strict Content-Security-Policy, no remote content. IPC goes through a typed allowlist in the preload script.
- **Network:** SSH is the only inbound port, open only to the user's current public IP. The app updates the rule when the IP changes. Sign-in is by key only.
- **Host keys:** generated by the app and pinned, never trusted on first use.
- **Secrets:** `safeStorage` on the computer, memory-only storage on the VM, never in user-data, logs or the SQLite file.
- **Roles:** `roles/` holds a minimal Azure custom role, AWS IAM policy and Google custom role for the app's own actions.
- **Telemetry:** none.

## Testing

| Level | What | Tool |
|---|---|---|
| Unit | core logic: the session state machine, provider request building, parsing | Vitest |
| Integration | a whole session lifecycle against a fake provider and a real SSH server from ssh2, with no cloud | Vitest |
| End to end | the packaged app's windows and tabs, driven like a user | Playwright for Electron, on Windows, macOS and Linux in CI |
| Live cloud | a real VM in a real account, opt-in and never in pull-request CI | Vitest, run by hand or by a manual workflow, against a budget-capped test subscription |

## Release

- **Installers:** GitHub Actions builds them on Windows, macOS and Linux runners from a `v*` tag and publishes them to a GitHub Release. electron-updater updates installed apps from there.
- **Signing:** macOS builds are signed with an Apple Developer ID and notarized. Windows builds are signed with Azure Trusted Signing. Linux packages are unsigned.

## Roadmap

The order specs are expected to come in. Each one is written and approved before it's built.

1. **0001 Session tabs on Azure:** open, use, close and reattach sessions on Azure VMs, installing tools at first boot. It runs from source on all three OSes.
2. Installers, signing and updates: the first public release.
3. Prebuilt images on Azure.
4. Sessions on AWS.
5. Sessions on Google Cloud.
6. Automatic cloud choice, and the cost of each session in its tab.
7. Resume a closed session on a new VM.
8. A shared build cache (sccache in a storage bucket) and Docker images pulled ahead of time.

## Prior art

- **DevPod** (loft-sh/devpod, Go): an open-source, client-only alternative to Codespaces, with a desktop app that creates a workspace on any cloud. It's built around IDE workspaces, not agent sessions that delete themselves, and has had no commits since November 2025.
- **Sandcastle** (mattpocock/sandcastle, TypeScript): a library for running coding agents in sandboxes from code, not a desktop app.
