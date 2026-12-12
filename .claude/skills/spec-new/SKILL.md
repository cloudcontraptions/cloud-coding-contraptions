---
name: spec-new
description: Step 1 of this repo's spec-driven workflow. Turn a feature idea for the Cloud Coding Contraptions desktop app into specs/NNNN-slug/spec.md (problem, the Developer, user stories, Given/When/Then acceptance criteria, non-functional needs, out of scope) and get the user's approval. Also revises or approves an existing draft spec. Use when asked to spec, write a spec or requirements for, or start a new feature, or for /spec-new. Not for bug fixes, upgrades, refactors or docs.
argument-hint: "\"<feature idea>\" | <draft spec id>"
---

# New spec

Input: `$ARGUMENTS`

Read `specs/README.md` first. It holds the conventions this skill follows: folder names, the
frontmatter, statuses, acceptance-criteria IDs, and how to find a spec. Read `docs/design.md` too:
a spec builds on it.

This step decides *what and why*, never *how*. It writes only `spec.md`. No commits, no code.

## 1. Resolve the input

- **An existing spec** (the argument resolves to a `specs/NNNN-*/` folder):
  - `draft`: read it and go to step 5 to revise or approve it.
  - anything else: stop and say which step comes next (`specs/README.md`, "Wrong status").
- **A feature idea:** continue. Treat an unexpanded `$ARGUMENTS` placeholder as empty; if the idea
  is empty, ask the user for it in one line.
- **Not a feature:** say the spec workflow isn't meant for it and offer the right path instead.
  Continue only if the user still wants a spec.
  - A bug fix, an upgrade, a refactor, or docs: just do the work.

## 2. Number and name

1. List `specs/[0-9][0-9][0-9][0-9]-*/`. The new number is the highest plus 1, zero-padded to 4
   digits; `0001` if there are none.
2. Pick a title (a few words) and a kebab-case slug of at most 5 words from it.

## 3. Learn the current behavior

Read the parts of the app the idea touches, read-only, so the spec describes what really exists
today. Use one Explore agent only if the area is broad or unclear. Note anything the idea assumes
that the app doesn't do. The places to look:
- `docs/design.md`: the principles, the architecture, the session lifecycle and the roadmap
- the other specs in `specs/`, for behavior already promised
- CLAUDE.md's Project Overview and Current Status
- the code, once spec 0001 is built. Until then there is no code, so describe only what the
  design and the approved specs say. The planned layout:
  - `src/main`, `src/preload`, `src/renderer`: the main process, the IPC bridge, and the React UI
    (tabs, terminal, dialogs)
  - `src/core/{sessions,providers,ssh,secrets,store}`: what the Developer's sessions, clouds,
    connections, secrets and stored data do
  - `tests/{integration,e2e,live}`

## 4. Clarify

Ask the user at most 4 questions in one AskUserQuestion call, and only about what you can't infer
from the idea and the design. Good candidates:
- which clouds and which operating systems the feature covers (Azure first; AWS and Google Cloud
  later, per the roadmap)
- the edge cases that change the acceptance criteria: a session whose VM is gone, no cloud
  sign-in, a repo with unpushed work, the app closed or crashed mid-step, a changed public IP, a
  cloud quota or permission error, invalid input
- what is out of scope
- limits that matter: time to a ready tab, cost left running, many sessions at once, what is
  stored on the computer and for how long, what the Developer sees while a step is running

Put your recommended answer first in each question. Skip this step if nothing is unclear.

## 5. Write the spec

1. Create `specs/NNNN-slug/spec.md` from `spec-template.md` in this skill's folder. Fill every
   section; delete the optional ones that don't apply. Set `id`, `title`, `created` (today) and
   `status: draft`.
2. Rules for the content:
   - **No implementation.** No module, IPC channel, SDK, table, file or library names. If you
     catch yourself writing one, describe the behavior instead.
   - **Acceptance criteria** are `AC-1`, `AC-2`, … in Given / When / Then form. Each is observable
     from outside the code: what the Developer sees in a window, tab or dialog, what exists in
     their cloud account, what is stored on their computer. Each must be testable by a unit test,
     an integration test, an end-to-end test, a live cloud test or a command check
     (`specs/README.md`, "Tests"). Cover the main path, the validation and failure rules, and the
     edge cases from step 4.
   - **Visible text** in the criteria (button labels, messages, headings) matches the wording and
     tone of the existing windows.
   - Keep it short: a reader should take it in within two minutes.
3. When revising a draft, keep the AC numbers stable: never renumber or reuse a number.

## 6. Gate 1: approval

Publish the review page first (the `review-page` skill): the spec, with anything still open as
numbered decisions. The first time, add its link to `spec.md`'s frontmatter as `review:`. Put the
link in the message below.

Show the user the summary and the acceptance criteria (not the whole file), with the path to
`spec.md`. Then ask with AskUserQuestion:
- **Approve:** set `status: approved` and say the next step is `/spec-plan NNNN`.
- **Revise:** ask what to change, edit `spec.md`, republish the review page, and ask again.
- **Leave as draft:** stop. The user can come back with `/spec-new NNNN`.

Don't commit. The spec is committed with the feature's code at the end of `/spec-check`.
