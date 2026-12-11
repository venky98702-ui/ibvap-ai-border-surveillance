import { useSyncExternalStore } from "react";

/**
 * Operator console preferences, persisted to localStorage on this device.
 * Every setting here has a visible effect; none is decorative.
 */
export interface ConsoleSettings {
  /** Play a short tone when a new CRITICAL alert arrives. */
  alertSound: boolean;
  /** Animate the simulated live metrics (model confidence, CPU, memory). Off = hold the last value. */
  simulatedMetrics: boolean;
  /** New LOW-severity alerts arrive already acknowledged. */
  autoAckLow: boolean;
  /** Draw detection boxes and labels on camera feeds. */
  aiOverlays: boolean;
  /** Draw virtual-zone outlines and labels on camera feeds. */
  zoneOverlays: boolean;
}

export const DEFAULT_SETTINGS: ConsoleSettings = {
  alertSound: true,
  simulatedMetrics: true,
  autoAckLow: false,
  aiOverlays: true,
  zoneOverlays: true,
};

const KEY = "ibvap.settings.v1";
const listeners = new Set<() => void>();

function read(): ConsoleSettings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let snapshot = read();

export function saveSettings(next: ConsoleSettings) {
  snapshot = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private mode): the setting still applies for this session.
  }
  listeners.forEach(l => l());
}

export function updateSetting<K extends keyof ConsoleSettings>(key: K, value: ConsoleSettings[K]) {
  saveSettings({ ...snapshot, [key]: value });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      snapshot = read();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSettings(): ConsoleSettings {
  return useSyncExternalStore(subscribe, () => snapshot, () => DEFAULT_SETTINGS);
}

/** Read without subscribing (for event handlers). */
export function getSettings() {
  return snapshot;
}
