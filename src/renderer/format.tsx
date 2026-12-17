import type { ReactNode } from "react";

/** Shows text from the main process, with the parts in backticks set as code. */
export function withCode(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
