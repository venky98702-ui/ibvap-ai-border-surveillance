import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { DEMO_ALERTS, DEMO_INCIDENTS, DEMO_TRACKED_OBJECTS, DEMO_ZONES } from "../services/demoData";
import type { Alert, Incident, TrackedObject, Zone, AlertSeverity, RiskLevel, ZoneType } from "../types";
import { useAuth } from "./useAuth";
import { api, type ApiAlert, type ApiIncident, type ApiZone } from "../services/api";

function toFrontendAlert(a: ApiAlert): Alert {
  return {
    id: a.id,
    camera_id: a.cameraId || "CAM-01",
    severity: a.severity as AlertSeverity,
    title: a.title,
    description: a.description || (a.reasons ? a.reasons.join(", ") : ""),
    status: a.status as Alert["status"],
    acknowledged: a.status !== "ACTIVE",
    tracking_id: a.trackEdgeId,
    risk_level: (a.severity === "CRITICAL" ? "CRITICAL" : a.severity === "HIGH" ? "HIGH" : a.severity === "MEDIUM" ? "MEDIUM" : "LOW") as RiskLevel,
    sector: "A-04",
    confidence: a.confidence ? Math.round(a.confidence * 100) : 90,
    timestamp: a.occurredAt || a.createdAt,
    incident_id: a.incidentId,
    etag: a.etag,
  };
}

function toFrontendIncident(i: ApiIncident): Incident {
  return {
    id: i.id,
    incident_code: i.code,
    camera_id: "CAM-01",
    camera_name: "ALPHA GATE NORTH",
    sector: "A-04",
    timestamp: i.createdAt,
    object_type: "person",
    tracking_id: "P-021",
    confidence: 95,
    threat_type: i.threatType || "Restricted Zone Intrusion",
    risk_score: i.riskScore || 90,
    risk_level: i.riskLevel as RiskLevel,
    status: i.status as Incident["status"],
    operator: i.assignedTo || i.leadInvestigator || "—",
    notes: "",
    ai_reasons: [i.summary || "Security perimeter event"],
    timeline: [
      { time: i.createdAt, event: "Incident created", status: "done" },
    ],
    created_at: i.createdAt,
    resolved_at: i.resolvedAt,
  };
}

function toFrontendZone(z: ApiZone): Zone {
  return {
    id: z.id,
    name: z.name,
    type: z.type as ZoneType,
    camera_id: z.cameraId,
    sector: "A-04",
    risk_weight: z.riskWeight,
    active: z.active,
    points: z.polygon || [{ x: 0, y: 0 }],
    version: z.version,
    loiter_seconds: z.loiterSeconds,
  };
}

interface Operations {
  alerts: Alert[];
  setAlerts: Dispatch<SetStateAction<Alert[]>>;
  incidents: Incident[];
  setIncidents: Dispatch<SetStateAction<Incident[]>>;
  tracks: TrackedObject[];
  setTracks: Dispatch<SetStateAction<TrackedObject[]>>;
  zones: Zone[];
  setZones: Dispatch<SetStateAction<Zone[]>>;
  demoStep: number;
  setDemoStep: Dispatch<SetStateAction<number>>;
  demoLog: string[];
  setDemoLog: Dispatch<SetStateAction<string[]>>;
  resetOperations: () => void;
  // Live actions with optimistic updates
  acknowledgeAlertLive: (alertId: string) => Promise<void>;
  resolveAlertLive: (alertId: string, resolution: string) => Promise<void>;
  createIncidentLive: (summary: string, threatType?: string) => Promise<void>;
}

const OperationsContext = createContext<Operations | null>(null);

