import { describe, expect, it } from "vitest";
import { redactSecrets } from "../log";
import { redactTranscriptFile } from "./transcript";

const SECRET = "npm_EXAMPLEexample123";
const redact = (text: string) => redactSecrets(text, [SECRET]);

describe("redacting a transcript file", () => {
  // Spec 0001 AC-3: a saved transcript holds no secret, in plain or JSON-escaped text
  it("replaces the secrets in UTF-8 text, keeping everything else", () => {
    const text = `{"message":"héllo ✓ ${SECRET}"}\n{"content":"sk-ant-api03-EXAMPLEexampleEXAMPLE"}\n`;
    const out = redactTranscriptFile(Buffer.from(text, "utf8"), redact).toString("utf8");
    expect(out).toBe('{"message":"héllo ✓ [redacted]"}\n{"content":"[redacted]"}\n');
  });

  it("keeps a file that isn't UTF-8 byte for byte, except the secret", () => {
    const before = Buffer.from([0xff, 0xfe, 0x00, 0x80]);
    const after = Buffer.from([0x0a, 0xc3]);
    const data = Buffer.concat([before, Buffer.from(SECRET, "latin1"), after]);
    const out = redactTranscriptFile(data, redact);
    expect(out).toEqual(Buffer.concat([before, Buffer.from("[redacted]", "latin1"), after]));
  });

  it("leaves a file with no secret unchanged", () => {
    const data = Buffer.from([0x00, 0x01, 0xff, 0x41, 0x0a]);
    expect(redactTranscriptFile(data, redact)).toEqual(data);
  });
});
