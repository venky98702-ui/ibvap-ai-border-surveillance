import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Minus, Maximize, X, Video, ArrowRight } from "lucide-react";
import { DEMO_CAMERAS } from "../services/demoData";
import type { Camera } from "../types";
import { useOperations } from "../hooks/useOperations";
import { SeverityBadge, StatusBadge, PageHeader, humanize, timeAgo, titleCase, sentenceCase } from "../components/ui";
import { THREAT, THREAT_TEXT, SYS_FAULT, INFO, equipmentTone, type ThreatLevel } from "../lib/semantics";

// Simulated sector layout: six regions (A–C north of the line, D–F south). A camera is placed
// in the region of its own sector (cam.sector "E-01" -> Sector E), so the map can never put a
// camera in the wrong sector. Positions are schematic, not geographic.
const SECTOR_REGIONS: Record<string, { x: number; y: number; w: number; h: number }> = {
  A: { x: 0, y: 20, w: 33.33, h: 38 },
  B: { x: 33.33, y: 20, w: 33.34, h: 38 },
  C: { x: 66.67, y: 20, w: 33.33, h: 38 },
  D: { x: 0, y: 58, w: 33.33, h: 42 },
  E: { x: 33.33, y: 58, w: 33.34, h: 42 },
  F: { x: 66.67, y: 58, w: 33.33, h: 42 },
};
function camPosition(cam: Camera) {
  const r = SECTOR_REGIONS[cam.sector?.charAt(0).toUpperCase() ?? ""];
  return r ? { x: r.x + r.w * 0.38, y: r.y + r.h * 0.55 } : null;
}

