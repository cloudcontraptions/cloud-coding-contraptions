---
id: "NNNN"
title: <Title>
status: draft
created: <YYYY-MM-DD>
review: ""
---

# NNNN: <Title>

## Summary

<Two or three sentences: what changes for the Developer.>

## Problem

<What the Developer can't do today, or what goes wrong, and why it matters now. Describe the
current behavior as it really is in the app, or say there is no app behavior yet.>

## Users and roles

- **Developer**: <what they need from this feature>

## User stories

- As the Developer, I want <capability>, so that <outcome>.

## Acceptance criteria

Each criterion is observable from outside the code and testable. No module, IPC channel, SDK or
file names.

- **AC-1** <short name>
  - **Given** <starting state>
  - **When** <action or event>
  - **Then** <observable result>
- **AC-2** <short name>
  - **Given** …
  - **When** …
  - **Then** …

## Non-functional requirements

- **Security and abuse:** <what runs where; what a session can reach; validation and limits; what
  happens for bad input, a prompt-injected repo or a wrong host key>
- **Privacy:** <what is stored on the computer, in the cloud account and in logs; no telemetry;
  how long it is kept>
- **Data:** <what is stored or changed, what happens to existing sessions and settings>
  (delete if nothing is stored)
- **Cost:** <cloud resources left running, and what is created in the Developer's account>
  (delete if not relevant)
- **Platforms:** <anything that differs on Windows, macOS or Linux> (delete if the same everywhere)
- **Accessibility:** <keyboard use, labels, contrast, readable at small window sizes>
  (delete if not relevant)
- **Performance:** <time to a ready tab, many sessions at once, terminal responsiveness>
  (delete if not relevant)

## Out of scope

- <What this spec deliberately does not cover>

## Open questions

- <Question> (delete the section when there are none)

## Changes

<!-- Dated lines added after approval, e.g. "- 2026-12-12 (plan): AC-3 now covers a deleted VM." -->
