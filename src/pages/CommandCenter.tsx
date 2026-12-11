import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { DEMO_KPI, DEMO_ALERTS, DEMO_CAMERAS } from "../services/demoData";
import { alertsToday } from "../lib/alertStats";
import type { Alert, Detection, FeedState, Incident, TrackedObject, KPIData } from "../types";
import SurveillanceVideo from "../components/SurveillanceVideo";
import { alertTransport, broadcastAlert, MAX_BROADCAST_ATTEMPTS } from "../services/alertBroadcast";
import { useReportFault } from "../hooks/useSystemStatus";
import { useOperations, findIncidentForAlert } from "../hooks/useOperations";
import { derivePosture, deriveSectors } from "../lib/posture";
import { useSettings, getSettings } from "../hooks/useSettings";
import { playCriticalAlertTone } from "../lib/alertSound";
import { SeverityBadge, Panel, PageHeader, GuardedButton, EmptyState, UndoToast, humanize, sentenceCase, titleCase } from "../components/ui";
import { threatColor, threatTextColor, THREAT, THREAT_TEXT, SYS_FAULT, INFO_FILL, type ThreatLevel } from "../lib/semantics";
import { useAuth } from "../hooks/useAuth";
import { Play, Pause, RotateCcw, ArrowRight, Check, Radio, ShieldCheck, ShieldAlert, ShieldCheck as ShieldOk } from "lucide-react";
import { formatTime } from "../lib/time";


const SEVERITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };

function LinkButton({ onClick, children, label }: { onClick: () => void; children: React.ReactNode; label?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="inline-flex items-center gap-1 h-8 px-2 -mr-2 rounded-md text-xs text-slate-400 hover:text-slate-50 hover:bg-[var(--hover)] transition-colors shrink-0">
      {children}<ArrowRight size={13} aria-hidden />
    </button>
  );
}

interface DemoStep {
  step: number;
  label: string;
  description: string;
}

/**
 * The demo follows a NEW subject. P-021 is already a baseline track with its own
 * alert and incident, so reusing that ID made the scenario collide with existing data.
 */
const DEMO_SUBJECT = "P-024";
const DEMO_HIGH_ALERT_ID = "demo-alert-warning";
const DEMO_CRITICAL_ALERT_ID = "demo-alert-critical";
const DEMO_INCIDENT_ID = "demo-incident";

const DEMO_STEPS: DemoStep[] = [
  { step: 1, label: "CAM-01 monitoring", description: "Alpha Gate North feed started" },
  { step: 2, label: `AI detects person ${DEMO_SUBJECT}`, description: "Detection confidence 96% · object type person" },
  { step: 3, label: "Person enters warning zone", description: "Risk raised to high; warning alert raised" },
  { step: 4, label: "Person enters restricted zone", description: "Intrusion detected · risk critical" },
  { step: 5, label: "Critical alert raised", description: "Alert broadcast to all operators" },
  { step: 6, label: "Behaviour classified", description: "Breaks the restricted-perimeter rule" },
  { step: 7, label: "Thermal camera activated", description: "Human heat signature detected in sector D-03" },
  { step: 8, label: "Pan-tilt-zoom tracking on", description: `Camera follows ${DEMO_SUBJECT}` },
  { step: 9, label: "Incident INC-2026-0004 opened", description: "Restricted zone intrusion recorded" },
  { step: 10, label: "Evidence and feed updated", description: "Incident linked to the critical alert" },
];

/** Where the demo subject's box sits in each zone (CAM-01 zones: SAFE 0–30, WARNING 30–60, RESTRICTED 60–100). */
const DEMO_BOX: Record<string, { x: number; y: number; width: number; height: number }> = {
  SAFE: { x: 14, y: 22, width: 10, height: 30 },
  WARNING: { x: 42, y: 20, width: 11, height: 30 },
  RESTRICTED: { x: 68, y: 18, width: 12, height: 30 },
};

const BASELINE_ALERT_IDS = new Set(DEMO_ALERTS.map(a => a.id));
const ONLINE_CAMERAS = DEMO_CAMERAS.filter(c => c.status === "ONLINE").length;

/** Insert or replace by key, newest first. Re-running a step never duplicates rows. */
function upsert<T>(list: T[], item: T, key: (t: T) => string): T[] {
  return [item, ...list.filter(x => key(x) !== key(item))];
}

