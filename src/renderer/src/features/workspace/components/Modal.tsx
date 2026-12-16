import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

interface ModalProps {
  open: boolean;
  title: string;
  description?: string;
  stacked?: boolean;
  busy?: boolean;
  submitDisabled?: boolean;
  submitLabel?: string;
  className?: string;
  onClose(): void;
  onCloseAutoFocus?(event: Event): void;
  onSubmit?(event: FormEvent<HTMLFormElement>): void;
  children: ReactNode;
  footer?: ReactNode;
}

export function Modal({ open, title, description, stacked, busy, submitDisabled, submitLabel = "Create", className, onClose, onCloseAutoFocus, onSubmit, children, footer }: ModalProps): ReactNode {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" data-stacked={stacked || undefined} />
        <Dialog.Content className={`dialog-content no-drag ${className ?? ""}`} data-stacked={stacked || undefined} onCloseAutoFocus={onCloseAutoFocus} {...(!description && { "aria-describedby": undefined })}>
          <form method="post" onSubmit={onSubmit}>
            <div className="dialog-heading">
              <div><Dialog.Title>{title}</Dialog.Title>{description && <Dialog.Description>{description}</Dialog.Description>}</div>
              <Dialog.Close className="icon-button" disabled={busy} aria-label="Close"><X size={16} /></Dialog.Close>
            </div>
            <div className="dialog-body">{children}</div>
            <div className="dialog-footer">
              {footer ?? <><button type="button" className="button" onClick={onClose} disabled={busy}>Cancel</button><button className="button primary" disabled={busy || submitDisabled}>{busy ? "Working…" : submitLabel}</button></>}
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }): ReactNode {
  return <label className={`field ${error ? "invalid" : ""}`}><span>{label}</span>{children}{error ? <small className="field-error">{error}</small> : hint && <small>{hint}</small>}</label>;
}
