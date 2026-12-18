import { memo, useId, useRef } from "react";
import { DialogFrame } from "./DialogFrame";

interface ConfirmDialogProps {
  busy?: boolean;
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  initialFocus?: "confirm" | "cancel";
  secondaryLabel?: string;
  secondaryTone?: "default" | "danger";
  /** "start" puts the secondary action first, set apart at the far left, so a
   *  destructive choice sits away from the confirm button at the far right. */
  secondaryPlacement?: "end" | "start";
  onConfirm: () => void;
  onCancel: () => void;
  onSecondary?: () => void;
  onDismiss: () => void;
}

function ConfirmDialogComponent({
  busy = false,
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel,
  initialFocus = "confirm",
  secondaryLabel,
  secondaryTone = "default",
  secondaryPlacement = "end",
  onConfirm,
  onCancel,
  onSecondary,
  onDismiss,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const messageId = useId();
  const initialFocusRef = initialFocus === "cancel" ? cancelRef : confirmRef;
  const secondaryButton = secondaryLabel && onSecondary ? (
    <button
      type="button"
      onClick={onSecondary}
      disabled={busy}
      className={`px-3 py-1.5 rounded-control text-sm transition-colors duration-120 disabled:opacity-50 disabled:cursor-wait ${
        secondaryTone === "danger"
          ? "text-danger hover:bg-danger/10"
          : "text-text-secondary hover:bg-bg-hover"
      }${secondaryPlacement === "start" ? " mr-auto" : ""}`}
    >
      {secondaryLabel}
    </button>
  ) : null;

  return (
    <DialogFrame
      visible={visible}
      title={title}
      descriptionId={messageId}
      maxWidthClassName="max-w-[420px]"
      initialFocusRef={initialFocusRef}
      onDismiss={onDismiss}
      dismissible={!busy}
    >
      <p id={messageId} className="text-sm text-text-secondary mb-5">{message}</p>
      {busy && <p role="status" className="text-sm text-text-secondary mb-3">Saving your changes…</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
        {secondaryPlacement === "start" && secondaryButton}
        <button
          ref={cancelRef}
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="px-3 py-1.5 rounded-control text-sm text-text-secondary hover:bg-bg-hover transition-colors duration-120 disabled:opacity-50 disabled:cursor-wait"
        >
          {cancelLabel}
        </button>
        <button
          ref={confirmRef}
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="px-3 py-1.5 rounded-control text-sm font-medium text-accent-text hover:bg-bg-hover transition-colors duration-120 disabled:opacity-50 disabled:cursor-wait"
        >
          {confirmLabel}
        </button>
        {secondaryPlacement === "end" && secondaryButton}
      </div>
    </DialogFrame>
  );
}

export const ConfirmDialog = memo(ConfirmDialogComponent);
