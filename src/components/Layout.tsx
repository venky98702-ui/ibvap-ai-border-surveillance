import { Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Hexagon, ScanEye, Zap, TriangleAlert, Lock, Cctv, ChartColumn, Shapes, Map as MapIcon, Activity, Settings,
  Menu, X, LogOut, ChevronLeft, ChevronRight, Keyboard, MonitorUp,
} from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import { SystemStatusProvider, useSystemStatus } from "../hooks/useSystemStatus";
import { sentenceCase, titleCase } from "./ui";
import { DEMO_CAMERAS, DEMO_SYSTEM_HEALTH } from "../services/demoData";
import { OperationsProvider, useOperations } from "../hooks/useOperations";
import { Modal, useFocusTrap } from "./Modal";
import { BrandMark, Kbd } from "./ui";
import { formatTime, formatWeekday } from "../lib/time";

type NavItem = { path: string; label: string; icon: ComponentType<{ size?: number; strokeWidth?: number }>; exact?: boolean; key: string };

// Grouped by what the operator is doing: watching, investigating, maintaining.
const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "Monitor",
    items: [
      { path: "/", label: "Command Center", icon: Hexagon, exact: true, key: "c" },
      { path: "/surveillance", label: "Live Surveillance", icon: ScanEye, key: "s" },
      { path: "/map", label: "Border Map", icon: MapIcon, key: "m" },
    ],
  },
  {
    title: "Investigate",
    items: [
      { path: "/threat-intelligence", label: "Threat Intelligence", icon: Zap, key: "t" },
      { path: "/incidents", label: "Incidents", icon: TriangleAlert, key: "i" },
      { path: "/evidence", label: "Evidence Vault", icon: Lock, key: "e" },
      { path: "/analytics", label: "Analytics", icon: ChartColumn, key: "a" },
    ],
  },
  {
    title: "Infrastructure",
    items: [
      { path: "/cameras", label: "Camera Network", icon: Cctv, key: "n" },
      { path: "/zones", label: "Virtual Zones", icon: Shapes, key: "z" },
      { path: "/health", label: "System Health", icon: Activity, key: "h" },
    ],
  },
];
const SETTINGS_ITEM: NavItem = { path: "/settings", label: "Settings", icon: Settings, key: "," };
const ALL_NAV_ITEMS = [...NAV_GROUPS.flatMap(g => g.items), SETTINGS_ITEM];

/**
 * Reports standing equipment faults to the header: every camera that is not
 * ONLINE (including intentionally offline ones such as CAM-06) and every
 * backend service that is not healthy. Live feed drops are reported by the
 * feeds themselves.
 */
function FleetFaultReporter() {
  const { setFault } = useSystemStatus();
  useEffect(() => {
    const ids: string[] = [];
    for (const cam of DEMO_CAMERAS) {
      if (cam.status === "ONLINE") continue;
      const id = `fleet:camera:${cam.camera_id}`;
      ids.push(id);
      setFault(id, `${cam.camera_id} ${cam.status.toLowerCase()}`);
    }
    const services: [string, string][] = [
      ["AI engine", DEMO_SYSTEM_HEALTH.ai_engine],
      ["API server", DEMO_SYSTEM_HEALTH.api_server],
      ["Database", DEMO_SYSTEM_HEALTH.database],
      ["WebSocket", DEMO_SYSTEM_HEALTH.websocket],
    ];
    for (const [name, status] of services) {
      if (status === "ONLINE" || status === "CONNECTED") continue;
      const id = `fleet:service:${name}`;
      ids.push(id);
      setFault(id, `${name} ${status.toLowerCase()}`);
    }
    return () => ids.forEach(id => setFault(id, null));
  }, [setFault]);
  return null;
}