export function OperationsProvider({ children }: { children: ReactNode }) {
  const { isDemo, user } = useAuth();

  const [alerts, setAlerts] = useState<Alert[]>(DEMO_ALERTS);
  const [incidents, setIncidents] = useState<Incident[]>(DEMO_INCIDENTS);
  const [tracks, setTracks] = useState<TrackedObject[]>(DEMO_TRACKED_OBJECTS);
  const [zones, setZones] = useState<Zone[]>(DEMO_ZONES);
  const [demoStep, setDemoStep] = useState(0);
  const [demoLog, setDemoLog] = useState<string[]>([]);

  // In live mode, sync with API and SSE stream
  useEffect(() => {
    if (isDemo || !user) {
      setAlerts(DEMO_ALERTS);
      setIncidents(DEMO_INCIDENTS);
      setTracks(DEMO_TRACKED_OBJECTS);
      setZones(DEMO_ZONES);
      return;
    }

    let active = true;

    async function loadLiveData() {
      try {
        const [alertsRes, incsRes, zonesRes] = await Promise.all([
          api.getAlerts({ limit: 50 }).catch(() => ({ items: [] })),
          api.getIncidents({ limit: 50 }).catch(() => ({ items: [] })),
          api.getZones().catch(() => ({ items: [] })),
        ]);

        if (!active) return;

        if (alertsRes.items?.length > 0) {
          setAlerts(alertsRes.items.map(toFrontendAlert));
        }
        if (incsRes.items?.length > 0) {
          setIncidents(incsRes.items.map(toFrontendIncident));
        }
        if (zonesRes.items?.length > 0) {
          setZones(zonesRes.items.map(toFrontendZone));
        }
      } catch (err) {
        console.warn("Failed to load initial live data:", err);
      }
    }

    loadLiveData();

    // Subscribe to SSE event stream
    const unsubscribe = api.subscribeToEvents(
      (ev) => {
        if (!active) return;
        if (ev.kind === "alert.raise" || ev.kind === "alert.status") {
          const alert = toFrontendAlert(ev.alert || ev);
          setAlerts((prev) => {
            const idx = prev.findIndex((a) => a.id === alert.id);
            if (idx >= 0) {
              const updated = [...prev];
              updated[idx] = { ...updated[idx], ...alert };
              return updated;
            }
            return [alert, ...prev];
          });
        } else if (ev.kind === "track.upsert") {
          const t = ev.track;
          if (t) {
            setTracks((prev) => {
              const idx = prev.findIndex((tr) => tr.tracking_id === t.edgeTrackId);
              const trackItem: TrackedObject = {
                tracking_id: t.edgeTrackId,
                object_type: t.objectClass || "person",
                camera_id: ev.cameraId || "CAM-01",
                zone: t.currentZoneId || "RESTRICTED",
                confidence: Math.round((t.maxConfidence || 0.9) * 100),
                risk_level: t.riskLevel || "HIGH",
                status: t.status === "ACTIVE" ? "ACTIVE" : "LOST",
                first_seen: t.firstSeenAt,
                last_seen: t.lastSeenAt,
                threat_score: t.threatScore || 85,
              };
              if (idx >= 0) {
                const updated = [...prev];
                updated[idx] = trackItem;
                return updated;
              }
              return [trackItem, ...prev];
            });
          }
        }
      },
      (err) => {
        console.warn("SSE stream connection issue, retrying...", err);
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [isDemo, user]);

  const resetOperations = useCallback(() => {
    setAlerts(DEMO_ALERTS);
    setIncidents(DEMO_INCIDENTS);
    setTracks(DEMO_TRACKED_OBJECTS);
    setDemoStep(0);
    setDemoLog([]);
  }, []);

  const acknowledgeAlertLive = useCallback(
    async (alertId: string) => {
      // Optimistic update
      setAlerts((prev) =>
        prev.map((a) => (a.id === alertId ? { ...a, status: "ACKNOWLEDGED", acknowledged: true } : a))
      );

      if (!isDemo) {
        try {
          await api.acknowledgeAlert(alertId);
        } catch (err) {
          console.warn("API acknowledge error, falling back:", err);
        }
      }
    },
    [isDemo]
  );

  const resolveAlertLive = useCallback(
    async (alertId: string, resolution: string) => {
      setAlerts((prev) =>
        prev.map((a) => (a.id === alertId ? { ...a, status: "RESOLVED", acknowledged: true } : a))
      );

      if (!isDemo) {
        try {
          await api.resolveAlert(alertId, resolution);
        } catch (err) {
          console.warn("API resolve error, falling back:", err);
        }
      }
    },
    [isDemo]
  );

  const createIncidentLive = useCallback(
    async (summary: string, threatType: string = "Restricted Zone Intrusion") => {
      if (!isDemo) {
        try {
          const inc = await api.createIncident({
            siteId: user?.sites?.[0] || "00000000-0000-4000-8000-00000000a004",
            riskLevel: "CRITICAL",
            riskScore: 92,
            threatType,
            summary,
          });
          setIncidents((prev) => [toFrontendIncident(inc), ...prev]);
        } catch (err) {
          console.warn("API incident creation error:", err);
        }
      }
    },
    [isDemo, user]
  );

  /*
   * Domain rule: an alert belongs to its incident. When the incident is closed (RESOLVED or
   * FALSE_POSITIVE), its alerts are closed too. Derived rather than written, so every view
   * (Threat Intelligence, map, tiles, badges) agrees, and reopening or undoing the incident
   * brings its alerts back with it. Raw alert state is never overwritten here.
   */
  const reconciledAlerts = useMemo(
    () =>
      alerts.map((a) => {
        const inc = findIncidentForAlert(a, incidents);
        if (!inc || (inc.status !== "RESOLVED" && inc.status !== "FALSE_POSITIVE") || a.status === "RESOLVED") return a;
        return {
          ...a,
          status: "RESOLVED" as const,
          acknowledged: true,
          resolution: a.resolution ?? `Closed with incident ${inc.incident_code} (${inc.status === "FALSE_POSITIVE" ? "false positive" : "resolved"})`,
        };
      }),
    [alerts, incidents]
  );

  const value = useMemo<Operations>(
    () => ({
      alerts: reconciledAlerts,
      setAlerts,
      incidents,
      setIncidents,
      tracks,
      setTracks,
      zones,
      setZones,
      demoStep,
      setDemoStep,
      demoLog,
      setDemoLog,
      resetOperations,
      acknowledgeAlertLive,
      resolveAlertLive,
      createIncidentLive,
    }),
    [
      reconciledAlerts,
      incidents,
      tracks,
      zones,
      demoStep,
      demoLog,
      resetOperations,
      acknowledgeAlertLive,
      resolveAlertLive,
      createIncidentLive,
    ]
  );

  return <OperationsContext.Provider value={value}>{children}</OperationsContext.Provider>;
}

export function useOperations() {
  const ops = useContext(OperationsContext);
  if (!ops) throw new Error("useOperations must be used inside <OperationsProvider>");
  return ops;
}

export function findIncidentForAlert(alert: Alert, incidents: Incident[]) {
  return (
    incidents.find(
      (i) => alert.incident_id && (i.id === alert.incident_id || i.incident_code === alert.incident_id)
    ) ?? incidents.find((i) => alert.tracking_id && i.tracking_id === alert.tracking_id)
  );
}

export function useCameraZones(cameraId: string) {
  const zones = useContext(OperationsContext)?.zones ?? DEMO_ZONES;
  return useMemo(() => zones.filter((z) => z.camera_id === cameraId), [zones, cameraId]);
}
