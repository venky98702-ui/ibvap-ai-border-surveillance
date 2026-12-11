import { useCallback, useId, useState } from "react";
import { Plus, History, ShieldOff } from "lucide-react";
import { Modal } from "../components/Modal";
import { DEMO_CAMERAS } from "../services/demoData";
import { useOperations } from "../hooks/useOperations";
import { usePermission, useAuth } from "../hooks/useAuth";
import type { Zone, ZoneType } from "../types";
import { EmptyState, GuardedButton, PageHeader, Panel, Segmented, Switch, UndoToast, humanize, titleCase } from "../components/ui";
import { THREAT, THREAT_TEXT, type ThreatLevel } from "../lib/semantics";
import { formatTimeShort } from "../lib/time";

/**
 * A zone is coloured by the alert severity it raises (see ZONE_RULE), so zone and alert colours agree:
 *   SAFE → LOW, WARNING → HIGH, RESTRICTED → CRITICAL, CRITICAL → CRITICAL.
 * RESTRICTED and CRITICAL share red; CRITICAL is told apart by a solid, heavier outline.
 */
const ZONE_SEVERITY: Record<ZoneType, ThreatLevel> = { SAFE: "LOW", WARNING: "HIGH", RESTRICTED: "CRITICAL", CRITICAL: "CRITICAL" };
const ZONE_ORDER: ZoneType[] = ["CRITICAL", "RESTRICTED", "WARNING", "SAFE"];
const zoneColor = (t: ZoneType) => THREAT[ZONE_SEVERITY[t]];
const zoneText = (t: ZoneType) => THREAT_TEXT[ZONE_SEVERITY[t]];
const zoneDash = (t: ZoneType) => (t === "SAFE" || t === "CRITICAL" ? undefined : "6 4");
const zoneStroke = (t: ZoneType) => (t === "CRITICAL" ? 2.5 : 1.5);

const ZONE_RULE: Record<ZoneType, string> = {
  CRITICAL: "Any object entering raises a critical alert and a response.",
  RESTRICTED: "A person entering raises a critical alert and opens an incident.",
  WARNING: "A person entering raises a high-severity monitoring alert.",
  SAFE: "Normal monitoring. No alert is raised.",
};

/** Accessible on/off switch for a zone's monitoring, gated by zones.write. */
function ZoneSwitch({ zone, onToggle }: { zone: Zone; onToggle: () => void }) {
  const { can, reason } = usePermission();
  const allowed = can("zones.write");
  const descId = useId();
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`text-xs ${zone.active ? "text-slate-200" : "text-slate-400"}`}>{zone.active ? "Monitoring" : "Paused"}</span>
      <Switch
        checked={zone.active}
        label={`${humanize(zone.name)} monitoring`}
        describedBy={allowed ? undefined : descId}
        title={allowed ? undefined : reason("zones.write")}
        disabled={!allowed}
        onChange={onToggle}
      />
      {!allowed && <span id={descId} className="sr-only">{reason("zones.write")}</span>}
    </span>
  );
}