function SystemClock() {
  const [time, setTime] = useState(new Date());
  useEffect(() => {
    const t = window.setInterval(() => setTime(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="hidden lg:flex shrink-0 items-center gap-2 h-8 px-2.5 rounded-lg border border-slate-800 bg-[var(--surface)]">
      <span className="font-mono text-ui text-slate-100">{formatTime(time)}</span>
      <span className="text-xs text-slate-500 hidden lg:inline">
        {formatWeekday(time)}
      </span>
    </div>
  );
}

/** Shown while a lazily loaded page chunk downloads. */
function PageLoading() {
  return (
    <div role="status" className="p-6 space-y-4" aria-label="Loading">
      <div className="h-6 w-48 rounded-md bg-slate-800/70 animate-pulse-cyan" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map(i => <div key={i} className="h-24 rounded-xl bg-slate-900 border border-slate-800 animate-pulse-cyan" />)}
      </div>
      <div className="h-64 rounded-xl bg-slate-900 border border-slate-800 animate-pulse-cyan" />
    </div>
  );
}

/** Header status: only "online" when no component has reported a fault. */
function SystemStatusIndicator() {
  const { faults } = useSystemStatus();
  if (faults.length === 0) {
    return (
      <div role="status" className="flex items-center gap-2 h-8 px-2.5 rounded-full border min-w-0" style={{ background: "var(--signal-tint)", borderColor: "var(--signal-border)" }}>
        <span aria-hidden className="live-dot text-signal-400" />
        <span className="text-xs font-medium text-signal-300 truncate">All systems operational</span>
      </div>
    );
  }
  const summary = faults.map(f => f.label).join(" · ");
  // The pill is a link (it opens System Health), so it keeps the link role. Fault changes are
  // announced by a separate polite status region next to it.
  return (
    <>
    <span role="status" className="sr-only">{`Degraded: ${faults.length} fault${faults.length > 1 ? "s" : ""}. ${summary}`}</span>
    <NavLink to="/health" className="flex shrink-0 xl:shrink items-center gap-2 h-8 px-2.5 rounded-full border border-dashed xl:min-w-0 hover:bg-[var(--hover)] transition-colors" title={summary} style={{ borderColor: "var(--fault-border)", background: "var(--fault-tint)" }}>
      <span aria-hidden className="w-2 h-2 rounded-full bg-sys-fault shrink-0" />
      <span className="text-xs font-semibold text-sys-fault whitespace-nowrap">
        Degraded<span className="hidden sm:inline"> · {faults.length} fault{faults.length > 1 ? "s" : ""}</span>
      </span>{" "}
      <span className="text-xs text-slate-400 hidden xl:inline whitespace-nowrap">
        <span className="first-letter:uppercase inline-block max-w-[16rem] truncate align-bottom">{faults[0].label}</span>
        {faults.length > 1 && <span className="text-slate-500"> +{faults.length - 1} more</span>}
      </span>
      {/* The name is the visible text plus the full list (WCAG 2.5.3: the visible label stays in the name). */}
      <span className="sr-only">. {summary}. Opens System Health</span>
    </NavLink>
    </>
  );
}

/** The console's data: operations store, fault reporting. Shared by the desk console and the wall view. */
export function ConsoleProviders({ children }: { children: React.ReactNode }) {
  return (
    <SystemStatusProvider>
      <OperationsProvider>
        <FleetFaultReporter />
        {children}
      </OperationsProvider>
    </SystemStatusProvider>
  );
}

export default function Layout() {
  return (
    <ConsoleProviders>
      <LayoutShell />
    </ConsoleProviders>
  );
}

function LayoutShell() {
  const { user, signOut, isDemo } = useAuth();
  const nav = useNavigate();
  // Below 1280px the sidebar starts as an icon rail so tables keep their width.
  const [collapsed, setCollapsed] = useState(() => typeof window !== "undefined" && window.innerWidth < 1280);
  const { alerts, incidents, zones } = useOperations();
  const { setFault } = useSystemStatus();

  // Announce each NEW unacknowledged critical to assistive technology, on every page.
  const [announcement, setAnnouncement] = useState("");
  const seenCritical = useRef<Set<string> | null>(null);
  useEffect(() => {
    const open = alerts.filter(a => !a.acknowledged && a.severity === "CRITICAL");
    if (seenCritical.current === null) { seenCritical.current = new Set(open.map(a => a.id)); return; }
    const fresh = open.filter(a => !seenCritical.current!.has(a.id));
    open.forEach(a => seenCritical.current!.add(a.id));
    if (fresh.length) setAnnouncement(`New critical alert: ${sentenceCase(fresh[0].title)}, ${fresh[0].camera_id}, sector ${fresh[0].sector ?? "unknown"}.`);
  }, [alerts]);

  // A paused restricted or critical zone means detection is off there: report it as a system fault.
  useEffect(() => {
    const paused = zones.filter(z => !z.active && (z.type === "RESTRICTED" || z.type === "CRITICAL"));
    setFault("zones:paused", paused.length ? `Detection paused: ${paused.map(z => titleCase(z.name)).join(", ")}` : null);
    return () => setFault("zones:paused", null);
  }, [zones, setFault]);
  const unackedCritical = alerts.filter(a => !a.acknowledged && a.severity === "CRITICAL").length;
  const openAlertCount = alerts.filter(a => !a.acknowledged).length;
  const newIncidents = incidents.filter(i => i.status === "NEW").length;
  const navCount: Record<string, { n: number; critical: boolean }> = {
    "/threat-intelligence": { n: openAlertCount, critical: unackedCritical > 0 },
    "/incidents": { n: newIncidents, critical: incidents.some(i => i.status === "NEW" && i.risk_level === "CRITICAL") },
  };
  // Below md the sidebar is an off-canvas drawer; on md+ it is the docked sidebar.
  const [mobileOpen, setMobileOpen] = useState(false);
  const showLabels = !collapsed || mobileOpen;
  const asideRef = useRef<HTMLElement>(null);

  // The phone drawer is modal: focus stays inside, Escape closes, focus returns to the menu button.
  useFocusTrap(asideRef, mobileOpen, () => setMobileOpen(false));

  const [showShortcuts, setShowShortcuts] = useState(false);

  // Keyboard navigation for long shifts: "g" then a letter jumps to a page; "?" lists the keys.
  useEffect(() => {
    let pending = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "?") { e.preventDefault(); setShowShortcuts(true); return; }
      // While "g" is pending, list shortcuts (j/k/a) stand down: see hooks/useListKeys.ts.
      if (e.key === "g" && !pending) {
        document.body.dataset.gPending = "1";
        pending = window.setTimeout(() => { pending = 0; delete document.body.dataset.gPending; }, 1200);
        return;
      }
      if (pending) {
        window.clearTimeout(pending);
        pending = 0;
        const item = ALL_NAV_ITEMS.find(i => i.key === e.key.toLowerCase());
        if (item) { e.preventDefault(); nav(item.path); }
        // Cleared after this event has reached every listener, so a list cannot also act on it.
        window.setTimeout(() => { delete document.body.dataset.gPending; }, 0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  const handleSignOut = async () => {
    await signOut();
    nav("/login");
  };

  const location = useLocation();
  const current = ALL_NAV_ITEMS.find(i => (i.exact ? location.pathname === i.path : location.pathname.startsWith(i.path) && i.path !== "/"))
    ?? ALL_NAV_ITEMS[0];
  const currentGroup = NAV_GROUPS.find(g => g.items.includes(current))?.title ?? "System";
  const initial = user?.full_name?.[0]?.toUpperCase() || user?.email?.[0]?.toUpperCase() || "O";

  const renderLink = ({ path, label, icon: Icon, exact }: NavItem) => (
    <NavLink
      key={path}
      to={path}
      end={exact}
      className={({ isActive }) =>
        `group relative flex items-center gap-3 h-10 rounded-[10px] text-ui transition-colors ${showLabels ? "px-3" : "justify-center"} ${
          isActive
            ? "text-cyan-300 font-semibold bg-[var(--surface)] shadow-[inset_0_0_0_1px_var(--line),0_1px_2px_rgba(16,24,40,0.06)]"
            : "text-slate-300 hover:text-slate-50 hover:bg-[var(--hover)]"
        }`
      }
      title={showLabels ? undefined : label}
      aria-label={showLabels ? undefined : navCount[path]?.n ? `${label}, ${navCount[path].n} need attention${navCount[path].critical ? ", including critical" : ""}` : label}
      onClick={() => setMobileOpen(false)}
    >
      {({ isActive }) => (
        <>
          <span aria-hidden className={`shrink-0 flex ${isActive ? "text-cyan-400" : "text-slate-400 group-hover:text-slate-200"}`}>
            <Icon size={18} strokeWidth={1.75} />
          </span>
          {showLabels && <span className="truncate">{label}</span>}
          {navCount[path]?.n > 0 && (
            showLabels ? (
              <span className={`ml-auto num text-meta min-w-5 h-5 px-1.5 rounded-full inline-flex items-center justify-center ${navCount[path].critical ? "bg-red-600 text-white font-semibold" : "bg-slate-700 text-slate-200 font-medium"}`} aria-label={`${navCount[path].n} need attention${navCount[path].critical ? ", including critical" : ""}`}>
                {navCount[path].n}
              </span>
            ) : (
              // Icon rail (1024–1279px and collapsed): a readable count, not a colour-only dot.
              <span
                className={`absolute -top-0.5 right-0.5 num text-[10px] font-semibold leading-none min-w-[18px] h-[18px] px-1 rounded-full inline-flex items-center justify-center ring-2 ring-[var(--rail)] ${navCount[path].critical ? "bg-red-600 text-white" : "bg-slate-700 text-slate-200"}`}
                aria-label={`${navCount[path].n} need attention${navCount[path].critical ? ", including critical" : ""}`}
              >
                {navCount[path].n > 99 ? "99+" : navCount[path].n}
              </span>
            )
          )}
        </>
      )}
    </NavLink>
  );

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      {/* Mobile drawer backdrop */}
      {mobileOpen && (
        <div aria-hidden className="fixed inset-0 z-30 bg-[var(--scrim)] md:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Sidebar */}
      <aside
        ref={asideRef}
        id="app-sidebar"
        aria-label="Primary navigation"
        {...(mobileOpen ? { role: "dialog", "aria-modal": true } : {})}
        className={`fixed inset-y-0 left-0 z-40 md:static md:z-auto md:translate-x-0 flex flex-col border-r border-slate-800 transition-[width,transform] duration-300 shrink-0 ${
          // Closed phone drawer: off-screen AND out of the tab order / accessibility tree.
          mobileOpen ? "translate-x-0" : "-translate-x-full max-md:invisible"
        }`}
        style={{ width: showLabels ? 252 : 68, background: "var(--rail)" }}
      >
        {/* Brand */}
        <div className={`flex items-center gap-3 h-16 border-b border-slate-800 ${showLabels ? "px-4" : "justify-center px-2"}`}>
          <BrandMark />
          {showLabels && (
            <div className="min-w-0">
              <div className="text-title font-semibold text-slate-50 leading-tight tracking-tight" style={{ fontFamily: "var(--font-display)" }}>IBVAP</div>
              <div className="text-xs text-slate-400 leading-tight">Border intelligence console</div>
            </div>
          )}
          <button
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="ml-auto w-9 h-9 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-50 hover:bg-[var(--hover)] transition-colors md:hidden"
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        {/* Nav */}
        <nav className={`flex-1 overflow-y-auto py-3 ${showLabels ? "px-3" : "px-2"}`}>
          {NAV_GROUPS.map((group, gi) => (
            <div key={group.title} className={gi > 0 ? "mt-6" : ""}>
              {showLabels ? (
                <div className="label-caps px-3 mb-2">{group.title}</div>
              ) : (
                gi > 0 && <div aria-hidden className="mx-2 mb-3 h-px bg-slate-800" />
              )}
              <div className="space-y-0.5">{group.items.map(renderLink)}</div>
            </div>
          ))}
        </nav>

        {/* Footer: settings, collapse, user */}
        <div className={`border-t border-slate-800 py-3 space-y-0.5 ${showLabels ? "px-3" : "px-2"}`}>
          {renderLink(SETTINGS_ITEM)}
          <button
            onClick={() => setCollapsed(c => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            className={`hidden md:flex items-center gap-3 w-full h-9 rounded-lg text-ui text-slate-400 hover:text-slate-100 hover:bg-[var(--hover)] transition-colors ${showLabels ? "px-2.5" : "justify-center"}`}
          >
            <span aria-hidden className="flex text-slate-500">{collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}</span>
            {showLabels && <span>Collapse</span>}
          </button>
        </div>
        <div className={`border-t border-slate-800 p-3 ${showLabels ? "" : "flex justify-center"}`}>
          <div className={`flex items-center gap-2.5 ${showLabels ? "rounded-xl p-2.5 border border-slate-800" : ""}`} style={showLabels ? { background: "var(--surface)" } : undefined}>
            <div aria-hidden className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-xs font-semibold text-white" style={{ background: "var(--accent)" }}>
              {initial}
            </div>
            {showLabels && (
              <div className="flex-1 min-w-0">
                <div className="text-ui text-slate-100 truncate leading-tight">{user?.full_name || user?.email}</div>
                <div className="flex items-center gap-1.5 text-xs text-slate-400 leading-tight mt-0.5">
                  <span className="capitalize">{user?.role?.toLowerCase()}</span>
                  {isDemo && <span>· Demo</span>}
                </div>
              </div>
            )}
            {showLabels && (
              <button type="button" onClick={handleSignOut} className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-50 hover:bg-[var(--hover)] transition-colors" title="Sign out" aria-label="Sign out">
                <LogOut size={16} aria-hidden />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main area */}
      {/* Inert while the phone drawer is open so nothing behind it can be clicked or tabbed to. */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0" inert={mobileOpen || undefined}>
        {/* Top bar */}
        <header className="flex items-center justify-between gap-3 px-4 sm:px-7 h-16 border-b border-slate-800 shrink-0" style={{ background: "var(--surface)" }}>
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              aria-controls="app-sidebar"
              aria-expanded={mobileOpen}
              className="md:hidden -ml-1 w-9 h-9 flex items-center justify-center rounded-lg border border-slate-800 text-slate-300 hover:bg-[var(--hover)] transition-colors"
            >
              <Menu size={18} aria-hidden />
            </button>
            <nav aria-label="Breadcrumb" className="hidden lg:flex items-center gap-1.5 text-ui min-w-0">
              <span className="text-slate-500">{currentGroup}</span>
              <ChevronRight size={14} className="text-slate-600 shrink-0" aria-hidden />
              <span className="text-slate-100 font-medium truncate" aria-current="page">{current.label}</span>
            </nav>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            {unackedCritical > 0 && (
              <NavLink
                to="/threat-intelligence"
                className="flex shrink-0 items-center gap-2 h-8 px-2.5 rounded-full border text-xs font-semibold text-red-100 whitespace-nowrap hover:bg-red-500/30 transition-colors"
                style={{ background: "var(--critical-wash)", borderColor: "var(--critical-line)" }}
                aria-label={`${unackedCritical} critical alert${unackedCritical > 1 ? "s" : ""} unacknowledged, open Threat Intelligence`}
              >
                <span aria-hidden className="w-2 h-2 rounded-full bg-threat-critical" />
                <span>{unackedCritical}<span> critical</span><span className="hidden xl:inline"> alert{unackedCritical > 1 ? "s" : ""} unacknowledged</span></span>
              </NavLink>
            )}
            <SystemStatusIndicator />
            {isDemo && (
              <div className="badge badge-demo shrink-0 h-8 px-2.5 rounded-full">
                <span>Demo</span><span className="hidden sm:inline">mode</span>
              </div>
            )}
            <SystemClock />
            <a href="/wall" target="_blank" rel="noopener" className="icon-btn hidden lg:inline-flex" aria-label="Open wall view in a new tab" title="Wall view: posture, sectors and the newest critical alert, sized for a wall monitor (opens a new tab)">
              <MonitorUp size={17} strokeWidth={1.75} aria-hidden />
            </a>
            <button type="button" onClick={() => setShowShortcuts(true)} className="icon-btn hidden md:inline-flex" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
              <Keyboard size={17} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        </header>

        <div role="alert" aria-live="assertive" className="sr-only">{announcement}</div>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto" style={{ background: "var(--bg)" }}>
          <Suspense fallback={<PageLoading />}>
            <Outlet />
          </Suspense>
        </main>
        {showShortcuts && (
          <Modal onClose={() => setShowShortcuts(false)} labelledBy="shortcuts-title" className="w-full max-w-md">
            <div className="panel-header">
              <h2 id="shortcuts-title" className="panel-title">Keyboard shortcuts</h2>
              <button type="button" className="icon-btn -mr-2" onClick={() => setShowShortcuts(false)} aria-label="Close shortcuts"><X size={16} aria-hidden /></button>
            </div>
            <div className="p-4">
              <p className="text-ui text-slate-400 mb-3">Press <Kbd>g</Kbd> then a letter to jump to a page. Shortcuts never fire while you are typing, and acknowledging still needs the permission.</p>
              <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-ui">
                {ALL_NAV_ITEMS.map(i => (
                  <div key={i.path} className="contents">
                    <dt className="text-slate-200">{i.label}</dt>
                    <dd className="flex gap-1 justify-end"><Kbd>g</Kbd><Kbd>{i.key}</Kbd></dd>
                  </div>
                ))}
                <div className="contents">
                  <dt className="text-slate-400 pt-3 border-t border-slate-800 col-span-2 text-xs font-medium">In Threat Intelligence and Incidents lists</dt>
                </div>
                <div className="contents"><dt className="text-slate-200">Next / previous row</dt><dd className="flex gap-1 justify-end"><Kbd>j</Kbd><Kbd>k</Kbd></dd></div>
                <div className="contents"><dt className="text-slate-200">Acknowledge selected row</dt><dd className="flex gap-1 justify-end"><Kbd>a</Kbd></dd></div>
                <div className="contents"><dt className="text-slate-200">Open selected incident</dt><dd className="flex gap-1 justify-end"><Kbd>Enter</Kbd></dd></div>
                <div className="contents"><dt className="text-slate-200">Undo the last acknowledge, resolve or zone pause</dt><dd className="flex gap-1 justify-end"><Kbd>u</Kbd></dd></div>
                <div className="contents">
                  <dt className="text-slate-200 pt-2 border-t border-slate-800">Show this list</dt>
                  <dd className="flex justify-end pt-2 border-t border-slate-800"><Kbd>?</Kbd></dd>
                </div>
              </dl>
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}
