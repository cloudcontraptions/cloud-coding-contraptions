# Plan: NNNN <Title>

Spec: [spec.md](spec.md)

## Approach

<One paragraph: the shape of the solution and why this shape. Name the existing code it builds
on, or say there is none yet.>

## Fit with the design

<How this sits in `docs/design.md`: which principles, architecture parts and lifecycle steps it
uses. If it changes the design, say what changes in `docs/design.md` (updated in the same pull
request). "No change to the design" if none.>

## Reuse

- `<path>`: <what it already does that this plan uses>

## Modules

| Where | New or changed | Responsibility |
|---|---|---|
| `src/core/<area>/<file>.ts` | new | <...> |
| `src/main/<file>.ts` | changed | <wiring to Electron> |
| `src/renderer/<file>.tsx` | new | <the UI> |

- `src/core` has no Electron imports. Anything platform-specific goes behind a small interface.
- "No change" for a part this plan doesn't touch.

## IPC channels

Every channel is typed and on the preload allowlist. The renderer never gets Node access.

| Channel | Direction | Request | Response | Validation | Notes |
|---|---|---|---|---|---|
| `sessions:open` | renderer → main | `{ repo, cloud, region }` | `{ sessionId }` | <schema check in main> | <errors, progress events> |

"No change" if no channel changes.

## Data on the computer

- **SQLite:** <tables and columns, with a migration that runs at startup; what happens to
  existing data>
- **Secrets:** <what goes in `safeStorage`; nothing goes in SQLite or logs>
- **Settings and files:** <anything else kept on the computer, and where>

"No change" if nothing stored changes.

## Cloud resources

What the app creates in the Developer's own cloud account. The project deploys no infrastructure.

| Cloud | Resource | Created when | Tagged with | Deleted when |
|---|---|---|---|---|
| Azure | <resource group, VM, NIC, public IP, disk, rule> | <step> | session ID and signed-in identity | <step> |

- **Cleanup:** <what deletes each resource, what happens if the app crashes or the delete fails,
  and how a leftover is found by its tag and removed>
- **Cost:** <what runs and bills while a session is open, stopped or failed>
- **Roles:** <permissions the app or the VM's identity needs; changes to the minimal roles in
  `roles/`>

"None" if the spec creates no cloud resources.

## Security

<Checked against the security model in `docs/design.md`.>

- **Secrets:** <where each token lives on the computer and on the VM; never in user-data, logs or
  SQLite>
- **Host keys:** <generated and pinned; how the first connection is verified>
- **Firewall:** <SSH only, only from the Developer's IP; what happens when the IP changes>
- **Renderer isolation:** <context isolation, no Node integration, sandbox, CSP, the IPC
  allowlist; what the new channels can and can't do>
- **Untrusted input:** <a repo can carry a prompt injection; what a session can reach; input
  validation and limits>

## Windows, macOS and Linux

<What differs per OS: paths (`node:path`), the keychain behind `safeStorage` (and Linux without a
keyring), signing and packaging, terminal and key handling, the cloud CLIs' locations. The
interface that hides each difference, and the test on each OS. "Same on all three" if none.>

## Test strategy

| AC | Level | Test or command | What it proves |
|---|---|---|---|
| AC-1 | Unit | `src/core/<area>/<file>.test.ts` | <...> |
| AC-2 | Integration | `tests/integration/<name>.test.ts` (fake provider, ssh2 server) | <...> |
| AC-3 | End to end | `tests/e2e/<name>.spec.ts` (Windows, macOS, Linux) | <...> |
| AC-4 | Live cloud | `tests/live/<name>.test.ts` (opt-in) | <...> |
| AC-5 | Command check | `<command>` -> <expected output> | <...> |

Every acceptance criterion has at least one row. Tests carry the tag `Spec NNNN AC-n`. A criterion
only a real cloud can prove also has a lower-level row that proves the app asks for the right
thing.

## Release

<What must happen before or after the release that ships this: a cloud role change the Developer
must apply, a signing or packaging setting, a migration to watch, a manual check on an installed
build. A `v*` tag builds the installers and publishes the GitHub Release. "Nothing" if nothing.>

## Risks

- <Risk>: <mitigation>

## Deviations

<!-- Filled in by /spec-build when the build has to depart from this plan. -->

## Changes

<!-- Dated lines added after approval. -->
