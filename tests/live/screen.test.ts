import { describe, expect, it } from "vitest";
import { expectNoQuestion, plainText, type Screen } from "./helpers";

// How the live test reads a terminal. No cloud: it runs first in `pnpm test:live`, and alone with
// `node scripts/vitest-electron.mjs run --config vitest.live.config.ts tests/live/screen.test.ts`.

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const screen = (raw: string): Screen => ({ raw, text: () => plainText(raw) });

describe("the live test's screen text", () => {
  it("turns a cursor-forward move into that many spaces, as Claude Code draws some spaces", () => {
    expect(plainText(`Claude${ESC}[1CCode${ESC}[Cis${ESC}[3Chere`)).toBe("Claude Code is   here");
  });

  it("drops colours, other cursor moves, titles and character-set switches", () => {
    expect(plainText(`${ESC}[1;32mok${ESC}[0m${ESC}[2A${ESC}]0;title${BEL}${ESC}(B done`)).toBe(
      "ok done",
    );
  });

  // From the first live run: Claude Code's folder-trust prompt, as it drew it.
  const trustPrompt =
    `Quick${ESC}[1Csafety${ESC}[1Ccheck: Is this a project you trust?\r\n` +
    `${ESC}[1m❯${ESC}[22m 1. Yes, I trust this folder\r\n  2. No, exit\r\n` +
    `Enter${ESC}[1Cto${ESC}[1Cconfirm · Esc to cancel`;

  it("fails before typing when Claude Code waits on a question, so the keys don't answer it", () => {
    expect(() => expectNoQuestion(screen(trustPrompt))).toThrow(/trust the repo's folder/);
    expect(() =>
      expectNoQuestion(screen(`Pick one${ESC}[1C❯ 1. A\r\nEnter${ESC}[1Cto${ESC}[1Cconfirm`)),
    ).toThrow(/waiting on a question/);
  });

  it("lets typing go ahead at Claude Code's prompt", () => {
    expect(() =>
      expectNoQuestion(screen(`${ESC}[1m✻${ESC}[22m Welcome${ESC}[1Cto Claude Code!\r\n> `)),
    ).not.toThrow();
  });
});
