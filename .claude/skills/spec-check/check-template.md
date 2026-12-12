# Check: NNNN <Title>

Checked <YYYY-MM-DD> on branch `spec/NNNN-slug`.

## Acceptance criteria

| AC | Criterion | Tests (tag `Spec NNNN AC-n`) or command checks | Result |
|---|---|---|---|
| AC-1 | <short name> | `tests/integration/close-session.test.ts` "deletes the session VM when the tab closes" | ✅ covered |
| AC-2 | <short name> | none | ❌ gap: <what's missing> |

## Test results

- `pnpm test:all`: exit 0, <n> tests passed (unit <n>, integration <n>, end to end <n>)
- End to end ran on: <the OSes it ran on locally; CI runs all three>
- Live cloud: <not run, or the tests run, the subscription and that everything it created was deleted>

## Review findings

<Verified findings from the fresh review: behavior that differs from the spec, untested paths,
changes outside the spec. "None" if none.>

## Deviations from the plan

<Copied from `plan.md` "Deviations", or "None".>

## Release steps

<Copied from `plan.md` "Release": what must happen before or after the release that ships this,
or "Nothing".>

## Follow-ups

- <Anything left for later, e.g. a manual check of an installed build on macOS or Linux>
