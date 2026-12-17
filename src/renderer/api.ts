import type { InvokeChannel } from "../shared/channels";
import type { CccApi, InvokeRequest, InvokeResponse } from "../shared/ipc";

declare global {
  interface Window {
    /** The preload's bridge: the renderer's only way to reach the main process. */
    readonly ccc: CccApi;
  }
}

/** An invoke the main process answered with an error. */
export class IpcError extends Error {
  constructor(
    message: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "IpcError";
  }
}

/** Calls the main process and returns its answer, or throws an IpcError with its message. */
export async function invoke<C extends InvokeChannel>(
  channel: C,
  ...request: InvokeRequest<C> extends undefined ? [] : [InvokeRequest<C>]
): Promise<InvokeResponse<C>> {
  const result = await window.ccc.invoke(channel, ...request);
  if (result.kind === "error") throw new IpcError(result.message, result.reason);
  return result.value;
}

export const send: CccApi["send"] = (channel, message) => window.ccc.send(channel, message);
export const on: CccApi["on"] = (channel, listener) => window.ccc.on(channel, listener);

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
