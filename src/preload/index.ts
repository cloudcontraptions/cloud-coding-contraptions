import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from "../shared/channels";

// The renderer's only door to the main process: three functions, each limited to the channels in
// src/shared/channels.ts. The main process validates every message itself.

function allow(list: readonly string[], channel: string): void {
  if (!list.includes(channel)) throw new Error(`Not an allowed channel: ${channel}`);
}

contextBridge.exposeInMainWorld("ccc", {
  invoke(channel: string, request?: unknown): Promise<unknown> {
    allow(INVOKE_CHANNELS, channel);
    return ipcRenderer.invoke(channel, request);
  },
  send(channel: string, message: unknown): void {
    allow(SEND_CHANNELS, channel);
    ipcRenderer.send(channel, message);
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    allow(EVENT_CHANNELS, channel);
    // The renderer gets the payload only: the IPC event would hand it the sender.
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
