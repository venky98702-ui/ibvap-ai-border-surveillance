import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusables(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.getClientRects().length > 0);
}

/**
 * Keyboard containment for any modal surface (dialogs, the mobile nav drawer):
 *  - moves focus inside on open ([data-autofocus] first, else the first control)
 *  - Tab / Shift+Tab cycle within the container
 *  - Escape calls onEscape
 *  - on close, focus returns to the element that had it when the surface opened
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, onEscape: () => void) {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const initial = node.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(node)[0] ?? node;
    initial.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        // An open disclosure (menu, popover) inside the dialog closes first; the dialog stays open.
        const open = node.querySelector<HTMLElement>("[data-dismiss-on-escape]");
        if (open) { open.dispatchEvent(new CustomEvent("dismiss")); return; }
        escapeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const list = focusables(node);
      if (list.length === 0) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const current = document.activeElement;
      if (e.shiftKey && (current === first || !node.contains(current))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !node.contains(current))) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [active, ref]);
}

let inertCount = 0;

/** While any modal is open the app root is inert: no clicks, no tabbing, hidden from screen readers. */
function useInertApp(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const root = document.getElementById("root");
    inertCount += 1;
    root?.setAttribute("inert", "");
    return () => {
      inertCount -= 1;
      if (inertCount === 0) root?.removeAttribute("inert");
    };
  }, [active]);
}

interface ModalProps {
  onClose: () => void;
  /** id of the visible title; or pass `label` when there is no visible title. */
  labelledBy?: string;
  label?: string;
  children: ReactNode;
  /** Classes for the dialog panel itself. */
  className?: string;
  /** Full-bleed dialogs (e.g. fullscreen video) skip the centred backdrop layout. */
  fullscreen?: boolean;
  /** Right-hand side sheet: detail views that keep the list visible behind them. */
  sheet?: boolean;
}

/**
 * Modal dialog rendered into document.body, outside the inert app root.
 * Clicking the backdrop closes it; so does Escape.
 */
export function Modal({ onClose, labelledBy, label, children, className = "", fullscreen = false, sheet = false }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useInertApp(true);
  useFocusTrap(panelRef, true, onClose);

  return createPortal(
    <div
      className={fullscreen ? "fixed inset-0 z-50" : sheet ? "fixed inset-0 z-50 flex justify-end" : "fixed inset-0 z-50 flex items-center justify-center p-4"}
      style={{ background: fullscreen ? "rgba(6,10,19,0.95)" : sheet ? "var(--scrim-sheet)" : "var(--scrim)" }}
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        tabIndex={-1}
        className={
          fullscreen
            ? `h-full outline-none ${className}`
            : sheet
            ? `h-full w-full max-w-xl overflow-y-auto outline-none border-l border-slate-800 animate-sheet-in ${className}`
            : `outline-none rounded-xl border border-slate-800 animate-fade-in ${className}`
        }
        style={fullscreen ? undefined : { background: "var(--surface)", boxShadow: "var(--shadow-overlay)" }}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
