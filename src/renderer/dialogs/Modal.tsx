import { useEffect, useState, type ReactNode } from "react";

/**
 * A modal dialog: the page behind it can't be reached, Escape closes it, and the focus goes back
 * where it was. It opens when mounted, with the focus on the element marked `data-autofocus`, or
 * else the first control. `children` gets the function that closes it.
 */
export function Modal({
  labelledBy,
  className,
  onClose,
  children,
}: {
  labelledBy: string;
  className?: string;
  onClose(): void;
  children(close: () => void): ReactNode;
}) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (!dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [dialog]);
  return (
    <dialog
      ref={setDialog}
      className={["dialog", className].filter(Boolean).join(" ")}
      aria-labelledby={labelledBy}
      onClose={onClose}
    >
      {children(() => dialog?.close())}
    </dialog>
  );
}
