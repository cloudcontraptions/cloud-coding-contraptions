import { describe, expect, it } from "vitest";
import { createLog } from "./log";

function capture() {
  const lines: string[] = [];
  return { lines, log: createLog((line) => lines.push(line)) };
}

describe("log", () => {
  // Spec 0001 AC-7: the app's log never contains a token, even inside an error
  it("redacts every known secret value", () => {
    const { lines, log } = capture();
    const token = "super-secret-value-123456";
    log.addSecret(token);
    log.info(`connecting with ${token}`);
    log.error("push failed", new Error(`remote said: bad credentials ${token}`));
    log.warn("details", { header: `Bearer ${token}`, nested: { list: [token] } });
    const all = lines.join("\n");
    expect(all).not.toContain(token);
    expect(all).toContain("[redacted]");
    expect(all).toContain("push failed");
  });

  // Spec 0001 AC-7: token-shaped strings are redacted even if no one registered them
  it("redacts strings shaped like GitHub and Anthropic tokens", () => {
    const { lines, log } = capture();
    log.info(
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789 github_pat_11ABCDEFG0123456789_abcdefghijklmnop sk-ant-api03-abcdefghijklmnopqrstuvwxyz gho_abcdefghijklmnopqrstuvwxyz0123456789",
    );
    expect(lines.join("\n")).not.toMatch(
      /ghp_[A-Za-z0-9]{20}|github_pat_\w{20}|sk-ant-\w{10}|gho_\w{20}/,
    );
  });

  it("writes one timestamped line per entry, with its level", () => {
    const { lines, log } = capture();
    log.info("hello");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z info hello$/);
  });

  it("ignores values too short to redact safely", () => {
    const { lines, log } = capture();
    log.addSecret("ab");
    log.info("abc");
    expect(lines[0]).toContain("abc");
  });
});