const RANK: ThreatLevel[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

export default function BorderMap() {
  const nav = useNavigate();
  const { alerts } = useOperations();
  const [selected, setSelected] = useState<Camera | null>(null);
  const [zoom, setZoom] = useState(1);
  const cameras = DEMO_CAMERAS;

  const openAlerts = (id: string) => alerts.filter(a => a.camera_id === id && a.status !== "RESOLVED");
  const topThreat = (id: string): ThreatLevel | null => {
    const sev = openAlerts(id).map(a => a.severity);
    return RANK.find(l => sev.includes(l)) ?? null;
  };
  /** Offline is a fault (violet); otherwise the top open threat; otherwise healthy azure. */
  const markerColor = (cam: Camera) => (cam.status !== "ONLINE" ? SYS_FAULT : THREAT[topThreat(cam.camera_id) as ThreatLevel] ?? INFO);
  const sorted = [...cameras].sort((a, b) => {
    const r = (c: Camera) => (c.status !== "ONLINE" ? 5 : topThreat(c.camera_id) ? RANK.indexOf(topThreat(c.camera_id)!) : 4);
    return r(a) - r(b);
  });

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSelected(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  const selAlerts = selected ? openAlerts(selected.camera_id) : [];

  return (
    <div className="p-4 sm:p-6 flex flex-col gap-5 xl:h-[calc(100dvh-4rem)] max-w-[1800px] mx-auto">
      <PageHeader title="Border Map" description="Camera positions and open threats by sector. Simulated layout: this is not a geographic map." />

      <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-5">
        {/* Map workspace */}
        <section aria-label="Sector map" className="panel overflow-hidden flex flex-col h-[500px] sm:h-auto xl:h-auto">
          {/* Canvas: markers only. Controls sit in the border strip and the legend below, so neither covers a camera. */}
          <div className="relative flex-1 min-h-0 overflow-hidden sm:aspect-video xl:aspect-auto">
          <div className="absolute inset-0 transition-transform duration-200 origin-center" style={{ transform: `scale(${zoom})`, background: "radial-gradient(120% 90% at 50% 0%, var(--color-slate-900) 0%, var(--rail) 70%)" }}>
            <svg aria-hidden className="absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
              {/* Sector boundaries */}
              {[[0, 20, 100, 20], [0, 58, 100, 58], [33.33, 20, 33.33, 100], [66.67, 20, 66.67, 100]].map(([x1, y1, x2, y2], i) => (
                <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--line-strong)" strokeWidth="1" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
              ))}
              {/* International border */}
              <polyline points="0,12 12,10 25,15 40,8 55,12 70,6 85,10 100,8" stroke="var(--accent)" strokeOpacity="0.55" strokeWidth="1.5" fill="none" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
            </svg>
            <div aria-hidden className="absolute text-meta font-medium text-cyan-300/80" style={{ left: "2%", top: "2.5%" }}>International border</div>
            {Object.entries(SECTOR_REGIONS).map(([k, r]) => [`Sector ${k}`, r.x + 1.5, r.y + 2] as const).map(([l, x, y]) => (
              <div key={l as string} aria-hidden className="absolute text-xs text-slate-500" style={{ left: `${x}%`, top: `${y}%` }}>{l}</div>
            ))}

            {/* Threat rings: derived from open CRITICAL alerts, never hardcoded. */}
            {cameras.filter(c => c.status === "ONLINE" && topThreat(c.camera_id) === "CRITICAL").map(c => {
              const p = camPosition(c);
              return p ? (
                <div key={`ring-${c.id}`} aria-hidden className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed pointer-events-none"
                  style={{ left: `${p.x}%`, top: `${p.y}%`, width: "11%", aspectRatio: "1", borderColor: `${THREAT.CRITICAL}99`, background: `${THREAT.CRITICAL}14` }} />
              ) : null;
            })}

            {cameras.map(cam => {
              const pos = camPosition(cam);
              if (!pos) return null;
              const color = markerColor(cam);
              const threat = cam.status === "ONLINE" ? topThreat(cam.camera_id) : null;
              const isSel = selected?.id === cam.id;
              return (
                <button
                  key={cam.id}
                  type="button"
                  onClick={() => setSelected(cam)}
                  aria-pressed={isSel}
                  className="group absolute flex items-center gap-1.5 rounded-full pl-1 pr-2 py-1 -ml-3 hover:bg-[var(--hover-strong)] focus-visible:bg-[var(--hover-strong)]"
                  style={{ left: `${pos.x}%`, top: `${pos.y}%`, transform: `translateY(-50%) scale(${1 / zoom})`, transformOrigin: "12px 50%" }}
                >
                  <span aria-hidden className="relative w-4 h-4 flex items-center justify-center">
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{
                        background: cam.status === "ONLINE" ? color : "transparent",
                        border: cam.status === "ONLINE" ? "2px solid var(--bg)" : `1.5px dashed ${color}`,
                        boxShadow: isSel ? `0 0 0 2px var(--bg), 0 0 0 4px var(--accent)` : undefined,
                      }}
                    />
                  </span>
                  <span className="text-left leading-tight whitespace-nowrap">
                    <span className={`block num text-xs ${isSel ? "text-slate-50 font-semibold" : "text-slate-100"}`}>{cam.camera_id}</span>
                    {threat && <span className="block text-meta font-medium" style={{ color: THREAT_TEXT[threat] }}>{humanize(threat)}</span>}
                    {cam.status !== "ONLINE" && <span className="block text-meta text-sys-fault">Offline</span>}
                  </span>
                  <span className="sr-only">, {titleCase(cam.name)}, sector {cam.sector}</span>
                </button>
              );
            })}
          </div>

          {/* Minimal map controls: one row inside the border strip, clear of the sector grid. */}
          <div className="absolute right-3 top-3 flex flex-row rounded-lg border border-slate-700 overflow-hidden shadow-sm" style={{ background: "var(--surface)" }} role="group" aria-label="Map zoom">
            <button type="button" className="icon-btn rounded-none" aria-label="Zoom in" onClick={() => setZoom(z => Math.min(2, z + 0.25))}><Plus size={16} aria-hidden /></button>
            <button type="button" className="icon-btn rounded-none border-l! border-slate-700!" aria-label="Zoom out" onClick={() => setZoom(z => Math.max(1, z - 0.25))}><Minus size={16} aria-hidden /></button>
            <button type="button" className="icon-btn rounded-none border-l! border-slate-700!" aria-label="Reset zoom" onClick={() => setZoom(1)}><Maximize size={15} aria-hidden /></button>
          </div>

          </div>

          <ul aria-label="Legend" className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-800 px-4 py-2.5 text-xs text-slate-300">
            <li className="flex items-center gap-1.5"><span aria-hidden className="w-2.5 h-2.5 rounded-full" style={{ background: INFO }} />Online</li>
            {RANK.slice(0, 3).map(l => (
              <li key={l} className="flex items-center gap-1.5"><span aria-hidden className="w-2.5 h-2.5 rounded-full" style={{ background: THREAT[l] }} />{humanize(l)}</li>
            ))}
            <li className="flex items-center gap-1.5"><span aria-hidden className="w-2.5 h-2.5 rounded-full border border-dashed" style={{ borderColor: SYS_FAULT }} />Offline</li>
          </ul>
        </section>

        {/* Context panel: selected camera, otherwise all cameras by urgency */}
        <aside className="panel overflow-hidden flex flex-col min-h-0" aria-label={selected ? `${selected.camera_id} details` : "Cameras"}>
          {selected ? (
            <>
              <div className="panel-header">
                <div className="min-w-0">
                  <h2 className="panel-title truncate">{titleCase(selected.name)}</h2>
                  <div className="num text-xs text-slate-400">{selected.camera_id} · Sector {selected.sector}</div>
                </div>
                <button type="button" className="icon-btn -mr-2" aria-label="Back to all cameras" onClick={() => setSelected(null)}><X size={16} aria-hidden /></button>
              </div>
              <div className="p-4 space-y-5 overflow-y-auto">
                <dl className="kv">
                  <dt>Status</dt><dd><StatusBadge status={selected.status} tone={equipmentTone(selected.status)} dot /></dd>
                  <dt>Location</dt><dd>{selected.location}</dd>
                  <dt>Type</dt><dd>{titleCase(selected.type)}</dd>
                  <dt>Coordinates</dt><dd className="num">{selected.lat?.toFixed(3)}, {selected.lng?.toFixed(3)}</dd>
                  <dt>Heartbeat</dt><dd>{timeAgo(selected.last_heartbeat)}</dd>
                </dl>
                <div>
                  <h3 className="text-xs font-medium text-slate-400 mb-2">Open alerts · {selAlerts.length}</h3>
                  {selAlerts.length === 0 ? <p className="text-ui text-slate-400">None</p> : (
                    <ul className="space-y-1.5">
                      {selAlerts.map(a => (
                        <li key={a.id}>
                          <button type="button" onClick={() => nav(`/threat-intelligence?alert=${a.id}`)} className="w-full flex items-center gap-2 rounded-lg border border-slate-800 px-2.5 py-2 text-left hover:border-slate-600 transition-colors">
                            <SeverityBadge level={a.severity} />
                            <span className="text-ui text-slate-100 truncate">{sentenceCase(a.title)}</span>
                            <ArrowRight size={13} className="ml-auto text-slate-500 shrink-0" aria-hidden />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {selected.status === "ONLINE" && (
                  <button type="button" className="btn btn-secondary w-full" onClick={() => nav("/surveillance")}><Video size={15} aria-hidden />Open live feed</button>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="panel-header"><h2 className="panel-title">Cameras</h2><span className="panel-meta">Most urgent first</span></div>
              <ul className="p-1.5 overflow-y-auto">
                {sorted.map(cam => {
                  const t = cam.status === "ONLINE" ? topThreat(cam.camera_id) : null;
                  return (
                    <li key={cam.id}>
                      <button type="button" onClick={() => setSelected(cam)} className="w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg text-left hover:bg-[var(--hover)] transition-colors">
                        <span aria-hidden className="w-2.5 h-2.5 rounded-full shrink-0" style={cam.status === "ONLINE" ? { background: markerColor(cam) } : { border: `1.5px dashed ${SYS_FAULT}` }} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-ui text-slate-100 truncate">{titleCase(cam.name)}</span>
                          <span className="block num text-xs text-slate-400">{cam.camera_id} · {cam.sector}</span>
                        </span>
                        {t && <SeverityBadge level={t} />}
                        {cam.status !== "ONLINE" && <span className="text-xs text-sys-fault">Offline</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
