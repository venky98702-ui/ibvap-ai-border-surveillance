/**
 * Colour semantics for the whole console. One meaning per hue:
 *
 *   red / orange / amber / green  threat severity only (CRITICAL / HIGH / MEDIUM / LOW)
 *   violet                        equipment or system fault (offline, disconnected, failed)
 *   cyan                          healthy / live / informational / interactive
 *   slate                         neutral data, workflow state, secondary text
 *
 * Every page reads its colours from here so a status never borrows a threat hue.
 */

export type ThreatLevel = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

/** Threat hues for strokes, fills, dots and borders. */
export const THREAT: Record<ThreatLevel, string> = {
  CRITICAL: "#ef4444",
  HIGH: "#f97316",
  MEDIUM: "#f59e0b",
  LOW: "#22c55e",
};

/** Darker shades of the threat hues for text on light surfaces: small labels clear 4.5:1 even on tinted rows. */
export const THREAT_TEXT: Record<ThreatLevel, string> = {
  CRITICAL: "#b91c1c",
  HIGH: "#a8360a",
  MEDIUM: "#a15c07",
  LOW: "#15803d",
};

/** Light tints for text drawn over video and other dark media (the .theme-dark islands). */
export const THREAT_TEXT_ON_DARK: Record<ThreatLevel, string> = {
  CRITICAL: "#fca5a5",
  HIGH: "#fdba74",
  MEDIUM: "#fcd34d",
  LOW: "#86efac",
};

export const SYS_FAULT = "#7c3aed"; // violet-600: 5.7:1 on white
export const SYS_FAULT_ON_DARK = "#c084fc";
export const INFO = "#0b7287"; // signal cyan (text strength): healthy, live, informational
export const INFO_FILL = "#0ea5c4"; // signal cyan for bars, dots and strokes

export function isThreatLevel(value: string | undefined | null): value is ThreatLevel {
  return value === "CRITICAL" || value === "HIGH" || value === "MEDIUM" || value === "LOW";
}

/** Threat hue for a level; INFO and unknown values fall back to the informational cyan. */
export function threatColor(level: string | undefined | null) {
  return isThreatLevel(level) ? THREAT[level] : INFO;
}

export function threatTextColor(level: string | undefined | null) {
  return isThreatLevel(level) ? THREAT_TEXT[level] : "#1d4ed8";
}

/* ------------------------------------------------------------------ */
/* Non-threat status tones                                             */
/* ------------------------------------------------------------------ */

export type Tone = "ok" | "progress" | "fault" | "active" | "neutral" | "muted";

export const TONE: Record<Tone, { text: string; border: string; bg: string }> = {
  ok: { text: "#0b7287", border: "rgba(14,165,196,0.45)", bg: "rgba(14,165,196,0.08)" },
  // Work someone owns (Investigating): the action blue, never the healthy cyan.
  progress: { text: "#1d4ed8", border: "rgba(37,99,235,0.4)", bg: "rgba(37,99,235,0.06)" },
  fault: { text: SYS_FAULT, border: "rgba(124,58,237,0.42)", bg: "rgba(124,58,237,0.07)" },
  active: { text: "#111b2e", border: "rgba(17,27,46,0.38)", bg: "rgba(17,27,46,0.05)" },
  neutral: { text: "#354157", border: "rgba(53,65,87,0.32)", bg: "transparent" },
  muted: { text: "#5b667c", border: "rgba(91,102,124,0.30)", bg: "transparent" },
};

/** Cameras and services: healthy is cyan, anything not healthy is a violet fault. */
export function equipmentTone(status: string | undefined | null): Tone {
  switch (status) {
    case "ONLINE":
    case "CONNECTED":
    case "ACTIVE":
      return "ok";
    case "OFFLINE":
    case "DISCONNECTED":
    case "DEGRADED":
      return "fault";
    default:
      return "muted";
  }
}

/**
 * Workflow states (incidents, alerts, evidence review) never use threat hues.
 * Open/unowned work reads brightest, work in progress is blue, seen-but-unowned is slate,
 * closed work is muted with a check.
 */
export function workflowTone(status: string | undefined | null): Tone {
  switch (status) {
    case "NEW":
    case "ACTIVE":
    case "FLAGGED":
      return "active";
    case "INVESTIGATING":
      return "progress";
    case "ACKNOWLEDGED":
    case "PENDING":
      return "neutral";
    default:
      return "muted"; // RESOLVED, VERIFIED, FALSE_POSITIVE
  }
}

/** Human label for enum-style values: FALSE_POSITIVE -> FALSE POSITIVE. */
export function statusLabel(status: string) {
  return status.replace(/_/g, " ");
}

/** Equipment health bar: cyan while healthy, violet once reliability drops into fault territory. */
export function reliabilityColor(score: number | undefined) {
  const s = score ?? 0;
  if (s <= 0) return "#cdd3dc";
  return s >= 80 ? INFO_FILL : SYS_FAULT;
}
