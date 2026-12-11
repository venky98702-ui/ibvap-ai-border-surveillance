import { useEffect, useRef, useState } from "react";

/** True while focus is somewhere the user types, or a modal is open: list keys must not fire. */
export function shortcutsBlocked(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return true;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return true;
  if (document.querySelector('[aria-modal="true"]')) return true;
  // The shell's "g then letter" navigation owns the next key while a "g" is pending.
  if (document.body.dataset.gPending === "1") return true;
  return false;
}

/**
 * Keyboard row navigation for a list or table.
 *   j / k   next / previous row (moves real focus, so screen readers follow)
 *   a       run `onAcknowledge` for the active row (the caller checks permission)
 *   Enter   run `onOpen` for the active row
 * Rows get a roving tabindex: only the active row is in the Tab order.
 */
export function useListKeys(ids: string[], handlers: { onAcknowledge?: (id: string) => void; onOpen?: (id: string) => void }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  useEffect(() => {
    const focusRow = (id: string) => {
      setActiveId(id);
      const el = document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`);
      el?.focus({ preventScroll: false });
      el?.scrollIntoView({ block: "nearest" });
    };
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e)) return;
      const list = idsRef.current;
      if (list.length === 0) return;
      const i = activeRef.current ? list.indexOf(activeRef.current) : -1;
      if (e.key === "j") { e.preventDefault(); focusRow(list[Math.min(list.length - 1, i + 1)]); }
      else if (e.key === "k") { e.preventDefault(); focusRow(list[Math.max(0, i === -1 ? 0 : i - 1)]); }
      else if (e.key === "a" && activeRef.current && handlersRef.current.onAcknowledge) { e.preventDefault(); handlersRef.current.onAcknowledge(activeRef.current); }
      else if (e.key === "Enter" && activeRef.current && handlersRef.current.onOpen && (e.target as HTMLElement)?.dataset?.rowId) { e.preventDefault(); handlersRef.current.onOpen(activeRef.current); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Props for each row element. */
  const rowProps = (id: string, index: number) => ({
    "data-row-id": id,
    tabIndex: activeId ? (activeId === id ? 0 : -1) : index === 0 ? 0 : -1,
    "aria-current": activeId === id ? (true as const) : undefined,
    onFocus: () => setActiveId(id),
  });

  return { activeId, setActiveId, rowProps };
}
