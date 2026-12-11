import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Search, X, FileImage, SearchX } from "lucide-react";
import type { Alert, Incident, IncidentStatus } from "../types";
import { Modal } from "../components/Modal";
import { useOperations, findIncidentForAlert } from "../hooks/useOperations";
import { useAuth, usePermission } from "../hooks/useAuth";
import { useListKeys } from "../hooks/useListKeys";
import { DEMO_EVIDENCE } from "../services/demoData";
import { SeverityBadge, StatusBadge, EmptyState, GuardedButton, PageHeader, Segmented, Timeline, Meter, UndoToast, humanize, titleCase, sentenceCase } from "../components/ui";
import { threatColor, threatTextColor, workflowTone } from "../lib/semantics";
import { formatDateTime, formatTime, formatTimeShort } from "../lib/time";

type StatusFilter = "ALL" | "NEW" | "ACKNOWLEDGED" | "INVESTIGATING" | "CLOSED";
type SortKey = "time" | "risk";
const RISK_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const isClosed = (s: IncidentStatus) => s === "RESOLVED" || s === "FALSE_POSITIVE";

/**
 * "Close incident" disclosure: the two closing outcomes behind one trigger, so the sheet has a
 * single primary action. Escape or a click outside collapses it (the sheet stays open).
 */
/** True below the md breakpoint (767px). Used to move sheet actions into thumb reach. */
function useIsPhone() {
  const query = "(max-width: 767px)";
  const [match, setMatch] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return match;
}

function CloseIncidentMenu({ onPick }: { onPick: (status: "RESOLVED" | "FALSE_POSITIVE") => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const el = panel.current;
    const dismiss = () => { setOpen(false); wrap.current?.querySelector<HTMLElement>("button")?.focus(); };
    document.addEventListener("mousedown", outside);
    el?.addEventListener("dismiss", dismiss);
    el?.querySelector<HTMLElement>("button")?.focus();
    return () => { document.removeEventListener("mousedown", outside); el?.removeEventListener("dismiss", dismiss); };
  }, [open]);
  return (
    <div ref={wrap} className="relative">
      <GuardedButton permission="incidents.resolve" className="btn btn-neutral" aria-expanded={open} aria-controls="close-incident-options" onClick={() => setOpen(o => !o)}>
        Close incident<ChevronDown size={14} aria-hidden className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </GuardedButton>
      {open && (
        <div
          ref={panel}
          id="close-incident-options"
          data-dismiss-on-escape
          className="absolute left-0 top-full mt-1 z-20 w-64 rounded-lg border border-slate-700 p-1 animate-fade-in"
          style={{ background: "var(--surface-raised)", boxShadow: "var(--shadow-overlay)" }}
        >
          <button type="button" className="w-full text-left rounded-md px-3 py-2 hover:bg-[var(--hover)]" onClick={() => { setOpen(false); onPick("RESOLVED"); }}>
            <span className="block text-ui font-medium text-slate-100">Resolve…</span>
            <span className="block text-xs text-slate-400">The threat was real and has been handled</span>
          </button>
          <button type="button" className="w-full text-left rounded-md px-3 py-2 hover:bg-[var(--hover)]" onClick={() => { setOpen(false); onPick("FALSE_POSITIVE"); }}>
            <span className="block text-ui font-medium text-slate-100">Mark false positive…</span>
            <span className="block text-xs text-slate-400">The detection was wrong; nothing happened</span>
          </button>
        </div>
      )}
    </div>
  );
}

