import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { trustedSender } from "./trusted-sender";

const RENDERER_INDEX = join(tmpdir(), "ccc-app", "out", "renderer", "index.html");
const from = (url: string | undefined) => ({ senderFrame: url === undefined ? null : { url } });
const fileUrl = (path: string) => pathToFileURL(path).href;

describe("which page may use the IPC channels", () => {
  describe("in a build", () => {
    const trusted = trustedSender({ rendererIndex: RENDERER_INDEX, platform: "linux" });

    it("trusts the renderer's own index.html", () => {
      expect(trusted(from(fileUrl(RENDERER_INDEX)))).toBe(true);
      expect(trusted(from(`${fileUrl(RENDERER_INDEX)}#/settings`))).toBe(true);
    });

    it("refuses any other file, even next to it", () => {
      expect(trusted(from(fileUrl(join(RENDERER_INDEX, "..", "other.html"))))).toBe(false);
      expect(trusted(from(fileUrl(join(tmpdir(), "index.html"))))).toBe(false);
    });

    it("refuses web pages, the dev server among them", () => {
      expect(trusted(from("https://example.com/index.html"))).toBe(false);
      expect(trusted(from("http://localhost:5173/"))).toBe(false);
    });

    it("refuses a missing frame, an empty URL and a malformed one", () => {
      expect(trusted({})).toBe(false);
      expect(trusted(from(undefined))).toBe(false);
      expect(trusted(from(""))).toBe(false);
      expect(trusted(from("not a url"))).toBe(false);
      expect(trusted(from("file://%zz"))).toBe(false);
    });

    it("compares the path case-sensitively on Linux, and not on Windows or macOS", () => {
      const shouted = from(fileUrl(RENDERER_INDEX.toUpperCase()));
      expect(trusted(shouted)).toBe(false);
      for (const platform of ["win32", "darwin"] as const) {
        expect(trustedSender({ rendererIndex: RENDERER_INDEX, platform })(shouted)).toBe(true);
      }
    });
  });

  describe("in development", () => {
    const trusted = trustedSender({
      rendererIndex: RENDERER_INDEX,
      devUrl: "http://localhost:5173/",
      platform: "linux",
    });

    it("trusts the dev server's origin only", () => {
      expect(trusted(from("http://localhost:5173/"))).toBe(true);
      expect(trusted(from("http://localhost:5173/index.html?x=1"))).toBe(true);
      expect(trusted(from("http://localhost:5174/"))).toBe(false);
      expect(trusted(from("https://localhost:5173/"))).toBe(false);
      expect(trusted(from("http://127.0.0.1:5173/"))).toBe(false);
    });

    it("refuses everything when the dev server's URL doesn't parse", () => {
      const broken = trustedSender({
        rendererIndex: RENDERER_INDEX,
        devUrl: "::",
        platform: "linux",
      });
      expect(broken(from("http://localhost:5173/"))).toBe(false);
      expect(broken(from(fileUrl(RENDERER_INDEX)))).toBe(false);
    });

    it("refuses the built index.html, and a missing frame", () => {
      expect(trusted(from(fileUrl(RENDERER_INDEX)))).toBe(false);
      expect(trusted(from(undefined))).toBe(false);
    });
  });
});
