import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Bell, BellOff, ArrowRight, ShieldCheck } from "lucide-react";
import type { Alert } from "../types";
import { useOperations, findIncidentForAlert } from "../hooks/useOperations";
import { useSettings, updateSetting } from "../hooks/useSettings";
import { usePermission } from "../hooks/useAuth";
import { useListKeys } from "../hooks/useListKeys";
import { SeverityBadge, StatusBadge, EmptyState, GuardedButton, PageHeader, Panel, Segmented, Switch, UndoToast, humanize, sentenceCase } from "../components/ui";
import { THREAT, workflowTone } from "../lib/semantics";
import { formatDateTime } from "../lib/time";

type SevFilter = "ALL" | "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
const SEV_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };

export default function ThreatIntelligence() {
  const nav = useNavigate();
  const { alerts, setAlerts, incidents } = useOperations();
  const { alertSound } = useSettings();
  const [params] = useSearchParams();
  const focusId = params.get("alert");
  const [sev, setSev] = useState<SevFilter>("ALL");

  // Workflow: ACTIVE → ACKNOWLEDGED (seen) → INVESTIGATING (owned) → RESOLVED. Any non-ACTIVE state counts as acknowledged.
  const [undo, setUndo] = useState<{ message: string; previous: Alert } | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);
  const VERB: Record<string, string> = { ACKNOWLEDGED: "Acknowledged", INVESTIGATING: "Investigating", RESOLVED: "Resolved" };
  // HIGH and CRITICAL alerts need a written resolution, like incidents; lower severities resolve in one click with undo.
  const [resolving, setResolving] = useState<string | null>(null);
  const [resolution, setResolution] = useState("");
  const needsReason = (a: Alert) => a.severity === "CRITICAL" || a.severity === "HIGH";
  const updateAlert = (id: string, status: Alert["status"], note?: string) => {
    const previous = alerts.find(a => a.id === id);
    setAlerts(prev => prev.map(a => a.id === id ? { ...a, status, acknowledged: true, ...(note ? { resolution: note } : {}) } : a));
    if (previous) setUndo({ message: `${VERB[status] ?? humanize(status)}: ${sentenceCase(previous.title)}`, previous });
  };

  // Deep link (?alert=id) scrolls to and focuses that alert.
  useEffect(() => {
    if (!focusId) return;
    const el = document.getElementById(`alert-${focusId}`);
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }, [focusId]);

  const bySeverity = (a: Alert) => sev === "ALL" || a.severity === sev;
  const sorted = [...alerts].filter(bySeverity).sort((a, b) =>
    (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9) || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  const groups: { id: string; title: string; hint: string; items: Alert[] }[] = [
    { id: "needs-ack", title: "Needs acknowledgement", hint: "Nobody has seen these yet", items: sorted.filter(a => !a.acknowledged) },
    { id: "in-progress", title: "In progress", hint: "Seen or being investigated", items: sorted.filter(a => a.acknowledged && a.status !== "RESOLVED") },
    { id: "closed", title: "Closed", hint: "Resolved", items: sorted.filter(a => a.status === "RESOLVED") },
  ];
  const { can } = usePermission();
  const [notice, setNotice] = useState("");
  const rowIds = groups.flatMap(g => g.items.map(a => a.id));
  const { rowProps } = useListKeys(rowIds, {
    onAcknowledge: id => {
      const a = alerts.find(x => x.id === id);
      if (!a) return;
      if (a.acknowledged) { setNotice(`${sentenceCase(a.title)} is already acknowledged.`); return; }
      if (!can("alerts.ack")) { setNotice("Your role cannot acknowledge alerts (alerts.ack)."); return; }
      setNotice("");
      updateAlert(id, "ACKNOWLEDGED");
    },
  });
  const sevCount = (s: SevFilter) => alerts.filter(a => (s === "ALL" || a.severity === s) && a.status !== "RESOLVED").length;

  const nextStep = (a: Alert, criticalOpen: boolean) => {
    if (!a.acknowledged)
      return (
        <GuardedButton permission="alerts.ack" onClick={() => updateAlert(a.id, "ACKNOWLEDGED")} aria-label={`Acknowledge ${sentenceCase(a.title)}`} className={`btn btn-sm ${criticalOpen ? "btn-critical" : "btn-secondary"}`}>
          Acknowledge
        </GuardedButton>
      );
    if (a.status === "ACKNOWLEDGED" || a.status === "ACTIVE")
      return (
        <GuardedButton permission="alerts.investigate" onClick={() => updateAlert(a.id, "INVESTIGATING")} aria-label={`Investigate ${sentenceCase(a.title)}`} className="btn btn-sm btn-secondary">
          Investigate
        </GuardedButton>
      );
    return null;
  };

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1400px] mx-auto">
      <PageHeader
        title="Threat Intelligence"
        description="Every AI alert, grouped by whether someone has handled it. Most severe first."
        actions={
          // Same "Critical alert sound" preference as Settings, with the same switch.
          <div className="flex items-center gap-3 min-h-9">
            {alertSound ? <Bell size={15} className="text-slate-400" aria-hidden /> : <BellOff size={15} className="text-slate-400" aria-hidden />}
            <span id="ti-sound-label" className="text-ui text-slate-200">Critical alert sound</span>
            <Switch labelledBy="ti-sound-label" checked={alertSound} onChange={() => updateSetting("alertSound", !alertSound)} />
          </div>
        }
      />

      <p className="text-xs text-slate-400 max-md:sr-only" aria-live="polite">
        {notice || <>Keyboard: <kbd className="num text-xs">j</kbd>/<kbd className="num text-xs">k</kbd> to move between alerts, <kbd className="num text-xs">a</kbd> to acknowledge, <kbd className="num text-xs">?</kbd> for all shortcuts.</>}
      </p>

      <div className="max-sm:w-full">
        <Segmented<SevFilter>
          label="Filter by severity (open alerts)"
          value={sev}
          onChange={setSev}
          options={(["ALL", "CRITICAL", "HIGH", "MEDIUM", "LOW"] as const).map(s => ({
            value: s,
            count: sevCount(s),
            label: s === "ALL" ? "All open" : (
              <><span aria-hidden className="w-2 h-2 rounded-full" style={{ background: THREAT[s] }} />{humanize(s)}</>
            ),
          }))}
        />
      </div>

      {alerts.length === 0 ? (
        <div className="panel"><EmptyState icon={ShieldCheck} title="No alerts" detail="New detections will appear here, most severe first." /></div>
      ) : (
        groups.map(g => (
          <Panel key={g.id} title={g.title} meta={`${g.items.length} · ${g.hint}`} titleId={`group-${g.id}`}>
            {g.items.length === 0 ? (
              <p className="px-4 py-5 text-ui text-slate-400">
                {g.id === "needs-ack" ? "Every alert has been acknowledged." : g.id === "in-progress" ? "No alert is being worked on. Alerts move here once someone acknowledges them." : "No alert has been resolved yet. Resolved alerts move here, with their resolution note."}
              </p>
            ) : (
              <ul className="divide-y divide-slate-800" aria-labelledby={`group-${g.id}`}>
                {g.items.map((alert, idx) => {
                  const criticalOpen = !alert.acknowledged && alert.severity === "CRITICAL";
                  const incident = findIncidentForAlert(alert, incidents);
                  const closed = alert.status === "RESOLVED";
                  return (
                    <li
                      key={alert.id}
                      id={`alert-${alert.id}`}
                      {...rowProps(alert.id, g.id === groups.find(x => x.items.length)?.id ? idx : idx + 1)}
                      className={`px-4 py-3.5 aria-[current=true]:bg-[var(--surface-selected)] grid gap-x-4 gap-y-2 md:grid-cols-[96px_minmax(0,1fr)_auto] items-start outline-offset-[-2px] ${focusId === alert.id ? "bg-[var(--surface-selected)]" : ""}`}
                      style={criticalOpen ? { background: "var(--critical-tint)", boxShadow: "inset 0 0 0 1px var(--critical-border)" } : undefined}
                    >
                      <div className="flex md:flex-col items-start gap-1.5">
                        <SeverityBadge level={alert.severity} emphasis={criticalOpen} />
                        {alert.acknowledged && !closed && <StatusBadge status={alert.status} tone={workflowTone(alert.status)} />}
                      </div>
                      <div className="min-w-0">
                        <h3 className={`text-sm leading-5 ${closed ? "text-slate-300 font-normal" : "text-slate-50 font-semibold"}`}>{sentenceCase(alert.title)}</h3>
                        <p className="mt-1 text-ui text-slate-300 max-w-[80ch]">{alert.description}</p>
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-400">
                          <span className="num text-xs">{alert.camera_id}</span>
                          {alert.sector && <span>Sector <span className="num text-xs">{alert.sector}</span></span>}
                          {alert.tracking_id && <span>Track <span className="num text-xs">{alert.tracking_id}</span></span>}
                          {alert.confidence ? <span>Detection confidence <span className="num text-xs">{alert.confidence}%</span></span> : null}
                          <time className="num text-xs" dateTime={alert.timestamp}>{formatDateTime(alert.timestamp)}</time>
                        </div>
                        {closed && alert.resolution && <p className="mt-1.5 text-xs text-slate-300">Resolution: {alert.resolution}</p>}
                        {resolving === alert.id && (
                          <form
                            className="mt-3 space-y-2 max-w-xl"
                            onSubmit={e => { e.preventDefault(); if (resolution.trim()) { updateAlert(alert.id, "RESOLVED", resolution.trim()); setResolving(null); } }}
                          >
                            <label htmlFor={`resolve-${alert.id}`} className="field-label">Resolution note <span className="text-slate-400 font-normal">(required for {humanize(alert.severity).toLowerCase()} alerts)</span></label>
                            <textarea id={`resolve-${alert.id}`} autoFocus rows={2} value={resolution} onChange={e => setResolution(e.target.value)} className="field resize-none" />
                            <div className="flex gap-2">
                              <button type="submit" disabled={!resolution.trim()} className="btn btn-sm btn-primary">Resolve alert</button>
                              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setResolving(null)}>Cancel</button>
                            </div>
                          </form>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 md:grid md:grid-cols-[7.5rem_5rem_9.5rem] md:justify-items-end">
                        {nextStep(alert, criticalOpen) ?? <span className="hidden md:block" />}
                        {closed ? <span className="hidden md:block" /> : (
                          <GuardedButton
                            permission="alerts.resolve"
                            onClick={() => (needsReason(alert) ? (setResolving(alert.id), setResolution("")) : updateAlert(alert.id, "RESOLVED"))}
                            aria-label={`Resolve ${sentenceCase(alert.title)}`}
                            aria-expanded={needsReason(alert) ? resolving === alert.id : undefined}
                            className="btn btn-sm btn-ghost"
                          >
                            {needsReason(alert) ? "Resolve…" : "Resolve"}
                          </GuardedButton>
                        )}
                        {incident ? (
                          <button type="button" onClick={() => nav(`/incidents?open=${incident.incident_code}`)} className="link num">
                            {incident.incident_code}<ArrowRight size={13} aria-hidden />
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">No incident linked</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        ))
      )}
      {undo && (
        <UndoToast
          message={undo.message}
          onUndo={() => setAlerts(prev => prev.map(a => (a.id === undo.previous.id ? undo.previous : a)))}
          onDone={clearUndo}
        />
      )}
    </div>
  );
}
