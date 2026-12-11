import { useCallback, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { useSettings, saveSettings, DEFAULT_SETTINGS, type ConsoleSettings } from "../hooks/useSettings";
import { PageHeader, Panel, Switch, UndoToast, humanize } from "../components/ui";

/** Every toggle states exactly what it changes. None is decorative. */
const TOGGLES: { key: keyof ConsoleSettings; label: string; effect: string; group: "Alerts" | "Video" | "Demo" }[] = [
  { key: "alertSound", label: "Critical alert sound", effect: "Plays a short tone when a new critical alert arrives. Also switchable on Threat Intelligence.", group: "Alerts" },
  { key: "autoAckLow", label: "Auto-acknowledge low alerts", effect: "New low-severity alerts arrive already acknowledged, so they skip Needs acknowledgement and nobody is prompted to review them. They stay visible under In progress.", group: "Alerts" },
  { key: "aiOverlays", label: "AI detection overlays", effect: "Draws detection boxes and labels on camera feeds.", group: "Video" },
  { key: "zoneOverlays", label: "Zone overlays", effect: "Draws virtual-zone outlines and labels on camera feeds.", group: "Video" },
  { key: "simulatedMetrics", label: "Simulated live metrics", effect: "Animates demo values (AI confidence, CPU, memory). Off holds them steady.", group: "Demo" },
];

export default function Settings() {
  const { user, isDemo } = useAuth();
  // Preferences apply the moment they change, like zone switches and the alert-sound switch;
  // every change can be undone from the toast (or with "u").
  const settings = useSettings();
  const [undo, setUndo] = useState<{ message: string; previous: ConsoleSettings } | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);
  const apply = (next: ConsoleSettings, message: string) => { setUndo({ message, previous: settings }); saveSettings(next); };
  const flip = (key: keyof ConsoleSettings) => {
    const t = TOGGLES.find(x => x.key === key)!;
    apply({ ...settings, [key]: !settings[key] }, `${t.label} ${settings[key] ? "off" : "on"}`);
  };
  const isDefault = TOGGLES.every(({ key }) => settings[key] === DEFAULT_SETTINGS[key]);

  const permissions = [...(user?.permissions ?? [])].sort();

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-3xl">
      <PageHeader title="Settings" description="Console preferences for this device, and the account you are signed in with." />

      <Panel title="Console preferences" meta="Changes apply at once and are saved on this device only">
        {(["Alerts", "Video", "Demo"] as const).map(group => (
          <div key={group} className="border-b border-slate-800 last:border-b-0">
            <h3 className="px-4 pt-4 pb-1 text-xs font-medium text-slate-400">{group}</h3>
            <ul>
              {TOGGLES.filter(t => t.group === group).map(({ key, label, effect }) => (
                <li key={key} className="flex items-center justify-between gap-6 px-4 py-3">
                  <div className="min-w-0">
                    <div id={`toggle-${key}-label`} className="text-ui font-medium text-slate-100">{label}</div>
                    <div id={`toggle-${key}-desc`} className="text-ui text-slate-400 mt-0.5">{effect}</div>
                  </div>
                  <Switch labelledBy={`toggle-${key}-label`} describedBy={`toggle-${key}-desc`} checked={settings[key]} onChange={() => flip(key)} />
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-t border-slate-800">
          <button type="button" disabled={isDefault} onClick={() => apply(DEFAULT_SETTINGS, "Preferences restored to defaults")} className="btn btn-neutral">Restore defaults</button>
          {isDefault && <span className="text-xs text-slate-400">All preferences are at their defaults</span>}
        </div>
      </Panel>

      <Panel title="Account">
        <div className="p-4 flex items-center gap-4">
          <div aria-hidden className="w-11 h-11 rounded-full flex items-center justify-center text-base font-semibold text-cyan-300 border border-cyan-900" style={{ background: "var(--accent-tint)" }}>
            {user?.full_name?.[0] || user?.email?.[0]?.toUpperCase() || "O"}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-50">{user?.full_name || "Demo Operator"}</div>
            <div className="text-ui text-slate-400 truncate">{user?.email}</div>
            <div className="flex items-center gap-2 mt-1.5">
              <span className="badge font-medium text-cyan-300 border-cyan-800">{user?.role ? humanize(user.role) : "No role"}</span>
              {isDemo && <span className="badge badge-demo">Demo mode</span>}
            </div>
          </div>
        </div>
        <p className="px-4 pb-4 text-ui text-slate-400">
          {isDemo
            ? "Demo session: no account is signed in, and every action is available for the walkthrough."
            : "Name, email, role and site access are managed in Keycloak and the platform database by an administrator. They cannot be edited here."}
        </p>
        {!isDemo && (
          <div className="border-t border-slate-800 px-4 py-3">
            <h3 className="text-xs font-medium text-slate-400 mb-2">Your permissions · {permissions.length}</h3>
            {permissions.length === 0 ? (
              <p className="text-ui text-slate-300">No permissions assigned yet. Ask an administrator to assign a role.</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {permissions.map(p => <li key={p} className="badge font-normal num text-slate-300 border-slate-700">{p}</li>)}
              </ul>
            )}
          </div>
        )}
      </Panel>

      <p className="text-xs text-slate-400">Tip: press <kbd className="num px-1 rounded border border-slate-700">?</kbd> anywhere in the console to see keyboard shortcuts.</p>
      {undo && (
        <UndoToast message={undo.message} onUndo={() => { saveSettings(undo.previous); setUndo(null); }} onDone={clearUndo} />
      )}
    </div>
  );
}
