import { getSettings } from "../hooks/useSettings";

let ctx: AudioContext | null = null;

/**
 * Two short descending tones for a new CRITICAL alert. Generated with Web Audio,
 * so no asset is needed. Silently does nothing when sound is disabled in
 * Settings or when the browser has not allowed audio yet (no user gesture).
 * Returns true if a tone was scheduled.
 */
export function playCriticalAlertTone(): boolean {
  if (!getSettings().alertSound) return false;
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return false;
    ctx ??= new AC();
    if (ctx.state === "suspended") void ctx.resume();
    const start = ctx.currentTime;
    [880, 660].forEach((freq, i) => {
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      osc.type = "square";
      osc.frequency.value = freq;
      const t = start + i * 0.18;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.08, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(t);
      osc.stop(t + 0.16);
    });
    // Development-only hook so automated tests can confirm the tone fired.
    if (import.meta.env.DEV) {
      const w = window as unknown as { __ibvapAlertTones?: number };
      w.__ibvapAlertTones = (w.__ibvapAlertTones ?? 0) + 1;
    }
    return true;
  } catch {
    return false;
  }
}
