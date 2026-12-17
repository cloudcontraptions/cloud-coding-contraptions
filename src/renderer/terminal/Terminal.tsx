import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import { invoke, messageOf, on, send } from "../api";

/** terminal:input takes at most 64 KB a message: a big paste goes in pieces. */
const INPUT_CHUNK = 16 * 1024;

const DARK: ITheme = {
  background: "#161615",
  foreground: "#e6e6e3",
  cursor: "#e6e6e3",
  selectionBackground: "#3d5a8a",
};
const LIGHT: ITheme = {
  background: "#fbfbf9",
  foreground: "#1d1d1b",
  cursor: "#1d1d1b",
  selectionBackground: "#b9cff5",
};

const darkScheme = () => window.matchMedia("(prefers-color-scheme: dark)");

/** The app's test mode asks for the DOM renderer, whose text tests can read. */
const useWebgl = new URLSearchParams(window.location.search).get("terminal") !== "dom";

/**
 * One session's terminal: xterm.js, attached to Claude Code's tmux session on the VM. Attaching
 * again (a new `attachKey`) reconnects after the connection was lost.
 */
export function Terminal({
  sessionId,
  active,
  attachKey,
  onAttachError,
}: {
  sessionId: string;
  active: boolean;
  attachKey: number;
  onAttachError(message: string): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<{ xterm: XTerm; fit(): void } | null>(null);

  useEffect(() => {
    const element = host.current!;
    const xterm = new XTerm({
      cursorBlink: true,
      fontFamily: getComputedStyle(element).getPropertyValue("--mono"),
      fontSize: 13,
      scrollback: 10_000,
      theme: darkScheme().matches ? DARK : LIGHT,
    });
    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(element);
    if (useWebgl) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        xterm.loadAddon(webgl);
      } catch {
        // No WebGL here: xterm.js keeps its DOM renderer.
      }
    }
    // A hidden tab has no size to fit to: it keeps its last one.
    const fit = () => {
      if (element.clientWidth > 0 && element.clientHeight > 0) fitAddon.fit();
    };
    fit();
    term.current = { xterm, fit };

    // Ctrl+Shift+C and Ctrl+Shift+V copy and paste on Windows and Linux; macOS uses its Edit menu.
    xterm.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey || event.metaKey)
        return true;
      if (event.code === "KeyC") {
        if (xterm.hasSelection()) document.execCommand("copy");
        return false;
      }
      return event.code !== "KeyV";
    });

    const offData = on("terminal:data", (message) => {
      if (message.sessionId === sessionId) xterm.write(message.data);
    });
    const input = xterm.onData((data) => {
      for (let i = 0; i < data.length; i += INPUT_CHUNK) {
        send("terminal:input", { sessionId, data: data.slice(i, i + INPUT_CHUNK) });
      }
    });
    const resize = xterm.onResize(({ cols, rows }) =>
      send("terminal:resize", { sessionId, cols, rows }),
    );
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    const scheme = darkScheme();
    const recolor = () => (xterm.options.theme = scheme.matches ? DARK : LIGHT);
    scheme.addEventListener("change", recolor);
    return () => {
      scheme.removeEventListener("change", recolor);
      observer.disconnect();
      resize.dispose();
      input.dispose();
      offData();
      term.current = null;
      xterm.dispose();
    };
  }, [sessionId]);

  useEffect(() => {
    const current = term.current;
    if (!current) return;
    const { cols, rows } = current.xterm;
    invoke("terminal:attach", {
      sessionId,
      cols: Math.max(2, cols),
      rows: Math.max(2, rows),
    }).catch((err: unknown) => onAttachError(messageOf(err)));
  }, [sessionId, attachKey, onAttachError]);

  useEffect(() => {
    if (!active) return;
    term.current?.fit();
    term.current?.xterm.focus();
  }, [active]);

  return <div ref={host} className="terminal-host" />;
}
