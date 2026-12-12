# Tasks: NNNN <Title>

Plan: [plan.md](plan.md). `/spec-build` works through these in order and ticks each one when its
tests pass.

- [ ] **T1** (AC-1) <Short imperative title>
  - Tests first: `<test file>`: <cases>
  - Files: `<file>`, `<file>`
- [ ] **T2** (AC-1, AC-2) <...>
  - Tests first: `<test file>`: <cases>
  - Files: `<file>`
- [ ] **T<n-1>** Update docs: <CLAUDE.md, docs/design.md, README.md, or "none">
- [ ] **T<n>** Run `pnpm test:all`; all checks pass

## Not part of this spec

<!-- /spec-build lists here any files that already had uncommitted changes when the build
started, so /spec-check leaves them out of the review and the commit. -->
