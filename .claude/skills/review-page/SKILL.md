---
name: review-page
description: Publish a review page, a web page with diagrams that the user reads before approving, for a spec, a plan, a spec check, or any other plan or design for Cloud Coding Contraptions waiting for the user's approval. The spec skills load it at their gates. Load it yourself whenever you present a plan, a design or an architecture for approval.
---

# Review page

The user reviews specs and plans on a web page with diagrams, published with the claude-artifacts
MCP server's tools, and answers the gate's question in the terminal.

The page is a view of the Markdown, never a replacement for it:
- `spec.md`, `plan.md`, `tasks.md` and `check.md` stay the record.
- Approvals are recorded in the Markdown.
- When the page and the Markdown disagree, the Markdown wins and the page is rebuilt from it.

## When

| Moment | The page shows |
|---|---|
| `/spec-new`, gate 1 | the spec |
| `/spec-plan`, gate 2 | the spec, with the plan and tasks added |
| `/spec-check`, the verdict | the spec and the plan, with the check added |
| any other plan or design you ask the user to approve (a plan-mode plan, an architecture, a change to `docs/design.md`) | that plan |

- **One page per spec.** Republish the same page at each gate and after each revision. The user
  keeps one link, and the page's version history follows the spec.
  - The link lives in `spec.md`'s frontmatter as `review:` (`specs/README.md`).
  - A later session reads that page and republishes to it: it passes the page's `slug` and the
    live `base_version` (from `get_artifact`) to `publish_version`. It never makes a second page
    for the same spec.
- Publish the page **before** you ask the gate's question, and put the link in the same message.

## What goes on it

Lead with what the user has to decide, then what is settled, then the detail.

1. **Header:** the title, the step (Spec, Plan or Check) and the status, and the date.
2. **What you're approving:** two to four sentences, ending with the gate's question.
3. **Decisions**, when any are open. Number them, so the user can answer by number. Each has:
   - a "Recommended" answer, with its reason;
   - the alternative ("Otherwise: ...").
4. **The body for the step:**

   | Step | What the body holds |
   |---|---|
   | **Spec** | the problem; who it's for; the user stories; the acceptance criteria as a table (ID, Given, When, Then); the non-functional needs; what's out of scope |
   | **Plan** | the approach; the diagrams; the IPC channel table; cloud resources and their cleanup; stored-data changes; security and per-OS notes; the release steps; the criteria-to-tests table; the tasks in order |
   | **Check** | the verdict first; the criteria-to-tests table, each row marked covered, partial or gap; the test counts from the full suite; the review findings and what was done about each; follow-ups; the release steps |

5. **Footer:**
   - what the page was checked against: the repository, branch, commit and date;
   - the paths of the Markdown files.

## Diagrams

A spec or plan page gets at least one diagram, chosen from what the change turns on. Skip any that
a sentence says faster.

Read the `guide` tool's `diagrams` topic before drawing. If it isn't available, draw by the same
rules:
- hand-written inline `<svg>` with a `viewBox`, in a `<figure>` with a `<figcaption>`, and
  `role="img"` with an `aria-label` that says what it shows;
- colors from the page's tokens, so the drawing reads in Light and Dark;
- a short label on every arrow, with arrowheads drawn as `<marker>`s;
- no scripts, external images or libraries inside the drawing.

The kinds to choose from:
- **Session flow:** the path a new or changed action takes through this app ("This repository",
  below), with the boundaries it crosses: the IPC allowlist, the cloud sign-in, the SSH host-key
  check, the cloud control plane, the session VM. On a spec page, name the steps by what happens
  ("the Developer opens a tab", "the VM starts"), not by code.
- **Sequence:** an exchange between parties (the renderer, the main process, a cloud's control
  plane, the session VM, GitHub, the Claude API), with each message labeled, in order.
- **Data model:** new or changed SQLite tables, or the cloud resources a session creates, and how
  they relate, with what's new marked.
- **States:** something that moves through statuses (the session lifecycle in
  `docs/design.md`), with what moves it from one to the next.
- **Before and after:** for a change to an existing flow, both side by side, with the edge that
  changes highlighted.
- **Screens:** a mock-up of each new or changed window, tab or dialog.
  - Draw it in HTML with this app's tab strip, terminal, buttons and theme colors, using the real
    labels from the spec.
  - It shows the layout and the wording, not a finished design.

Highlight only the part under review, in the accent ("Look", below). Label every arrow. Give each
figure a caption that says what it shows.

## Look

