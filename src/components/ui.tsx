import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, type LucideIcon } from "lucide-react";
import { THREAT, TONE, threatTextColor, statusLabel, type Tone } from "../lib/semantics";
import { usePermission } from "../hooks/useAuth";
import { formatTime } from "../lib/time";

/*
 * Shared console components. DESIGN.md § Components documents each one.
 * Pages compose these instead of restyling raw markup.
 */

/** Sentence-case label for enum values: FALSE_POSITIVE -> "False positive". */
export function humanize(value: string) {
  const s = statusLabel(value).toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Threat severity chip. The only badge allowed to use a threat hue. */
export function SeverityBadge({ level, emphasis = false }: { level: string; emphasis?: boolean }) {
  const hue = THREAT[level as keyof typeof THREAT] ?? "var(--accent)";
  return (
    <span
      className={`badge ${emphasis ? "font-bold" : ""}`}
      style={{ color: threatTextColor(level), borderColor: `${hue}80`, background: `${hue}${emphasis ? "33" : "1a"}` }}
    >
      {level}
    </span>
  );
}

/** Non-threat status chip: equipment (ok / fault) or workflow (active / neutral / muted). */
export function StatusBadge({ status, tone, dot = false, label }: { status: string; tone: Tone; dot?: boolean; label?: string }) {
  const t = TONE[tone];
  const closed = tone === "muted" && (status === "RESOLVED" || status === "VERIFIED");
  return (
    <span
      className="badge font-medium"
      style={{ color: t.text, borderColor: t.border, background: t.bg, borderStyle: tone === "fault" ? "dashed" : "solid" }}
    >
      {dot && <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: t.text }} />}
      {closed && <Check size={11} strokeWidth={2.5} aria-hidden />}
      {label ?? humanize(status)}
    </span>
  );
}

