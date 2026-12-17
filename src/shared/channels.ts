// The IPC allowlist: every channel the renderer may use. It imports nothing, so the sandboxed
// preload can bundle it. The schemas for each channel are in ./ipc.ts.

/** Renderer asks, main answers. */
export const INVOKE_CHANNELS = [
  "settings:get",
  "settings:save",
  "secrets:status",
  "secrets:save",
  "azure:status",
  "azure:regions",
  "azure:sizes",
  "github:repos",
  "sessions:list",
  "sessions:open",
  "sessions:close",
  "sessions:closeChoice",
  "sessions:resume",
  "terminal:attach",
] as const;

/** Renderer tells main, with no answer. */
export const SEND_CHANNELS = ["terminal:input", "terminal:resize", "app:quitAnswer"] as const;

/** Main tells the renderer. */
export const EVENT_CHANNELS = ["sessions:changed", "terminal:data", "app:quitRequested"] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];
export type SendChannel = (typeof SEND_CHANNELS)[number];
export type EventChannel = (typeof EVENT_CHANNELS)[number];