- **The Cloud Contraptions theme:**
  - Copy the color values from this repository's copy of the theme's colors ("This repository",
    below) into the page's own tokens. Use the light and dark pattern from the `guide` tool's
    `pages` and `design` topics.
  - Use the theme's fonts (below).
  - The yellow accent marks only what needs the eye: the "Recommended" pills, the step markers, and
    the highlighted part of a diagram. Draw lines in `accent-edge` and text in `link`, because
    those meet the contrast rules on the page background.
- **Plain and readable:**
  - a reading column of about 68 characters;
  - tables for criteria, tests and versions;
  - on a phone, diagrams and wide tables scroll inside their own box.
- **Words from the reader's side:** short sentences and plain names. A spec page names no code
  that `spec.md` doesn't name.

## Facts

Check every statement against the repository or the Markdown before it goes on the page, and
invent nothing. Counts, versions, timings and test results come from files and runs. The footer's
"checked against" line says which ones.

## Publish

1. **Write the page to the session's scratchpad,** never into the repository. Name it:
   - `<repository>-<NNNN-slug>.html` for a spec;
   - after the plan it shows, for anything else.
2. **Check it.** Before the session's first publish, call the `guide` tool with the topics
   `pages` and `design` (and `diagrams` if the page has a diagram) and follow their page rules.
   If the session offers a preview, look at the page once, fix what the preview shows, then
   publish.
3. **Publish it** with `publish_version`:
   - a short title: the app and the spec's title (see the example below);
   - the complete HTML as `content`;
   - an icon, on the first publish only.

   To republish, pass the page's `slug` and its live `base_version` (from `get_artifact`).
4. **For a spec,** add the link to `spec.md`'s frontmatter as `review:` the first time.
5. **Give the user the link** in the gate message. The page is private to them until they share it.

**Without the claude-artifacts tools, or in plan mode** (where they can't run):
- say so in one line;
- give the page's full path in the scratchpad, if you could write it;
- offer to publish it once you can.

Don't hold the gate for it.

## This repository

- **The app:** Cloud Coding Contraptions (https://github.com/cloudcontraptions/cloud-coding-contraptions),
  an open-source desktop app for Windows, macOS and Linux.
  - Each tab is a Claude Code session on its own new VM in the Developer's own Azure, AWS or
    Google Cloud account. Closing the tab saves the work and deletes the VM.
  - There is no server: the app talks straight to the Developer's clouds with their own CLI
    sign-ins. Azure comes first (spec 0001).
- **The theme's colors:** the Cloud Contraptions theme, copied here so the page needs nothing
  outside this repository. Light, then Dark:

  | Name | Light | Dark | For |
  |---|---|---|---|
  | `page` | `#f6f6f3` | `#111111` | the page background |
  | `surface` | `#ffffff` | `#181818` | cards, tables, dialogs |
  | `surface-2` | `#efefea` | `#222222` | table headers, code, diagram boxes |
  | `fg` | `#1c1c1c` | `#e8e8e8` | body text |
  | `heading` | `#111111` | `#f5f5f5` | headings |
  | `muted` | `#555550` | `#a8a8a8` | captions, notes, arrow labels |
  | `line` | `#e2e2dc` | `#2e2e2e` | dividers and card edges |
  | `line-strong` | `#80807a` | `#707070` | the edges of controls |
  | `accent` | `#ffcc00` | `#ffcc00` | the yellow, as a fill only |
  | `on-accent` | `#111111` | `#111111` | text on the yellow |
  | `accent-edge` | `#8f6d00` | `#ffcc00` | lines in the accent |
  | `link` | `#7a5000` | `#ffcc00` | links and accent text, and the focus ring |

  Fonts: `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans",
  sans-serif` for text and `ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono",
  monospace` for code. Radii: 14px for cards, 8px for buttons and inputs.
- **Session flow:**
  1. the renderer (React, xterm.js; no Node access);
  2. typed IPC through the preload bridge, on its allowlist;
  3. the main process, calling `src/core/sessions`;
  4. a provider and its cloud SDK, signed in with the Developer's CLI sign-in;
  5. the cloud control plane, which creates, stops or deletes the session VM;
  6. main to the VM over SSH (only from the Developer's IP, host key pinned);
  7. the session VM (Ubuntu 24.04): tmux, then `claude`, in the repo.
- **Mock-ups:** the app window: the tab strip (one tab per session, with its status), the xterm.js
  terminal, and dialogs (open a session, close with unpushed work, settings), drawn in plain HTML and CSS
  with the colors above.
- **Title example:** "Session tabs on Azure".