/**
 * Signature: the threat posture band. One word for the situation, a six-sector strip coloured by
 * each sector's most severe open threat (violet when a camera there is faulted), and the
 * operational figures. Every value is derived from the same alerts and tracks shown below.
 */
function PostureBand({
  alerts, incidents, stats, onSector, onNavigate,
}: {
  alerts: Alert[];
  incidents: Incident[];
  stats: { label: string; value: React.ReactNode; unit?: string; detail?: string; alert?: "critical" | "fault"; flashKey?: number }[];
  onSector: () => void;
  onNavigate: (to: string) => void;
}) {
  const posture = derivePosture(alerts, incidents);
  const { top, hint, next, handled } = posture;
  const hue = top === "NONE" ? INFO_FILL : THREAT[top as ThreatLevel];
  const sectors = deriveSectors(alerts);
  // Calmer wash once handled: same word, visibly less urgent.
  const wash = handled ? "0d" : "1f";
  return (
    <section aria-label="Threat posture" className="panel overflow-hidden">
      <div className="grid grid-cols-1 md:grid-cols-[minmax(240px,0.85fr)_minmax(0,1.4fr)]">
        {/* Posture word */}
        <div className="p-5 flex items-center gap-4 border-b md:border-r border-slate-800" style={{ background: top === "NONE" ? undefined : `linear-gradient(135deg, ${hue}${wash}, transparent 70%)` }}>
          <span aria-hidden className="w-11 h-11 shrink-0 rounded-xl flex items-center justify-center self-start mt-1" style={{ background: `${hue}${wash}`, color: top === "NONE" ? hue : THREAT_TEXT[top as ThreatLevel], boxShadow: `inset 0 0 0 1px ${hue}55` }}>
            {top === "NONE" || handled ? <ShieldOk size={22} strokeWidth={1.75} /> : <ShieldAlert size={22} strokeWidth={1.75} />}
          </span>
          <div className="min-w-0">
            <div className="label-caps">Threat posture</div>
            <div className="figure text-figure leading-8 font-semibold" style={{ color: top === "NONE" ? "var(--ink)" : THREAT_TEXT[top as ThreatLevel] }}>{posture.word}</div>
            <div role="status" className={`text-xs ${posture.unacked ? "text-red-200 font-medium" : "text-slate-400"}`}>{hint}</div>
            {next && (
              <button type="button" onClick={() => onNavigate(next.to)} className={`btn btn-sm mt-2.5 ${posture.unacked ? "btn-critical" : "btn-secondary"}`}>
                {next.label}<ArrowRight size={13} aria-hidden />
              </button>
            )}
          </div>
        </div>
        {/* Sector strip */}
        <div className="p-5 border-b border-slate-800">
          <div className="flex items-baseline justify-between mb-2.5">
            <span className="label-caps">Sectors</span>
            <button type="button" onClick={onSector} className="link text-xs min-h-6">Border Map<ArrowRight size={12} aria-hidden /></button>
          </div>
          <ul className="grid grid-cols-3 sm:grid-cols-6 gap-1.5" aria-label="Sector status">
            {sectors.map(sct => {
              const c = sct.level ? THREAT[sct.level] : sct.fault ? SYS_FAULT : INFO_FILL;
              const state = sct.level ? humanize(sct.level) : sct.fault ? "Camera fault" : "Nominal";
              const word = sct.word;
              const wordColor = sct.level ? THREAT_TEXT[sct.level] : sct.fault ? SYS_FAULT : "var(--color-slate-400)";
              return (
                <li key={sct.letter}>
                  <button
                    type="button"
                    onClick={onSector}
                    title={`Sector ${sct.letter}: ${state}${sct.openCount ? `, ${sct.openCount} open alert${sct.openCount > 1 ? "s" : ""}` : ""}`}
                    className="w-full min-h-[64px] rounded-lg px-1.5 pt-2 pb-2 text-center transition-colors hover:bg-[var(--hover)]"
                    style={{ background: sct.level ? `${c}1a` : "var(--surface-tint)", boxShadow: `inset 0 0 0 1px ${c}${sct.level ? "66" : "33"}`, ...(sct.fault && !sct.level ? { boxShadow: `inset 0 0 0 1px ${c}88`, backgroundImage: `repeating-linear-gradient(135deg, ${c}14 0 4px, transparent 4px 8px)` } : {}) }}
                  >
                    <span className="sr-only">Sector </span>
                    <span className="block figure text-title font-semibold text-slate-100 leading-5">{sct.letter}</span>
                    <span className="mt-1 flex items-center justify-center gap-1 text-meta font-semibold leading-4 whitespace-nowrap" style={{ color: wordColor }}>
                      {word}{sct.openCount > 0 && <span className="num text-meta">{sct.openCount}</span>}
                    </span>
                    <span className="sr-only">{sct.openCount > 0 ? ` open alert${sct.openCount > 1 ? "s" : ""}` : ""}{sct.fault && sct.level ? ", camera fault" : ""}. Open Border Map</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        {/* Operational figures */}
        <section aria-label="Operational summary" className="grid grid-cols-2 sm:grid-cols-4 md:col-span-2 gap-px" style={{ background: "var(--line)" }}>
          {stats.map(it => {
            const critical = it.alert === "critical";
            const fault = it.alert === "fault";
            return (
              <div key={it.label} data-alert={it.alert ?? "none"} className="relative px-4 py-4 min-w-0" style={{ background: critical ? "var(--critical-wash)" : "var(--surface)" }}>
                {it.flashKey ? <div key={it.flashKey} aria-hidden className="absolute inset-0 pointer-events-none animate-kpi-escalate" /> : null}
                <div className={`label-caps sm:truncate ${critical ? "!text-red-200" : fault ? "!text-sys-fault" : ""}`}>{it.label}</div>
                <div className={`figure mt-1 text-figure leading-8 font-semibold ${critical ? "text-red-300" : "text-slate-50"}`}>
                  {it.value}{it.unit && <span className="text-sm font-normal text-slate-400 ml-0.5 font-sans">{it.unit}</span>}
                </div>
                {it.detail && <div className={`text-xs mt-0.5 truncate ${fault ? "text-sys-fault" : critical ? "text-red-200/85" : "text-slate-400"}`}>{it.detail}</div>}
              </div>
            );
          })}
        </section>
      </div>
    </section>
  );
}

export default function CommandCenter() {
  const nav = useNavigate();
  const { isDemo } = useAuth();
  // Only non-count metrics live here; every count below is derived from the data on screen.
  const [kpi, setKPI] = useState<KPIData>(DEMO_KPI);
  // Alerts, incidents, tracks and demo progress are shared with the other pages for this session.
  const { alerts, setAlerts, incidents, setIncidents, tracks, setTracks, demoStep, setDemoStep, demoLog, setDemoLog, resetOperations } = useOperations();
  const settings = useSettings();
  // A scenario left part-way (the operator navigated away) comes back paused, never silently restarted.
  const [demoRunning, setDemoRunning] = useState(() => demoStep > 0 && demoStep < DEMO_STEPS.length);
  const [demoPaused, setDemoPaused] = useState(() => demoStep > 0 && demoStep < DEMO_STEPS.length);
  const [primaryFeed, setPrimaryFeed] = useState<FeedState>("connecting");
  // Bumped on every start/reset so late async results from an earlier run are ignored.
  const demoRun = useRef(0);

  // Alerts present at first render are "known"; anything after that animates in once.
  const initialAlertIds = useRef(BASELINE_ALERT_IDS);

  /* ---- Derived KPIs: always match the lists shown below ---- */
  const primaryFeedDown = primaryFeed === "reconnecting" || primaryFeed === "disconnected";
  const liveCameras = ONLINE_CAMERAS - (primaryFeedDown ? 1 : 0);
  const activeTracks = tracks.filter(t => t.status === "ACTIVE").length;
  const criticalThreats = tracks.filter(t => t.status === "ACTIVE" && t.risk_level === "CRITICAL").length;
  // From the same alert list Threat Intelligence shows, so the two pages always agree.
  const raisedToday = alertsToday(alerts);

  // Replay a one-shot highlight on the critical KPI only when it escalates.
  const [criticalFlash, setCriticalFlash] = useState(0);
  const prevCritical = useRef(criticalThreats);
  useEffect(() => {
    if (criticalThreats > prevCritical.current) setCriticalFlash(f => f + 1);
    prevCritical.current = criticalThreats;
  }, [criticalThreats]);

  // Unacknowledged first, then by severity, then newest first.
  const sortedAlerts = [...alerts].sort((a, b) =>
    Number(a.acknowledged) - Number(b.acknowledged) ||
    (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) ||
    new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const unackedCritical = alerts.filter(a => !a.acknowledged && a.severity === "CRITICAL").length;
  const failedBroadcasts = alerts.filter(a => a.broadcast_status === "FAILED").length;

  useReportFault(
    "alerts:broadcast",
    failedBroadcasts > 0 ? `${failedBroadcasts} alert broadcast${failedBroadcasts > 1 ? "s" : ""} failed` : null
  );

  // Simulated model-confidence drift (not a count, so it is not derived from the lists).
  // Settings → "Simulated live metrics" switches it off.
  useEffect(() => {
    if (!settings.simulatedMetrics) return;
    const t = setInterval(() => {
      setKPI(k => ({
        ...k,
        avg_confidence: Math.max(82, Math.min(97, k.avg_confidence + (Math.random() - 0.5) * 2)),
      }));
    }, 5000);
    return () => clearInterval(t);
  }, [settings.simulatedMetrics]);

  /** Deliver an alert to other operators and record the outcome on the alert itself. */
  const sendBroadcast = useCallback(async (alert: Alert) => {
    const run = demoRun.current;
    const patch = (fields: Partial<Alert>) =>
      setAlerts(prev => prev.map(a => (a.id === alert.id ? { ...a, ...fields } : a)));
    patch({ broadcast_status: "PENDING", broadcast_error: undefined, broadcast_mode: alertTransport.mode, broadcast_attempt: 1 });
    try {
      const receipt = await broadcastAlert(alert, {
        onAttempt: attempt => { if (demoRun.current === run) patch({ broadcast_attempt: attempt }); },
      });
      if (demoRun.current === run) patch({ broadcast_status: "SENT", broadcast_receipt: receipt.deliveryId });
    } catch (error) {
      if (demoRun.current === run) {
        patch({ broadcast_status: "FAILED", broadcast_error: error instanceof Error ? error.message : "Delivery failed" });
      }
    }
  }, [setAlerts]);

  const raiseAlert = useCallback((raised: Alert) => {
    // Settings → "Auto-acknowledge LOW alerts".
    const alert: Alert = raised.severity === "LOW" && getSettings().autoAckLow
      ? { ...raised, acknowledged: true, status: "ACKNOWLEDGED" }
      : raised;
    setAlerts(prev => upsert(prev, alert, a => a.id));
    if (alert.severity === "CRITICAL") playCriticalAlertTone();
    void sendBroadcast(alert);
  }, [sendBroadcast, setAlerts]);

  const updateSubject = (fields: Partial<TrackedObject>) =>
    setTracks(prev => prev.map(t => (t.tracking_id === DEMO_SUBJECT ? { ...t, ...fields, last_seen: new Date().toISOString() } : t)));

  /** Apply one scenario step. Each step is idempotent: running it twice leaves the same state. */
  const runDemoStep = useCallback((step: number) => {
    const s = DEMO_STEPS[step];
    if (!s) return;
    setDemoLog(prev => [`[STEP ${s.step}] ${s.label}`, ...prev].slice(0, 20));
    const now = new Date().toISOString();

    switch (step) {
      case 1:
        setTracks(prev => upsert(prev, {
          tracking_id: DEMO_SUBJECT, object_type: "person", camera_id: "CAM-01", zone: "SAFE", confidence: 96,
          risk_level: "LOW", status: "ACTIVE", first_seen: now, last_seen: now, threat_score: 18,
        }, t => t.tracking_id));
        break;
      case 2:
        updateSubject({ zone: "WARNING", risk_level: "HIGH", threat_score: 71 });
        raiseAlert({
          id: DEMO_HIGH_ALERT_ID, camera_id: "CAM-01", severity: "HIGH", title: `WARNING ZONE ENTRY — ${DEMO_SUBJECT}`,
          description: `${DEMO_SUBJECT} entered the warning buffer at Alpha Gate North.`,
          status: "ACTIVE", acknowledged: false, tracking_id: DEMO_SUBJECT, risk_level: "HIGH", sector: "A-04",
          confidence: 96, timestamp: now,
        });
        break;
      case 3:
        updateSubject({ zone: "RESTRICTED", risk_level: "CRITICAL", threat_score: 94 });
        break;
      case 4:
        raiseAlert({
          id: DEMO_CRITICAL_ALERT_ID, camera_id: "CAM-01", severity: "CRITICAL", title: `CRITICAL THREAT — PERSON ${DEMO_SUBJECT} IN RESTRICTED ZONE`,
          description: `${DEMO_SUBJECT} crossed into the restricted zone at Alpha Gate North. Tracking active.`,
          status: "ACTIVE", acknowledged: false, tracking_id: DEMO_SUBJECT, risk_level: "CRITICAL", sector: "A-04",
          confidence: 96, timestamp: now,
        });
        break;
      case 5:
        updateSubject({ threat_score: 95 });
        break;
      case 8:
        setIncidents(prev => upsert(prev, {
          id: DEMO_INCIDENT_ID, incident_code: "INC-2026-0004", camera_id: "CAM-01", camera_name: "ALPHA GATE NORTH",
          sector: "A-04", timestamp: now, object_type: "person", tracking_id: DEMO_SUBJECT,
          confidence: 96, threat_type: "Restricted Zone Intrusion", risk_score: 94, risk_level: "CRITICAL",
          status: "NEW", operator: "—", ai_reasons: ["Person entered restricted zone", "Restricted zone breach", "High confidence detection"],
          timeline: [], created_at: now,
        }, i => i.id));
        break;
      case 9:
        setAlerts(prev => prev.map(a => (a.id === DEMO_CRITICAL_ALERT_ID ? { ...a, incident_id: DEMO_INCIDENT_ID } : a)));
        break;
    }
  }, [raiseAlert, setAlerts, setDemoLog, setIncidents, setTracks]);

  /** Back to the page's starting data. Used by RESET and before every run. */
  const resetToBaseline = useCallback(() => {
    demoRun.current += 1;
    setDemoRunning(false);
    setDemoPaused(false);
    resetOperations();
  }, [resetOperations]);

  const startDemo = useCallback(() => {
    resetToBaseline();
    setDemoRunning(true);
  }, [resetToBaseline]);

  useEffect(() => {
    if (!demoRunning || demoPaused) return;
    if (demoStep >= DEMO_STEPS.length) {
      setDemoRunning(false); // complete: keep the final state on screen until RESET or a new run
      return;
    }
    const t = setTimeout(() => {
      runDemoStep(demoStep);
      setDemoStep(s => s + 1);
    }, 2500);
    return () => clearTimeout(t);
  }, [demoRunning, demoPaused, demoStep, runDemoStep]);

  const demoComplete = !demoRunning && demoStep >= DEMO_STEPS.length;

  const [undo, setUndo] = useState<Alert | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);
  const acknowledgeAlert = (id: string) => {
    const previous = alerts.find(a => a.id === id);
    setAlerts(prev => prev.map(a => a.id === id ? { ...a, acknowledged: true, status: "ACKNOWLEDGED" } : a));
    if (previous) setUndo(previous);
  };

  // The video shows the demo subject exactly as the track list describes it.
  const subject = tracks.find(t => t.tracking_id === DEMO_SUBJECT && t.status === "ACTIVE");
  // Every active track on CAM-01 gets a box (a critical track without one reads as "nothing there").
  // On demo footage positions are simulated by zone, and the plates say so.
  const camTracks = tracks.filter(t => t.camera_id === "CAM-01" && t.status === "ACTIVE");
  const primaryDetections: Detection[] = camTracks.map(t => {
    const base = DEMO_BOX[t.zone] ?? DEMO_BOX.SAFE;
    // Baseline tracks sit further into their zone than the demo subject, so two boxes never stack.
    const box = t.tracking_id === DEMO_SUBJECT ? base : { ...base, x: Math.min(base.x + 14, 100 - base.width - 2), y: base.y + 8 };
    return {
      id: `det-${t.tracking_id}`, camera_id: "CAM-01", object_type: t.object_type, confidence: t.confidence,
      tracking_id: t.tracking_id, bounding_box: box, zone: t.zone, risk_level: t.risk_level, timestamp: t.last_seen,
    };
  });

  const mainCamera = DEMO_CAMERAS[0];

  const stepShown = Math.min(demoStep, DEMO_STEPS.length);
  const openAlerts = sortedAlerts.filter(a => !a.acknowledged);
  const handledAlerts = sortedAlerts.filter(a => a.acknowledged);

  const renderAlert = (alert: Alert) => {
    const isCriticalOpen = !alert.acknowledged && alert.severity === "CRITICAL";
    const isNew = !initialAlertIds.current.has(alert.id);
    const linkedIncident = findIncidentForAlert(alert, incidents);
    return (
      <li
        key={alert.id}
        className={`rounded-lg border p-3 transition-[background-color,border-color] duration-300 ${isNew && isCriticalOpen ? "animate-alert-arrive" : ""}`}
        style={
          isCriticalOpen
            ? { background: "var(--critical-tint)", borderColor: "var(--critical-border)" }
            : alert.acknowledged
            ? { borderColor: "transparent" }
            : { background: "var(--surface-raised)", borderColor: "var(--line)" }
        }
      >
        <div className="flex items-center gap-2">
          <SeverityBadge level={alert.severity} emphasis={isCriticalOpen} />
          <span className="num text-xs text-slate-400">{alert.camera_id}</span>
          <time dateTime={alert.timestamp} className="num text-xs text-slate-400 ml-auto shrink-0">{formatTime(alert.timestamp)}</time>
        </div>
        <div className={`mt-2 leading-snug ${alert.acknowledged ? "text-ui text-slate-300" : isCriticalOpen ? "text-sm font-semibold text-slate-50" : "text-ui font-medium text-slate-100"}`}>
          {sentenceCase(alert.title)}
        </div>
        <div className={`text-xs mt-1 ${isCriticalOpen ? "text-red-100/80" : "text-slate-400"}`}>
          Sector <span className="num text-xs">{alert.sector}</span>{alert.tracking_id && <> · Track <span className="num text-xs">{alert.tracking_id}</span></>}
        </div>
        {alert.broadcast_status === "PENDING" && (
          <div role="status" className="flex items-center gap-1.5 text-xs text-slate-300 mt-2">
            <span aria-hidden className="w-3 h-3 rounded-full border-2 border-slate-600 border-t-slate-200 animate-progress-spin" />
            {alert.broadcast_mode === "simulated" ? "Simulating broadcast…" : "Broadcasting to operators…"}
            {(alert.broadcast_attempt ?? 1) > 1 && <span className="text-slate-400"> attempt {alert.broadcast_attempt}/{MAX_BROADCAST_ATTEMPTS}</span>}
          </div>
        )}
        {alert.broadcast_status === "SENT" && alert.broadcast_mode === "simulated" && (
          <div className="text-xs text-slate-400 mt-2">Simulated broadcast · not sent (no alert backend)</div>
        )}
        {alert.broadcast_status === "SENT" && alert.broadcast_mode !== "simulated" && (
          <div className="inline-flex items-center gap-1 text-xs text-cyan-300 mt-2"><Radio size={12} aria-hidden />Delivered to operators</div>
        )}
        {alert.broadcast_status === "FAILED" && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 mt-2 px-2.5 py-2 rounded-md border border-dashed" style={{ borderColor: "var(--fault-border)", background: "var(--rail)" }}>
            <span className="text-xs text-sys-fault">
              <span className="font-semibold">Broadcast failed.</span>
              <span className="text-slate-300" title={alert.broadcast_error || undefined}> Other operators were not notified of this alert. Retry, or tell them directly.</span>
            </span>
            <GuardedButton
              permission="alerts.broadcast"
              onClick={() => void sendBroadcast(alert)}
              aria-label={`Retry broadcast of ${alert.title}`}
              className="btn btn-sm text-sys-fault border-[var(--fault-border)] hover:bg-[var(--hover)]"
            >
              Retry
            </GuardedButton>
          </div>
        )}
        <div className="flex items-center gap-2 mt-3">
          {!alert.acknowledged ? (
            <GuardedButton
              permission="alerts.ack"
              onClick={() => acknowledgeAlert(alert.id)}
              aria-label={`Acknowledge ${alert.severity.toLowerCase()} alert: ${alert.title}`}
              className={`btn btn-sm ${isCriticalOpen ? "btn-critical" : "btn-secondary"}`}
            >
              Acknowledge
            </GuardedButton>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-400"><Check size={13} aria-hidden />{humanize(alert.status)}</span>
          )}
          {linkedIncident ? (
            <button
              type="button"
              onClick={() => nav(`/incidents?open=${linkedIncident.incident_code}`)}
              aria-label={`Open incident ${linkedIncident.incident_code} for ${alert.title}`}
              className="link ml-auto num"
            >
              {linkedIncident.incident_code}<ArrowRight size={13} aria-hidden />
            </button>
          ) : (
            <span className="ml-auto text-xs text-slate-400">No incident linked</span>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="p-4 sm:p-6 space-y-5 min-h-full max-w-[1800px] mx-auto">
      <PageHeader
        title="Command Center"
        description={<>What needs attention now across every sector. <span className="text-slate-400">Average detection confidence <span className="num text-xs text-slate-300">{Math.round(kpi.avg_confidence)}%</span> · uptime <span className="num text-xs text-slate-300">{kpi.uptime_pct.toFixed(1)}%</span></span></>}
        actions={isDemo && (
          <>
            {demoRunning && (
              <button type="button" onClick={() => setDemoPaused(p => !p)} className="btn btn-neutral">
                {demoPaused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
                {demoPaused ? "Resume" : "Pause"}
              </button>
            )}
            {(demoRunning || demoStep > 0) && (
              <button type="button" onClick={resetToBaseline} className="btn btn-neutral">
                <RotateCcw size={14} aria-hidden />Reset
              </button>
            )}
            {!demoRunning && (
              <button type="button" onClick={startDemo} className="btn btn-secondary">
                <Play size={14} aria-hidden />
                {demoComplete ? "Run demo again" : "Run demo scenario"}
              </button>
            )}
          </>
        )}
      />

      {/* Demo progress (demo sessions only) */}
      {isDemo && (demoRunning || demoStep > 0) && (
        <section aria-label="Demo scenario progress" className="panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="badge badge-demo">Demo</span>
              <span className="text-ui font-medium text-slate-100 truncate">
                {stepShown > 0 ? DEMO_STEPS[stepShown - 1]?.label : "Starting scenario…"}
              </span>
            </div>
            <span role="status" className={`inline-flex items-center gap-1.5 text-xs font-medium ${demoComplete || demoPaused ? "text-slate-300" : "text-cyan-300"}`}>
              {demoComplete ? "Complete" : demoPaused ? "Paused" : "Running"} · step {stepShown} of {DEMO_STEPS.length}
            </span>
          </div>
          <div className="flex gap-1" aria-hidden>
            {DEMO_STEPS.map((_, i) => (
              <div key={i} className={`h-1 flex-1 rounded-full transition-colors duration-500 ${i < stepShown ? "bg-cyan-400" : "bg-slate-800"}`} />
            ))}
          </div>
          {stepShown > 0 && <p className="text-xs text-slate-400 mt-2.5">{DEMO_STEPS[stepShown - 1]?.description}</p>}
        </section>
      )}

      <PostureBand
        alerts={alerts}
        incidents={incidents}
        onNavigate={to => nav(to)}
        onSector={() => nav("/map")}
        stats={[
          { label: "Critical threats", value: criticalThreats, alert: unackedCritical > 0 ? "critical" : undefined, flashKey: criticalFlash, detail: unackedCritical > 0 ? `${unackedCritical} not acknowledged` : criticalThreats > 0 ? "All acknowledged" : "None active" },
          { label: "Unacknowledged alerts", value: openAlerts.length, detail: `${raisedToday} raised today` },
          { label: "Active tracks", value: activeTracks },
          { label: "Live cameras", value: liveCameras, unit: ` / ${DEMO_CAMERAS.length}`, alert: liveCameras < DEMO_CAMERAS.length ? "fault" : undefined, detail: liveCameras < DEMO_CAMERAS.length ? `${DEMO_CAMERAS.length - liveCameras} not live` : "All live" },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(300px,340px)] xl:grid-cols-[minmax(0,1fr)_400px] gap-4 xl:gap-5 items-start">
        {/* Threat feed leads on narrow screens: the most urgent item is never below the fold. */}
        <div className="space-y-5 order-first lg:order-none lg:col-start-2 lg:row-start-1">
          <Panel
            title="Threat feed"
            meta={<span className="inline-flex items-center gap-1.5 text-cyan-300"><span aria-hidden className="live-dot text-signal-400" />Live</span>}
            /* The critical count lives in the top-bar pill and the Critical stat; not repeated here. */
          >
            <div className="max-h-[36rem] overflow-y-auto p-2">
              {openAlerts.length === 0 && (
                <EmptyState icon={ShieldCheck} title="No open alerts" detail="New detections appear here, most severe first." />
              )}
              {openAlerts.length > 0 && (
                <ul className="space-y-1.5" aria-label="Open alerts">{openAlerts.map(renderAlert)}</ul>
              )}
              {handledAlerts.length > 0 && (
                <>
                  <h3 className="px-1 pt-4 pb-1.5 text-xs font-medium text-slate-400">Acknowledged · {handledAlerts.length}</h3>
                  <ul className="space-y-0.5" aria-label="Acknowledged alerts">{handledAlerts.map(renderAlert)}</ul>
                </>
              )}
            </div>
          </Panel>

          <Panel title="Recent incidents" actions={<LinkButton onClick={() => nav("/incidents")}>View all</LinkButton>}>
            <ul className="p-2">
              {incidents.slice(0, 4).map(inc => (
                <li key={inc.id}>
                  <button type="button" className="block w-full text-left px-3 py-2.5 rounded-lg hover:bg-[var(--hover)] transition-colors" onClick={() => nav(`/incidents?open=${inc.incident_code}`)}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-ui font-medium text-slate-100 truncate">{sentenceCase(inc.threat_type)}</span>
                      <SeverityBadge level={inc.risk_level} />
                    </span>
                    <span className="block num text-xs text-slate-400 mt-1">
                      {inc.incident_code} · {inc.camera_id} · {humanize(inc.status)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>

          {isDemo && demoLog.length > 0 && (
            <Panel title="Demo event log">
              <ol className="p-4 max-h-48 overflow-y-auto space-y-2">
                {demoLog.map((log, i) => (
                  <li key={i} className={`num text-xs ${i === 0 ? "text-slate-100" : "text-slate-400"}`}>{log}</li>
                ))}
              </ol>
            </Panel>
          )}
        </div>

        {/* Primary feed and tracks: their own column so the video never stretches to the feed's height. */}
        <div className="space-y-5 min-w-0 lg:col-start-1 lg:row-start-1">
        <Panel
          title="Primary feed"
          meta={<span className="num text-xs">{mainCamera.camera_id} · {titleCase(mainCamera.name)}</span>}
          actions={
            <>
              {primaryFeedDown ? (
                <span className="text-xs font-semibold text-sys-fault whitespace-nowrap">{primaryFeed === "reconnecting" ? "Reconnecting" : "No signal"}</span>
              ) : null}
              <LinkButton onClick={() => nav("/surveillance")}>All feeds</LinkButton>
            </>
          }
        >
          <SurveillanceVideo
            camera={mainCamera}
            detections={primaryDetections}
            showPTZ={demoStep >= 8}
            onFullscreen={() => nav("/surveillance")}
            onFeedStateChange={setPrimaryFeed}
          />
        </Panel>

        {/* Active AI tracks */}
        <Panel title="Active tracks" meta={`${activeTracks} active`}>
          <div className="overflow-x-auto">
            <table className="data-table min-w-[600px]">
              <thead>
                <tr>
                  <th scope="col" className="th pl-4">Track</th>
                  <th scope="col" className="th">Type</th>
                  <th scope="col" className="th">Camera</th>
                  <th scope="col" className="th">Zone</th>
                  <th scope="col" className="th">Risk</th>
                  <th scope="col" className="th text-right">Confidence</th>
                  <th scope="col" className="th text-right pr-4">Threat score</th>
                </tr>
              </thead>
              <tbody>
                {[...tracks].sort((a, b) => (b.threat_score ?? 0) - (a.threat_score ?? 0)).map(t => (
                  <tr key={t.tracking_id}>
                    <td className="td pl-4">
                      <span className="inline-flex items-center gap-2">
                        <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={t.status === "ACTIVE" ? { background: INFO_FILL } : { border: "1px solid var(--color-slate-500)" }} />
                        <span className="num text-slate-100">{t.tracking_id}</span>
                        {t.status !== "ACTIVE" && <span className="text-xs text-slate-400">lost</span>}
                      </span>
                    </td>
                    <td className="td text-slate-300 capitalize">{t.object_type}</td>
                    <td className="td num text-slate-300">{t.camera_id}</td>
                    <td className="td text-slate-300">{humanize(t.zone)}</td>
                    <td className="td"><SeverityBadge level={t.risk_level} /></td>
                    <td className="td num text-right text-slate-300">{t.confidence}%</td>
                    <td className="td pr-4">
                      {t.threat_score !== undefined && (
                        <span className="flex items-center gap-2.5 justify-end">
                          <span aria-hidden className="hidden sm:block w-16 h-1 rounded-full bg-slate-800 overflow-hidden">
                            <span className="block h-full rounded-full" style={{ width: `${t.threat_score}%`, background: threatColor(t.risk_level) }} />
                          </span>
                          <span className="num font-semibold w-6 text-right" style={{ color: threatTextColor(t.risk_level) }}>{t.threat_score}</span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        </div>
      </div>
      {undo && (
        <UndoToast
          message={`Acknowledged: ${sentenceCase(undo.title)}`}
          onUndo={() => setAlerts(prev => prev.map(a => (a.id === undo.id ? undo : a)))}
          onDone={clearUndo}
        />
      )}
    </div>
  );
}
