import type { Alert, Incident } from "../types";
import type { ThreatLevel } from "./semantics";
import { findIncidentForAlert } from "../hooks/useOperations";
import { DEMO_CAMERAS } from "../services/demoData";

/**
 * The threat posture, derived once for every view that shows it (Command Center band, wall view).
 * Same alerts in, same words out, so the desk and the wall never disagree.
 */
export const RANK: ThreatLevel[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

const WORDS: Record<string, { word: string; hint: string }> = {
  CRITICAL: { word: "Critical", hint: "A critical threat is open" },
  HIGH: { word: "Elevated", hint: "High-severity activity is open" },
  MEDIUM: { word: "Guarded", hint: "Medium or low activity only" },
  LOW: { word: "Guarded", hint: "Medium or low activity only" },
  NONE: { word: "Nominal", hint: "No open threats" },
};

export interface Posture {
  top: ThreatLevel | "NONE";
  word: string;
  /** What the operator needs to know about the alerts that set the posture. */
  hint: string;
  unacked: number;
  handled: boolean;
  investigating: boolean;
  lead?: Alert;
  leadIncident?: Incident;
  next: { label: string; to: string } | null;
}

/*
 * The word stays while the threat is open, but the hint and next step change the moment an
 * operator acts. No acknowledgement time is shown: alerts do not record one.
 */
export function derivePosture(alerts: Alert[], incidents: Incident[]): Posture {
  const open = alerts.filter(a => a.status !== "RESOLVED");
  const top = RANK.find(l => open.some(a => a.severity === l)) ?? "NONE";
  const base = WORDS[top];
  const driving = top === "NONE" ? [] : open.filter(a => a.severity === top);
  const unacked = driving.filter(a => !a.acknowledged);
  const lead = unacked[0] ?? driving[0];
  const leadIncident = lead ? findIncidentForAlert(lead, incidents) : undefined;
  const level = top === "NONE" ? "" : top.toLowerCase();
  const handled = driving.length > 0 && unacked.length === 0;
  const investigating = handled && (lead?.status === "INVESTIGATING" || leadIncident?.status === "INVESTIGATING");
  const hint = !lead
    ? base.hint
    : unacked.length
    ? `${unacked.length} ${level} alert${unacked.length > 1 ? "s" : ""} not acknowledged`
    : investigating
    ? "Acknowledged · under investigation"
    : "Acknowledged · not yet investigated";
  const next = !lead
    ? null
    : unacked.length
    ? { label: "Review alert", to: `/threat-intelligence?alert=${lead.id}` }
    : leadIncident
    ? { label: investigating ? `Open ${leadIncident.incident_code}` : `Investigate ${leadIncident.incident_code}`, to: `/incidents?open=${leadIncident.incident_code}` }
    : { label: "Open alert", to: `/threat-intelligence?alert=${lead.id}` };
  return { top, word: base.word, hint, unacked: unacked.length, handled, investigating, lead, leadIncident, next };
}

export interface SectorState {
  letter: string;
  level: ThreatLevel | null;
  fault: boolean;
  openCount: number;
  /** Printed state, so severity never rests on colour alone. */
  word: string;
}

export function deriveSectors(alerts: Alert[]): SectorState[] {
  const open = alerts.filter(a => a.status !== "RESOLVED");
  return Array.from(new Set(DEMO_CAMERAS.map(c => c.sector.charAt(0)))).sort().map(letter => {
    const cams = DEMO_CAMERAS.filter(c => c.sector.charAt(0) === letter);
    const ids = new Set(cams.map(c => c.camera_id));
    const level = RANK.find(l => open.some(a => ids.has(a.camera_id) && a.severity === l)) ?? null;
    const fault = cams.some(c => c.status !== "ONLINE");
    const word = level ? level.charAt(0) + level.slice(1).toLowerCase() : fault ? "Fault" : "Nominal";
    return { letter, level, fault, openCount: open.filter(a => ids.has(a.camera_id)).length, word };
  });
}