export default function VirtualZones() {
  // Shared with the camera feeds: toggling or adding a zone here changes the live overlay.
  const { zones, setZones } = useOperations();
  const { user } = useAuth();
  const onlineCams = DEMO_CAMERAS.filter(c => c.status === "ONLINE");
  const [selectedCam, setSelectedCam] = useState(onlineCams[0].camera_id);
  const [showAddZone, setShowAddZone] = useState(false);
  const [newZoneName, setNewZoneName] = useState("");
  const [newZoneType, setNewZoneType] = useState<ZoneType>("WARNING");
  const [history, setHistory] = useState<{ at: string; text: string }[]>([]);

  const who = user?.full_name || user?.email || "Operator";
  const log = (text: string) => setHistory(h => [{ at: new Date().toISOString(), text: `${text} by ${who}` }, ...h].slice(0, 20));

  const cameraZones = zones
    .filter(z => z.camera_id === selectedCam)
    .sort((a, b) => ZONE_ORDER.indexOf(a.type) - ZONE_ORDER.indexOf(b.type));

  // Pausing a RESTRICTED or CRITICAL zone switches detection off there: confirm first.
  const [confirming, setConfirming] = useState<Zone | null>(null);
  const requestToggle = (z: Zone) => {
    if (z.active && (z.type === "RESTRICTED" || z.type === "CRITICAL")) setConfirming(z);
    else toggleZone(z);
  };
  const [undo, setUndo] = useState<Zone | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);
  const toggleZone = (z: Zone) => {
    setZones(prev => prev.map(x => x.id === z.id ? { ...x, active: !x.active } : x));
    log(`${humanize(z.name)} ${z.active ? "paused" : "resumed"}`);
    setUndo(z);
  };

  const addZone = () => {
    if (!newZoneName.trim()) return;
    const newZone: Zone = {
      id: `z-${Date.now()}`,
      name: newZoneName.trim().toUpperCase(),
      type: newZoneType,
      camera_id: selectedCam,
      sector: DEMO_CAMERAS.find(c => c.camera_id === selectedCam)?.sector || "X-00",
      risk_weight: newZoneType === "CRITICAL" ? 10 : newZoneType === "RESTRICTED" ? 8 : newZoneType === "WARNING" ? 4 : 1,
      active: true,
      points: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }, { x: 10, y: 40 }],
    };
    setZones(prev => [...prev, newZone]);
    log(`${humanize(newZone.name)} (${humanize(newZoneType)}) added to ${selectedCam}`);
    setNewZoneName("");
    setShowAddZone(false);
  };

  const centroid = (z: Zone) => ({
    x: z.points.reduce((s, p) => s + p.x, 0) / z.points.length,
    y: z.points.reduce((s, p) => s + p.y, 0) / z.points.length,
  });

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1800px] mx-auto">
      <PageHeader
        title="Virtual Zones"
        description="Geofences drawn on each camera view. A zone's colour is the severity of the alert it raises."
        actions={
          <GuardedButton permission="zones.write" onClick={() => setShowAddZone(true)} className="btn btn-neutral">
            <Plus size={15} aria-hidden />Add zone
          </GuardedButton>
        }
      />

      <div className="max-sm:w-full">
        <Segmented
          label="Camera"
          value={selectedCam}
          onChange={setSelectedCam}
          options={onlineCams.map(c => ({ value: c.camera_id, label: <span className="num text-xs">{c.camera_id}</span>, count: zones.filter(z => z.camera_id === c.camera_id).length}))}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-5 items-start">
        {/* Zone canvas */}
        <Panel title="Zone overlay" meta={<span className="num text-xs">{selectedCam} · {titleCase(DEMO_CAMERAS.find(c => c.camera_id === selectedCam)?.name ?? "")}</span>}>
          <div className="relative aspect-video" style={{ background: "var(--color-slate-900)", backgroundImage: "linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px)", backgroundSize: "40px 40px" }}>
            <svg aria-hidden className="absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
              {cameraZones.map(zone => {
                const color = zoneColor(zone.type);
                return (
                  <polygon
                    key={zone.id}
                    points={zone.points.map(p => `${p.x},${p.y}`).join(" ")}
                    opacity={zone.active ? 1 : 0.35}
                    fill={`${color}1f`}
                    stroke={color}
                    strokeWidth={zoneStroke(zone.type)}
                    strokeDasharray={zoneDash(zone.type)}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </svg>
            {cameraZones.map(zone => {
              const c = centroid(zone);
              return (
                <div key={zone.id} aria-hidden style={{ opacity: zone.active ? 1 : 0.5 }}>
                  {zone.points.map((p, i) => (
                    <span key={i} className="absolute w-2 h-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white" style={{ left: `${p.x}%`, top: `${p.y}%`, background: zoneColor(zone.type) }} />
                  ))}
                  <div className="absolute -translate-x-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-center whitespace-nowrap" style={{ left: `${c.x}%`, top: `${c.y}%`, background: "var(--label-bg)", border: `1px solid ${zoneColor(zone.type)}80` }}>
                    <div className="text-xs font-semibold" style={{ color: zoneText(zone.type) }}>{humanize(zone.name)}</div>
                    <div className="text-meta text-slate-300">{humanize(zone.type)}{zone.active ? "" : " · paused"}</div>
                  </div>
                </div>
              );
            })}
            {cameraZones.length === 0 && <div className="absolute inset-0 flex items-center justify-center text-ui text-slate-400">No zones on this camera</div>}
          </div>
          <p className="px-4 py-2.5 text-xs text-slate-400 border-t border-slate-800">Changes apply to this session's camera feeds immediately.</p>
        </Panel>

        <div className="space-y-5">
          {showAddZone && (
            <Panel title={`Add zone to ${selectedCam}`} titleId="add-zone-title">
              <form className="p-4 space-y-4" aria-labelledby="add-zone-title" onSubmit={e => { e.preventDefault(); addZone(); }}>
                <div>
                  <label htmlFor="zone-name" className="field-label">Zone name</label>
                  <input id="zone-name" autoFocus value={newZoneName} onChange={e => setNewZoneName(e.target.value)} className="field" placeholder="e.g. South fence buffer" />
                </div>
                <fieldset>
                  <legend className="field-label">Zone type</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {ZONE_ORDER.slice().reverse().map(t => (
                      <button
                        key={t}
                        type="button"
                        aria-pressed={newZoneType === t}
                        onClick={() => setNewZoneType(t)}
                        className="btn justify-start"
                        style={{ color: newZoneType === t ? zoneText(t) : "var(--color-slate-200)", borderColor: newZoneType === t ? zoneColor(t) : "var(--line-strong)", background: newZoneType === t ? `${zoneColor(t)}1f` : "var(--rail)" }}
                      >
                        <span aria-hidden className="w-2 h-2 rounded-full" style={{ background: zoneColor(t) }} />{humanize(t)}
                      </button>
                    ))}
                  </div>
                  <p className="field-hint">{ZONE_RULE[newZoneType]}</p>
                </fieldset>
                <div className="flex gap-2">
                  <button type="submit" disabled={!newZoneName.trim()} className="btn btn-primary flex-1">Add zone</button>
                  <button type="button" onClick={() => setShowAddZone(false)} className="btn btn-ghost">Cancel</button>
                </div>
              </form>
            </Panel>
          )}

          <Panel title="Zones" meta={`${cameraZones.length} on ${selectedCam}`}>
            {cameraZones.length === 0 ? (
              <EmptyState
                title={`No zones on ${selectedCam}`}
                detail="Add a zone to start geofence monitoring on this camera."
                action={!showAddZone && <GuardedButton permission="zones.write" className="btn btn-neutral" onClick={() => setShowAddZone(true)}><Plus size={15} aria-hidden />Add zone</GuardedButton>}
              />
            ) : (
              <ul className="divide-y divide-slate-800">
                {cameraZones.map(zone => (
                  <li key={zone.id} className="px-4 py-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span aria-hidden className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: zoneColor(zone.type) }} />
                        <span className="text-ui font-medium text-slate-100 truncate">{humanize(zone.name)}</span>
                        <span className="text-xs shrink-0" style={{ color: zoneText(zone.type) }}>{humanize(zone.type)}</span>
                      </div>
                      <ZoneSwitch zone={zone} onToggle={() => requestToggle(zone)} />
                    </div>
                    <p className="text-ui text-slate-300 mt-1.5">{ZONE_RULE[zone.type]}</p>
                    <div className="text-xs text-slate-400 mt-1">Sector <span className="num text-xs">{zone.sector}</span> · <span title="Set per zone, from 1 (lowest) to 10 (highest)">risk weight <span className="num text-xs">{zone.risk_weight} of 10</span></span> · {zone.points.length} boundary points</div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Change history" meta="This session">
            {history.length === 0 ? (
              <div className="flex items-start gap-2.5 px-4 py-4 text-ui text-slate-400">
                <History size={15} className="mt-0.5 shrink-0" aria-hidden />
                No changes yet. Stored version history needs the zones backend; changes made here are listed for this session.
              </div>
            ) : (
              <ol className="divide-y divide-slate-800">
                {history.map((h, i) => (
                  <li key={i} className="px-4 py-2.5 text-ui text-slate-200 flex gap-3">
                    <time className="num text-xs text-slate-400 shrink-0 pt-0.5" dateTime={h.at}>{formatTimeShort(h.at)}</time>
                    {h.text}
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>
      </div>
      {confirming && (
        <Modal onClose={() => setConfirming(null)} labelledBy="pause-zone-title" className="w-full max-w-md">
          <div className="p-5">
            <div className="flex items-start gap-3">
              <span aria-hidden className="mt-0.5 w-9 h-9 shrink-0 rounded-lg flex items-center justify-center text-red-300" style={{ background: "var(--critical-tint-strong)" }}>
                <ShieldOff size={18} strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <h2 id="pause-zone-title" className="text-base font-semibold text-slate-50">Pause detection in {humanize(confirming.name)}?</h2>
                <p id="pause-zone-desc" className="mt-1.5 text-ui text-slate-300">
                  While paused, people and vehicles entering this {humanize(confirming.type).toLowerCase()} zone will <strong className="text-slate-50 font-semibold">not raise alerts or incidents</strong>. The pause shows as a fault in the top bar until you resume monitoring.
                </p>
              </div>
            </div>
            <dl className="kv mt-4 rounded-lg border border-slate-800 p-3" style={{ background: "var(--rail)" }}>
              <dt>Zone</dt><dd>{humanize(confirming.name)} <span className="text-slate-400">· {humanize(confirming.type)}</span></dd>
              <dt>Camera</dt><dd className="num">{confirming.camera_id}</dd>
              <dt>Sector</dt><dd className="num">{confirming.sector}</dd>
            </dl>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" data-autofocus className="btn btn-neutral" onClick={() => setConfirming(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" aria-describedby="pause-zone-desc" onClick={() => { toggleZone(confirming); setConfirming(null); }}>
                Pause detection
              </button>
            </div>
          </div>
        </Modal>
      )}
      {undo && (
        <UndoToast
          message={`${humanize(undo.name)} ${undo.active ? "paused: detection is off in this zone" : "resumed"}`}
          onUndo={() => { setZones(prev => prev.map(x => (x.id === undo.id ? { ...x, active: undo.active } : x))); log(`${humanize(undo.name)} change undone`); }}
          onDone={clearUndo}
        />
      )}
    </div>
  );
}