function IncidentDetail({
  incident, onClose, onNotes, onStatus, onAcknowledge, onAckAlert,
}: {
  incident: Incident; onClose: () => void; onNotes: (notes: string) => void; onStatus: (status: IncidentStatus, note?: string) => void;
  /** Acknowledge the incident; with includeAlerts, also its unacknowledged source alerts. */
  onAcknowledge: (includeAlerts: boolean) => void;
  onAckAlert: (alertId: string) => void;
}) {
  const { can, reason: lacks } = usePermission();
  const canInc = can("incidents.update");
  const canAlert = can("alerts.ack");
  const nav = useNavigate();
  // Alerts and incidents are acknowledged separately (alerts.ack vs incidents.update), so the
  // sheet shows the source alerts' own state instead of implying one covers the other.
  const { alerts } = useOperations();
  const sourceAlerts = alerts.filter(a => findIncidentForAlert(a, [incident])?.id === incident.id);
  const unackedSources = sourceAlerts.filter(a => !a.acknowledged);
  const [closing, setClosing] = useState<null | "RESOLVED" | "FALSE_POSITIVE">(null);
  // Acknowledging the source alerts too is the default; unticking it acknowledges the incident only.
  const [withAlerts, setWithAlerts] = useState(true);
  const offerAlerts = canInc && canAlert && unackedSources.length > 0;
  const [reason, setReason] = useState("");
  const evidence = DEMO_EVIDENCE.filter(e => e.incident_id === incident.incident_code);
  const riskText = threatTextColor(incident.risk_level);

  // Phones: the workflow actions sit in a sticky footer, in thumb reach. Rendered once, never duplicated.
  const isPhone = useIsPhone();
  const workflow = (isClosed(incident.status) && !closing) ? null : (
    <>
        {/* Workflow actions: one primary next step, closing actions secondary and gated. */}
      {!isClosed(incident.status) && !closing && (
        <div className="px-5 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            {incident.status === "NEW" && (
              <GuardedButton permission="incidents.update" className="btn btn-primary" onClick={() => onAcknowledge(offerAlerts && withAlerts)}>
                Acknowledge incident
              </GuardedButton>
            )}
            {incident.status === "ACKNOWLEDGED" && (
              <GuardedButton permission="incidents.update" className="btn btn-primary" onClick={() => onStatus("INVESTIGATING")}>Start investigation</GuardedButton>
            )}
            <CloseIncidentMenu onPick={setClosing} />
          </div>
          {/* The whole label row is the click target: 32px tall on desktop, 44px on phones. */}
          {incident.status === "NEW" && offerAlerts && (
            <label className="mt-1.5 -ml-1 px-1 flex items-center gap-2.5 min-h-8 max-md:min-h-11 rounded-md text-ui text-slate-200 cursor-pointer w-fit hover:bg-[var(--hover)]">
              <input type="checkbox" checked={withAlerts} onChange={e => setWithAlerts(e.target.checked)} className="w-[18px] h-[18px] accent-[var(--accent)]" />
              Also acknowledge {unackedSources.length} source alert{unackedSources.length > 1 ? "s" : ""}
            </label>
          )}
        </div>
      )}
      {closing && (
        <form
          className="px-5 pb-4 space-y-2"
          onSubmit={e => { e.preventDefault(); if (reason.trim()) { onStatus(closing, reason.trim()); setClosing(null); setReason(""); } }}
        >
          <label htmlFor="close-reason" className="field-label">
            {closing === "RESOLVED" ? "Resolution summary" : "Why is this a false positive?"} <span className="text-slate-400 font-normal">(required)</span>
          </label>
          <textarea id="close-reason" autoFocus rows={2} value={reason} onChange={e => setReason(e.target.value)} className="field resize-none" />
          <div className="flex gap-2">
            <button type="submit" disabled={!reason.trim()} className="btn btn-primary">{closing === "RESOLVED" ? "Resolve incident" : "Mark false positive"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setClosing(null); setReason(""); }}>Cancel</button>
          </div>
        </form>
      )}
    </>
  );

  return (
    <Modal sheet onClose={onClose} labelledBy="incident-detail-title">
      {/* Severity wash across the header (not a side stripe): the sheet says its severity before you read it. */}
      <div className="sticky top-0 z-10 border-b border-slate-800" style={{ background: `linear-gradient(180deg, ${threatColor(incident.risk_level)}1c, transparent 140px), var(--surface)` }}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div className="min-w-0">
            <div className="num text-xs text-slate-400">{incident.incident_code}</div>
            <h2 id="incident-detail-title" className="text-lg font-semibold text-slate-50 leading-7 mt-0.5">{sentenceCase(incident.threat_type)}</h2>
          </div>
          <button type="button" onClick={onClose} className="icon-btn -mr-2" aria-label="Close details"><X size={18} aria-hidden /></button>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5 pt-2 pb-3">
          <SeverityBadge level={incident.risk_level} />
          <StatusBadge status={incident.status} tone={workflowTone(incident.status)} />
          <span className="text-xs text-slate-400">Assigned to {incident.operator && incident.operator !== "—" ? incident.operator : "nobody yet"}</span>
        </div>
        {incident.status !== "NEW" && !isClosed(incident.status) && unackedSources.length > 0 && (
          <p role="status" className="mx-5 mb-3 rounded-md px-3 py-2 text-xs text-red-100 border" style={{ borderColor: "var(--critical-border)", background: "var(--critical-tint)" }}>
            {unackedSources.length} source alert{unackedSources.length > 1 ? "s are" : " is"} still unacknowledged. Acknowledging the incident does not acknowledge its alerts.
          </p>
        )}
        {incident.status === "NEW" && canInc && !canAlert && unackedSources.length > 0 && (
          <p className="mx-5 mb-3 text-xs text-slate-300">
            {lacks("alerts.ack")} Acknowledging this incident leaves its source alert{unackedSources.length > 1 ? "s" : ""} unacknowledged until an operator who can acknowledge alerts does so.
          </p>
        )}
        {!isPhone && workflow}
      </div>

      <div className="p-5 space-y-7">
        <section aria-labelledby="inc-summary">
          <h3 id="inc-summary" className="panel-title mb-3">Summary</h3>
          <dl className="kv">
            <dt>Camera</dt><dd><span className="num">{incident.camera_id}</span>{incident.camera_name && <span className="text-slate-300"> · {titleCase(incident.camera_name)}</span>}</dd>
            <dt>Sector</dt><dd className="num">{incident.sector || "—"}</dd>
            <dt>Track</dt><dd><span className="num">{incident.tracking_id}</span> <span className="text-slate-300 capitalize">· {incident.object_type}</span></dd>
            <dt>Detection confidence</dt><dd className="num">{incident.confidence}%</dd>
            <dt>Detected</dt><dd className="num">{formatDateTime(incident.timestamp)}</dd>
          </dl>
        </section>

        <section aria-labelledby="inc-ai">
          <h3 id="inc-ai" className="panel-title mb-3">AI assessment</h3>
          <div className="flex items-center gap-3 mb-3">
            <span className="num text-2xl font-semibold" style={{ color: riskText }}>{incident.risk_score}</span>
            <div className="flex-1">
              <Meter value={incident.risk_score} color={threatColor(incident.risk_level)} label="Threat score" />
              <div className="text-xs text-slate-400 mt-1">Threat score, 0–100: how strongly the AI rates this as a threat, from the reasons below. Higher is more urgent.</div>
            </div>
          </div>
          {incident.ai_reasons?.length ? (
            <ul className="space-y-1.5 text-ui text-slate-200 list-disc pl-5 marker:text-slate-500">
              {incident.ai_reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          ) : null}
          <p className="mt-3 text-ui text-slate-300 rounded-lg border border-slate-800 px-3 py-2.5" style={{ background: "var(--rail)" }}>
            Suggested next step: verify <span className="num">{incident.camera_id}</span> and notify the nearest response unit. The operator makes the final decision.
          </p>
        </section>

        <section aria-labelledby="inc-alerts">
          <h3 id="inc-alerts" className="panel-title mb-3">Source alerts <span className="text-slate-400 font-normal">· {sourceAlerts.length}</span></h3>
          {sourceAlerts.length === 0 ? (
            <p className="text-ui text-slate-400">No alert is linked to this incident.</p>
          ) : (
            <ul className="space-y-1.5">
              {sourceAlerts.map(a => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5" style={!a.acknowledged && a.severity === "CRITICAL" ? { borderColor: "var(--critical-border)", background: "var(--critical-tint)" } : { borderColor: "var(--line)" }}>
                  <SeverityBadge level={a.severity} />
                  <span className="text-ui text-slate-100 min-w-[9rem] flex-1 md:truncate">{sentenceCase(a.title)}</span>
                  {a.acknowledged ? (
                    <StatusBadge status={a.status} tone={workflowTone(a.status)} />
                  ) : incident.status === "NEW" && offerAlerts && withAlerts ? (
                    // One acknowledge control per sheet: while "Also acknowledge" is ticked, the
                    // incident's primary action covers this alert, so no second button competes with it.
                    <span className="text-xs text-slate-400">Included in Acknowledge incident</span>
                  ) : (
                    <GuardedButton
                      permission="alerts.ack"
                      className="btn btn-sm btn-neutral"
                      aria-label={`Acknowledge alert: ${sentenceCase(a.title)}`}
                      onClick={() => onAckAlert(a.id)}
                    >
                      Acknowledge alert
                    </GuardedButton>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="inc-evidence">
          <h3 id="inc-evidence" className="panel-title mb-3">Evidence <span className="text-slate-400 font-normal">· {evidence.length}</span></h3>
          {evidence.length === 0 ? (
            <p className="text-ui text-slate-400">No evidence captured for this incident yet.</p>
          ) : (
            <ul className="space-y-1.5">
              {evidence.map(ev => (
                <li key={ev.id}>
                  <button type="button" onClick={() => nav(`/evidence?open=${ev.evidence_id}`)} className="w-full flex items-center gap-3 rounded-lg border border-slate-800 px-3 py-2.5 text-left hover:border-slate-600 transition-colors">
                    <FileImage size={16} className="text-slate-400 shrink-0" aria-hidden />
                    <span className="num text-ui text-slate-100">{ev.evidence_id}</span>
                    <span className="text-xs text-slate-400 truncate">{formatTime(ev.timestamp)}</span>
                    <span className="ml-auto"><StatusBadge status={ev.operator_status} tone={workflowTone(ev.operator_status)} /></span>
                    <ChevronRight size={14} className="text-slate-500" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="inc-timeline">
          <h3 id="inc-timeline" className="panel-title mb-3">Timeline</h3>
          {incident.timeline?.length ? (
            <Timeline label="Incident timeline" items={incident.timeline.map(ev => ({ title: ev.event, time: ev.time, state: ev.status }))} />
          ) : (
            <p className="text-ui text-slate-400">No timeline events recorded yet.</p>
          )}
        </section>

        <section>
          <label htmlFor="incident-notes" className="panel-title block mb-2">Operator notes</label>
          <textarea
            id="incident-notes"
            value={incident.notes ?? ""}
            onChange={e => onNotes(e.target.value)}
            aria-describedby="incident-notes-help"
            placeholder="Observations, actions taken, hand-over notes"
            className="field resize-y"
            rows={4}
          />
          <p id="incident-notes-help" className="field-hint">Saved for this session only. No incident backend is connected.</p>
        </section>
      </div>
      {isPhone && workflow && (
        <div className="sticky bottom-0 z-10 border-t border-slate-800 pt-3 shadow-[0_-10px_24px_-14px_rgba(16,24,40,0.25)]" style={{ background: "var(--surface)" }}>
          {workflow}
        </div>
      )}
    </Modal>
  );
}

export default function Incidents() {
  const { incidents, setIncidents, alerts, setAlerts } = useOperations();
  const [undo, setUndo] = useState<{ message: string; incident?: Incident; alerts: Alert[] } | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);
  const { user } = useAuth();
  // The open incident lives in the URL (?open=INC-…) so other pages can link straight to it.
  const [params, setParams] = useSearchParams();
  const openCode = params.get("open");
  const selected = openCode ? incidents.find(i => i.incident_code === openCode) ?? null : null;
  const setSelected = (inc: Incident | null) =>
    setParams(prev => {
      const next = new URLSearchParams(prev);
      if (inc) next.set("open", inc.incident_code); else next.delete("open");
      return next;
    });

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [risk, setRisk] = useState("ALL");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "risk", dir: "asc" });

  const statusMatch = (i: Incident, f: StatusFilter) => f === "ALL" || (f === "CLOSED" ? isClosed(i.status) : i.status === f);
  const count = (f: StatusFilter) => incidents.filter(i => statusMatch(i, f)).length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = incidents.filter(i =>
      statusMatch(i, status) &&
      (risk === "ALL" || i.risk_level === risk) &&
      (!q || [i.incident_code, i.camera_id, i.tracking_id, i.threat_type, i.sector ?? ""].some(v => v.toLowerCase().includes(q)))
    );
    const dir = sort.dir === "asc" ? 1 : -1;
    return rows.sort((a, b) =>
      sort.key === "risk"
        ? dir * ((RISK_RANK[a.risk_level] ?? 9) - (RISK_RANK[b.risk_level] ?? 9)) || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        : dir * (new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
    );
  }, [incidents, query, status, risk, sort]);

  const updateStatus = (id: string, next: IncidentStatus, note?: string) => {
    const who = user?.full_name || user?.email || "Operator";
    const verb: Record<string, string> = {
      ACKNOWLEDGED: "Acknowledged", INVESTIGATING: "Investigation started", RESOLVED: "Resolved", FALSE_POSITIVE: "Marked false positive",
    };
    setIncidents(prev => prev.map(i => {
      if (i.id !== id) return i;
      const now = new Date().toISOString();
      return {
        ...i,
        status: next,
        operator: next === "ACKNOWLEDGED" || next === "INVESTIGATING" ? who : i.operator,
        resolved_at: isClosed(next) ? now : i.resolved_at,
        timeline: [
          ...(i.timeline ?? []).map(t => (t.status === "active" ? { ...t, status: "done" as const } : t)),
          { time: now, event: `${verb[next] ?? humanize(next)} by ${who}${note ? `: ${note}` : ""}`, status: next === "INVESTIGATING" ? "active" : "done" },
        ],
      };
    }));
  };

  const { can } = usePermission();
  const [notice, setNotice] = useState("");
  const { rowProps } = useListKeys(filtered.map(i => i.id), {
    onOpen: id => { const inc = incidents.find(i => i.id === id); if (inc) setSelected(inc); },
    onAcknowledge: id => {
      const inc = incidents.find(i => i.id === id);
      if (!inc) return;
      if (inc.status !== "NEW") { setNotice(`${inc.incident_code} is already ${humanize(inc.status).toLowerCase()}.`); return; }
      setNotice("");
      acknowledge(inc, true);
    },
  });

  /** Restores the exact incident and alert objects captured before the action. */
  const restore = (u: NonNullable<typeof undo>) => {
    if (u.incident) setIncidents(prev => prev.map(i => (i.id === u.incident!.id ? u.incident! : i)));
    if (u.alerts.length) setAlerts(prev => prev.map(a => u.alerts.find(x => x.id === a.id) ?? a));
  };
  const sourceAlertsOf = (inc: Incident) => alerts.filter(a => !a.acknowledged && findIncidentForAlert(a, [inc])?.id === inc.id);
  /** Acknowledge an incident; each part runs only if the role holds its own permission. */
  const acknowledge = (inc: Incident, includeAlerts: boolean) => {
    if (!can("incidents.update")) { setNotice(`${inc.incident_code}: your role cannot acknowledge incidents (incidents.update).`); return; }
    const ackAlerts = includeAlerts && can("alerts.ack") ? sourceAlertsOf(inc) : [];
    updateStatus(inc.id, "ACKNOWLEDGED");
    if (ackAlerts.length) setAlerts(prev => prev.map(a => (ackAlerts.some(x => x.id === a.id) ? { ...a, acknowledged: true, status: "ACKNOWLEDGED" } : a)));
    setUndo({
      message: `${inc.incident_code} acknowledged${ackAlerts.length ? ` with ${ackAlerts.length} alert${ackAlerts.length > 1 ? "s" : ""}` : ""}`,
      incident: inc,
      alerts: ackAlerts,
    });
  };
  const ackAlert = (alertId: string) => {
    const a = alerts.find(x => x.id === alertId);
    if (!a || !can("alerts.ack")) return;
    setAlerts(prev => prev.map(x => (x.id === alertId ? { ...x, acknowledged: true, status: "ACKNOWLEDGED" } : x)));
    setUndo({ message: `Alert acknowledged: ${sentenceCase(a.title)}`, alerts: [a] });
  };

  /** Source-alert acknowledgement at a glance: operators should not have to remember it from Threat Intelligence. */
  const AlertState = ({ inc }: { inc: Incident }) => {
    const linked = alerts.filter(a => findIncidentForAlert(a, [inc])?.id === inc.id);
    const open = linked.filter(a => !a.acknowledged);
    if (!linked.length) return <span className="text-xs text-slate-500">None</span>;
    if (!open.length) return <span className="text-xs text-slate-400">Acknowledged</span>;
    const critical = open.some(a => a.severity === "CRITICAL");
    return (
      <span className={`text-xs font-medium ${critical ? "text-red-300" : "text-amber-300"}`} title={`${open.length} source alert${open.length > 1 ? "s" : ""} not acknowledged`}>
        {open.length} open<span className="sr-only"> source alert{open.length > 1 ? "s" : ""}, not acknowledged</span>
      </span>
    );
  };

  const toggleSort = (key: SortKey) =>
    setSort(s => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "time" ? "desc" : "asc" }));
  const sortIcon = (key: SortKey) =>
    sort.key !== key ? null : sort.dir === "asc" ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />;
  const ariaSort = (key: SortKey) => (sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none") as "ascending" | "descending" | "none";

  const clearFilters = () => { setQuery(""); setStatus("ALL"); setRisk("ALL"); };

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1800px] mx-auto">
      <PageHeader
        title="Incidents"
        description={`${count("NEW")} new, ${count("ACKNOWLEDGED") + count("INVESTIGATING")} in progress. Select an incident to see its evidence and timeline.`}
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="max-w-full max-sm:w-full">
          <Segmented<StatusFilter>
            label="Filter by status"
            value={status}
            onChange={setStatus}
            options={[
              { value: "ALL", label: "All", count: count("ALL") },
              { value: "NEW", label: "New", count: count("NEW") },
              { value: "ACKNOWLEDGED", label: "Acknowledged", count: count("ACKNOWLEDGED") },
              { value: "INVESTIGATING", label: "Investigating", count: count("INVESTIGATING") },
              { value: "CLOSED", label: "Closed", count: count("CLOSED") },
            ]}
          />
        </div>
        <select aria-label="Filter by risk" value={risk} onChange={e => setRisk(e.target.value)} className="field w-auto min-h-9 py-1.5 text-ui">
          <option value="ALL">All risk levels</option>
          {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map(r => <option key={r} value={r}>{humanize(r)}</option>)}
        </select>
        <label className="relative ml-auto w-full sm:w-72">
          <span className="sr-only">Search incidents</span>
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" aria-hidden />
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search ID, camera, track, threat" className="field pl-9 text-ui" />
        </label>
      </div>

      <p className="text-xs text-slate-400 -mt-2 max-md:sr-only" aria-live="polite">
        {notice || <>Keyboard: <kbd className="num text-xs">j</kbd>/<kbd className="num text-xs">k</kbd> to move, <kbd className="num text-xs">Enter</kbd> to open, <kbd className="num text-xs">a</kbd> to acknowledge a new incident.</>}
      </p>

      <div className="panel overflow-hidden">
        {filtered.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No incidents match"
            detail="Nothing matches this status, risk level and search together."
            action={<button type="button" className="btn btn-neutral" onClick={clearFilters}>Clear filters</button>}
          />
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col" className="th pl-4" aria-sort={ariaSort("risk")}>
                      <button type="button" onClick={() => toggleSort("risk")} className="inline-flex items-center gap-1 min-h-8 hover:text-slate-50">Risk {sortIcon("risk")}</button>
                    </th>
                    <th scope="col" className="th">Incident</th>
                    <th scope="col" className="th">Status</th>
                    <th scope="col" className="th">Camera</th>
                    <th scope="col" className="th">Alerts</th>
                    {/* Track is secondary for triage (it is in the sheet); it yields its width below 1280px. */}
                    <th scope="col" className="th hidden xl:table-cell">Track</th>
                    <th scope="col" className="th text-right">Score</th>
                    <th scope="col" className="th">Assigned</th>
                    <th scope="col" className="th" aria-sort={ariaSort("time")}>
                      <button type="button" onClick={() => toggleSort("time")} className="inline-flex items-center gap-1 min-h-8 hover:text-slate-50">Detected {sortIcon("time")}</button>
                    </th>
                    <th scope="col" className="th pr-4"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((inc, idx) => (
                    <tr key={inc.id} {...rowProps(inc.id, idx)} aria-selected={selected?.id === inc.id} className="cursor-pointer aria-[current=true]:bg-[var(--surface-selected)] focus-visible:outline-offset-[-2px]" onClick={() => setSelected(inc)}>
                      <td className="td pl-4"><SeverityBadge level={inc.risk_level} /></td>
                      <td className="td">
                        <div className="font-medium text-slate-100">{sentenceCase(inc.threat_type)}</div>
                        <div className="num text-xs text-slate-400">{inc.incident_code}</div>
                      </td>
                      <td className="td"><StatusBadge status={inc.status} tone={workflowTone(inc.status)} /></td>
                      <td className="td whitespace-nowrap"><span className="num">{inc.camera_id}</span> <span className="text-slate-400">· {inc.sector}</span></td>
                      <td className="td whitespace-nowrap"><AlertState inc={inc} /></td>
                      <td className="td num text-slate-300 hidden xl:table-cell">{inc.tracking_id}</td>
                      <td className="td num text-right" style={{ color: threatTextColor(inc.risk_level) }}>{inc.risk_score}</td>
                      <td className="td text-slate-300 whitespace-nowrap">{inc.operator && inc.operator !== "—" ? inc.operator : <span className="text-slate-500">Unassigned</span>}</td>
                      <td className="td num text-slate-300 whitespace-nowrap" title={formatDateTime(inc.timestamp)}>
                        <time dateTime={inc.timestamp}>
                          <span className="hidden xl:inline">{formatDateTime(inc.timestamp, false)}</span>
                          <span className="xl:hidden" aria-hidden>{formatTimeShort(inc.timestamp)}</span>
                          <span className="xl:hidden sr-only">{formatDateTime(inc.timestamp, false)}</span>
                        </time>
                      </td>
                      <td className="td pr-4 text-right">
                        <button type="button" onClick={e => { e.stopPropagation(); setSelected(inc); }} aria-label={`Open ${inc.incident_code}`} className="icon-btn w-8 h-8">
                          <ChevronRight size={16} aria-hidden />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Phone: one row per incident, whole row opens it */}
            <ul className="md:hidden divide-y divide-slate-800">
              {filtered.map(inc => (
                <li key={inc.id}>
                  <button type="button" onClick={() => setSelected(inc)} className="w-full text-left p-4 space-y-1.5 hover:bg-[var(--hover)]">
                    <span className="flex items-center gap-2">
                      <SeverityBadge level={inc.risk_level} />
                      <StatusBadge status={inc.status} tone={workflowTone(inc.status)} />
                      <span className="num text-xs text-slate-400 ml-auto">{formatTimeShort(inc.timestamp)}</span>
                    </span>
                    <span className="block text-sm font-medium text-slate-100">{sentenceCase(inc.threat_type)}</span>
                    <span className="block num text-xs text-slate-400">{inc.incident_code} · {inc.camera_id} · {inc.tracking_id}</span>
                    <AlertState inc={inc} />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {openCode && !selected && (
        <div role="alert" className="panel flex flex-wrap items-center gap-3 p-4 text-ui text-slate-200">
          Incident <span className="num">{openCode}</span> was not found in this session.
          <button type="button" className="btn btn-neutral btn-sm ml-auto" onClick={() => setSelected(null)}>Dismiss</button>
        </div>
      )}
      {selected && (
        <IncidentDetail
          incident={selected}
          onClose={() => setSelected(null)}
          onNotes={notes => setIncidents(prev => prev.map(i => (i.id === selected.id ? { ...i, notes } : i)))}
          onStatus={(next, note) => updateStatus(selected.id, next, note)}
          onAcknowledge={includeAlerts => acknowledge(selected, includeAlerts)}
          onAckAlert={ackAlert}
        />
      )}
      {undo && <UndoToast message={undo.message} onUndo={() => restore(undo)} onDone={clearUndo} />}
    </div>
  );
}