/** Empty state that says what is missing and how to get it back. */
export function EmptyState({ title, detail, action, icon: Icon }: { title: string; detail?: string; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <div role="status" className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      {Icon && <Icon size={20} strokeWidth={1.75} className="text-slate-500 mb-1" aria-hidden />}
      <div className="text-sm font-medium text-slate-200">{title}</div>
      {detail && <div className="text-ui text-slate-400 max-w-sm">{detail}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** Filter chip with pressed state exposed to assistive tech. */
export function FilterChip({ active, onClick, children, label }: { active: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" aria-pressed={active} aria-label={label} onClick={onClick} className="chip">
      {children}
    </button>
  );
}

/** Page heading row: title matches the nav label; one line of context; actions on the right. */
export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="page-title">{title}</h1>
        {description && <p className="text-ui text-slate-400 mt-1 max-w-[72ch]">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** The one container. Optional header with title, meta and actions. */
export function Panel({
  title, titleId, meta, actions, children, className = "", as: Tag = "section",
}: {
  title?: ReactNode; titleId?: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; as?: "section" | "div";
}) {
  return (
    <Tag className={`panel overflow-hidden ${className}`} aria-labelledby={title && titleId ? titleId : undefined}>
      {(title || actions || meta) && (
        <div className="panel-header">
          <div className="flex items-baseline gap-2 min-w-0">
            {title && <h2 id={titleId} className="panel-title truncate">{title}</h2>}
            {meta && <span className="panel-meta truncate">{meta}</span>}
          </div>
          {actions && <div className="flex items-center gap-2 ml-auto">{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  );
}

/** Segmented control: exactly one of a few options. */
export function Segmented<T extends string>({
  options, value, onChange, label,
}: {
  options: { value: T; label: ReactNode; count?: number; ariaLabel?: string }[]; value: T; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.value} type="button" aria-pressed={value === o.value} aria-label={o.ariaLabel} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="num text-meta text-slate-400">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * A button for a permission-gated action. When the signed-in role lacks the
 * permission it stays visible but disabled, and says why (tooltip + screen reader).
 */
export function GuardedButton({
  permission, children, className = "btn btn-neutral", ...rest
}: { permission: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const { can, reason } = usePermission();
  const id = useId();
  const allowed = can(permission);
  return (
    <>
      <button
        type="button"
        {...rest}
        className={className}
        disabled={!allowed || rest.disabled}
        title={allowed ? rest.title : reason(permission)}
        aria-describedby={allowed ? rest["aria-describedby"] : id}
      >
        {children}
      </button>
      {!allowed && <span id={id} className="sr-only">{reason(permission)}</span>}
    </>
  );
}

/** Horizontal meter with an accessible value. */
export function Meter({ value, max = 100, color, label, className = "" }: { value: number; max?: number; color: string; label: string; className?: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className={`h-1.5 rounded-full bg-slate-800 overflow-hidden ${className}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.round(value)}>
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

/**
 * A row of related figures in one container, separated by rules instead of cards.
 * Only an item marked `alert` takes colour.
 */
export function StatStrip({
  items, label,
}: {
  items: { label: string; value: ReactNode; unit?: string; detail?: ReactNode; alert?: "critical" | "fault"; flashKey?: number }[]; label: string;
}) {
  return (
    // Hairline dividers come from the 1px grid gap showing the line colour behind the cells.
    <section aria-label={label} className={`panel overflow-hidden grid gap-px xl:grid-flow-col xl:auto-cols-fr ${items.length % 3 === 0 ? "grid-cols-3" : "grid-cols-2 md:grid-cols-4"}`} style={{ background: "var(--line)" }}>
      {items.map(it => {
        const critical = it.alert === "critical";
        const fault = it.alert === "fault";
        return (
          <div
            key={it.label}
            className="relative px-4 py-3 sm:px-5 sm:py-4 min-w-0"
            style={{ background: critical ? "var(--critical-wash)" : "var(--surface)" }}
          >
            {it.flashKey ? <div key={it.flashKey} aria-hidden className="absolute inset-0 pointer-events-none animate-kpi-escalate" /> : null}
            <div className={`label-caps truncate ${critical ? "!text-red-200" : fault ? "!text-sys-fault" : ""}`}>{it.label}</div>
            <div className={`figure mt-1 text-figure-sm sm:text-figure font-semibold leading-8 ${critical ? "text-red-300" : "text-slate-50"}`}>
              {it.value}
              {it.unit && <span className="text-sm font-normal text-slate-400 ml-0.5">{it.unit}</span>}
            </div>
            {it.detail && <div className={`text-xs mt-0.5 truncate ${it.alert ? "" : "hidden sm:block"} ${fault ? "text-sys-fault" : critical ? "text-red-200/80" : "text-slate-400"}`}>{it.detail}</div>}
          </div>
        );
      })}
    </section>
  );
}

/** Vertical event timeline (incident history, chain of custody). */
export function Timeline({ items, label }: { items: { title: ReactNode; time?: string; meta?: ReactNode; state?: "done" | "active" | "pending" }[]; label: string }) {
  return (
    <ol aria-label={label} className="relative">
      {items.map((it, i) => {
        const state = it.state ?? "done";
        const last = i === items.length - 1;
        return (
          <li key={i} className="relative flex gap-3 pb-4 last:pb-0">
            {!last && <span aria-hidden className="absolute left-[5px] top-4 bottom-0 w-px bg-slate-800" />}
            <span
              aria-hidden
              className="relative mt-1.5 w-[11px] h-[11px] rounded-full border-2 shrink-0"
              style={{
                background: state === "done" ? "var(--color-slate-500)" : state === "active" ? "var(--accent)" : "var(--surface)",
                borderColor: state === "done" ? "var(--color-slate-500)" : state === "active" ? "var(--accent)" : "var(--color-slate-600)",
              }}
            />
            <div className="min-w-0">
              <div className="text-ui text-slate-100">{it.title}</div>
              <div className="flex flex-wrap gap-x-2 text-xs text-slate-400 mt-0.5">
                {it.time && <time className="num text-xs" dateTime={it.time}>{formatTime(it.time)}</time>}
                {state === "active" && <span className="text-cyan-300">In progress</span>}
                {state === "pending" && <span>Pending</span>}
                {it.meta}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Keyboard key cap. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex items-center justify-center min-w-5 h-5 px-1 rounded border border-slate-700 bg-slate-900 font-mono text-meta text-slate-300">
      {children}
    </kbd>
  );
}

/** Relative age for heartbeats and arrivals: "12 s ago", "4 min ago", "3 h ago", "2 d ago". */
export function timeAgo(iso?: string, now = Date.now()) {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/**
 * Feed state as the operator needs it: Live, Recorded (demo footage), Connecting,
 * Degraded (reconnecting) or Offline. Derived from the player, never from config.
 */
export type FeedBadgeState = "connecting" | "live" | "reconnecting" | "disconnected" | "unavailable" | "simulated";
export function FeedBadge({ state }: { state: FeedBadgeState }) {
  if (state === "live")
    return <span className="badge font-medium text-signal-300" style={{ background: "var(--signal-tint)", borderColor: "var(--signal-border)" }}><span aria-hidden className="live-dot text-signal-400 scale-75" />Live</span>;
  if (state === "simulated")
    return <span className="badge font-medium text-slate-200 border-slate-600"><span aria-hidden className="w-1.5 h-1.5 rounded-full bg-slate-300" />Recorded</span>;
  if (state === "connecting")
    return <span className="badge font-medium text-slate-300 border-slate-700"><span aria-hidden className="w-2.5 h-2.5 rounded-full border-2 border-slate-600 border-t-slate-200 animate-progress-spin" />Connecting</span>;
  if (state === "reconnecting")
    return <span className="badge font-medium text-sys-fault border-dashed" style={{ borderColor: "var(--fault-border)", background: "var(--fault-tint)" }}><span aria-hidden className="w-1.5 h-1.5 rounded-full bg-sys-fault" />Degraded</span>;
  return <span className="badge font-medium text-sys-fault border-dashed" style={{ borderColor: "var(--fault-border)", background: "var(--fault-tint)" }}><span aria-hidden className="w-1.5 h-1.5 rounded-full border border-sys-fault" />Offline</span>;
}

/**
 * Undo for one-click workflow actions (acknowledge, resolve). Shows for 8 s, then commits.
 * Keeps human control without a confirmation dialog on every click.
 */
export function UndoToast({ message, onUndo, onDone }: { message: string; onUndo: () => void; onDone: () => void }) {
  const [paused, setPaused] = useState(false);
  // Times out after 8 s, but never while the pointer or keyboard focus is on it (WCAG 2.2.1).
  useEffect(() => {
    if (paused) return;
    const t = window.setTimeout(onDone, 8000);
    return () => window.clearTimeout(t);
  }, [message, onDone, paused]);
  // "u" undoes from anywhere (not while typing), so keyboard users need not travel to the toast.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "u" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.body.dataset.gPending === "1") return;
      e.preventDefault();
      onUndo();
      onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onUndo, onDone]);
  // Portalled to <body>: while a sheet or dialog is open the app root is inert, and a toast
  // inside it could be neither seen above the backdrop, clicked, nor announced.
  return createPortal(
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="fixed z-[60] bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-4 rounded-lg border border-slate-700 pl-4 pr-2 py-2 text-ui text-slate-100 animate-fade-in max-w-[calc(100vw-2rem)]"
      style={{ background: "var(--surface-raised)", boxShadow: "var(--shadow-overlay)" }}
    >
      <span className="min-w-0 truncate">{message}</span>
      <button type="button" className="btn btn-sm btn-ghost text-cyan-300 shrink-0" onClick={() => { onUndo(); onDone(); }}>
        Undo <kbd className="num text-meta text-slate-400 ml-1 max-md:hidden">u</kbd>
      </button>
    </div>,
    document.body
  );
}

const KEEP_UPPER = new Set(["AI", "PTZ", "RGB", "CCTV", "ID", "GPS", "IR", "UAV"]);
const keepsCase = (w: string) => /\d/.test(w) || KEEP_UPPER.has(w.toUpperCase());
/**
 * Display-only sentence case for data stored in capitals (alert titles).
 * Tokens containing digits (P-024, CAM-01, A-04, INC-2026-0003) and known acronyms keep their case.
 * Stored values are never changed.
 */
export function sentenceCase(text: string) {
  let first = true;
  return text.replace(/[A-Za-z0-9][A-Za-z0-9-]*/g, word => {
    const out = keepsCase(word) ? word.toUpperCase() : first ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word.toLowerCase();
    first = false;
    return out;
  });
}
/** Display-only title case for proper names such as cameras: "ALPHA GATE NORTH" -> "Alpha Gate North". */
export function titleCase(text: string) {
  return text.replace(/[A-Za-z0-9][A-Za-z0-9-]*/g, w => (keepsCase(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));
}

/** IBVAP mark: coverage arcs over a horizon line. Neutral geometry, no emblem. */
export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <span aria-hidden style={{ width: size, height: size, background: "linear-gradient(160deg, var(--color-cyan-900), var(--surface-raised))", boxShadow: "inset 0 1px 0 var(--hover)" }} className="relative shrink-0 rounded-[11px] flex items-center justify-center border border-[var(--color-cyan-700)]">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
        <path d="M4 16.5a8 8 0 0 1 16 0" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M7.5 16.5a4.5 4.5 0 0 1 9 0" stroke="var(--accent)" strokeOpacity="0.55" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M3 19h18" stroke="var(--color-slate-300)" strokeOpacity="0.45" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="12" cy="16.5" r="1.6" fill="var(--color-signal-500)" />
      </svg>
    </span>
  );
}

/**
 * The one on/off switch. On: accent track, white knob. Off: white track with a 3:1 outline and
 * a slate knob, so the state reads without colour. Touch: an invisible 44px region (index.css).
 */
export function Switch({
  checked, onChange, disabled, label, labelledBy, describedBy, title,
}: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      title={title}
      disabled={disabled}
      onClick={onChange}
      className={`relative w-10 h-6 rounded-full border shrink-0 transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${checked ? "bg-cyan-600 border-cyan-600" : "bg-[var(--surface)] border-slate-600"}`}
    >
      <span aria-hidden className={`absolute top-1/2 -translate-y-1/2 rounded-full transition-[left,width,height] duration-150 ${checked ? "w-[18px] h-[18px] bg-white shadow-sm" : "w-3.5 h-3.5 bg-slate-500"}`} style={{ left: checked ? "calc(100% - 20px)" : "4px" }} />
    </button>
  );
}
