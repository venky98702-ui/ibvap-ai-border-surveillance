import type { Alert } from "../types";

/**
 * Counts derived from the one alert list (useOperations), so every page that shows
 * "alerts today" or a threat breakdown agrees with Threat Intelligence.
 */

/** Since local midnight. */
export function isToday(timestamp: string, now = new Date()) {
  const t = new Date(timestamp);
  return t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate();
}

/** Within the last 24 hours. */
export function isLast24h(timestamp: string, now = Date.now()) {
  const t = new Date(timestamp).getTime();
  return t <= now && now - t < 24 * 3600 * 1000;
}

export function alertsToday(alerts: Alert[], cameraId?: string) {
  return alerts.filter(a => isToday(a.timestamp) && (!cameraId || a.camera_id === cameraId)).length;
}
