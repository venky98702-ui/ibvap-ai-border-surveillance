import { useState } from "react";
import { LayoutGrid, Square, Plus, Bell } from "lucide-react";
import { Modal } from "../components/Modal";
import AddCameraDialog from "../components/AddCameraDialog";
import { DEMO_CAMERAS } from "../services/demoData";
import type { Camera, FeedState } from "../types";
import SurveillanceVideo from "../components/SurveillanceVideo";
import { EmptyState, FeedBadge, GuardedButton, PageHeader, Panel, Segmented, SeverityBadge, timeAgo, titleCase } from "../components/ui";
import { useOperations } from "../hooks/useOperations";
import { alertsToday } from "../lib/alertStats";
import { THREAT, SYS_FAULT, INFO_FILL, type ThreatLevel } from "../lib/semantics";

type ViewMode = "grid" | "single";
const RANK: ThreatLevel[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

/** One camera tile: picture first, then identity, honest feed state, and open-alert count. */
function CameraTile({
  cam, topThreat, openAlerts, selected, onSelect, onFullscreen,
}: {
  cam: Camera; topThreat: ThreatLevel | null; openAlerts: number; selected: boolean; onSelect: () => void; onFullscreen: () => void;
}) {
  const [feed, setFeed] = useState<FeedState>(cam.status === "ONLINE" ? "connecting" : "unavailable");
  const hue = topThreat ? THREAT[topThreat] : null;
  return (
    <article
      aria-label={`${cam.camera_id} ${titleCase(cam.name)}`}
      className="panel overflow-hidden flex flex-col"
      style={hue ? { borderColor: `${hue}99` } : selected ? { borderColor: "var(--color-cyan-800)" } : undefined}
    >
      <SurveillanceVideo camera={cam} onFullscreen={onFullscreen} onFeedStateChange={setFeed} hideCaption />
      <button
        type="button"
        onClick={onSelect}
        className="flex items-center gap-3 px-3.5 py-3 text-left hover:bg-[var(--hover)] transition-colors"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2 min-w-0">
            <span className="num text-xs text-slate-400 shrink-0">{cam.camera_id}</span>
            <span className="text-ui font-medium text-slate-100 truncate">{titleCase(cam.name)}</span>
          </span>
          <span className="flex items-center gap-2 mt-1.5">
            <span className="text-xs text-slate-400 truncate min-w-0">
              Sector <span className="num text-xs">{cam.sector}</span> · {titleCase(cam.type)}
              {feed === "unavailable" && cam.last_heartbeat && <> · last seen {timeAgo(cam.last_heartbeat)}</>}
            </span>
            <span className="flex items-center gap-1.5 shrink-0 ml-auto">
              {topThreat && <SeverityBadge level={topThreat} />}
              {openAlerts > 0 && (
                <span className="badge font-medium text-slate-200 border-slate-600" aria-label={`${openAlerts} open alerts`}>
                  <Bell size={11} aria-hidden />{openAlerts}
                </span>
              )}
              <FeedBadge state={feed} />
            </span>
          </span>
        </span>
        <span className="sr-only">Open in focus view</span>
      </button>
    </article>
  );
}

export default function LiveSurveillance() {
  const cameras = DEMO_CAMERAS;
  const { alerts } = useOperations();
  const [view, setView] = useState<ViewMode>("grid");
  const [selected, setSelected] = useState<Camera>(cameras[0]);
  const [fullscreen, setFullscreen] = useState<Camera | null>(null);
  const [filterSector, setFilterSector] = useState("ALL");
  const [showAddModal, setShowAddModal] = useState(false);

  const openByCamera = (id: string) => alerts.filter(a => a.camera_id === id && !a.acknowledged);
  const topThreat = (id: string): ThreatLevel | null => {
    const sev = openByCamera(id).map(a => a.severity);
    return RANK.find(l => sev.includes(l)) ?? null;
  };
  const rank = (c: Camera) => {
    const t = topThreat(c.camera_id);
    return t ? RANK.indexOf(t) : c.status === "ONLINE" ? 5 : 6;
  };

  const sectors = Array.from(new Set(cameras.map(c => c.sector)));
  // Cameras with open threats lead; offline cameras go last.
  const filtered = cameras
    .filter(c => filterSector === "ALL" || c.sector === filterSector)
    .sort((a, b) => rank(a) - rank(b));
  const onlineCount = cameras.filter(c => c.status === "ONLINE").length;

  const focus = (cam: Camera) => { setSelected(cam); setView("single"); };

  return (
    <div className="p-4 sm:p-6 space-y-5 min-h-full max-w-[1800px] mx-auto">
      <PageHeader
        title="Live Surveillance"
        description={`${onlineCount} of ${cameras.length} cameras online. Cameras with open alerts are shown first.`}
        actions={
          <>
            <label className="flex items-center gap-2 text-xs text-slate-400">
              <span className="sr-only sm:not-sr-only">Sector</span>
              <select value={filterSector} onChange={e => setFilterSector(e.target.value)} className="field min-h-9 py-1.5 w-auto pr-8 text-ui">
                <option value="ALL">All sectors</option>
                {sectors.map(s => <option key={s} value={s}>Sector {s}</option>)}
              </select>
            </label>
            <Segmented
              label="Layout"
              value={view}
              onChange={setView}
              options={[
                { value: "grid", label: <><LayoutGrid size={14} aria-hidden />Grid</> },
                { value: "single", label: <><Square size={14} aria-hidden />Focus</> },
              ]}
            />
            <GuardedButton permission="cameras.write" onClick={() => setShowAddModal(true)} className="btn btn-neutral">
              <Plus size={15} aria-hidden />Add camera
            </GuardedButton>
          </>
        }
      />

      {filtered.length === 0 && (
        <div className="panel">
          <EmptyState
            title={`No cameras in sector ${filterSector}`}
            action={<button type="button" className="btn btn-neutral" onClick={() => setFilterSector("ALL")}>Show all sectors</button>}
          />
        </div>
      )}

      {view === "grid" && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map(cam => (
            <CameraTile
              key={cam.id}
              cam={cam}
              topThreat={topThreat(cam.camera_id)}
              openAlerts={openByCamera(cam.camera_id).length}
              selected={selected.id === cam.id}
              onSelect={() => focus(cam)}
              onFullscreen={() => setFullscreen(cam)}
            />
          ))}
        </div>
      )}

      {view === "single" && (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-4">
          <Panel
            title={titleCase(selected.name)}
            meta={<span className="num text-xs">{selected.camera_id} · Sector {selected.sector}</span>}
          >
            <SurveillanceVideo key={selected.id} camera={selected} showPTZ onFullscreen={() => setFullscreen(selected)} />
          </Panel>
          <div className="space-y-4">
            <Panel title="Camera details">
              <dl className="kv p-4">
                <dt>Type</dt><dd>{titleCase(selected.type)}</dd>
                <dt>Location</dt><dd>{selected.location}</dd>
                <dt>Frame rate</dt><dd className="num">{selected.fps ? `${selected.fps} fps` : "—"}</dd>
                <dt>Resolution</dt><dd className="num">{selected.resolution || "—"}</dd>
                <dt>AI analysis</dt><dd>{selected.ai_status === "ACTIVE" ? "Running" : "Stopped"}</dd>
                <dt>Reliability</dt><dd className="num">{selected.reliability_score ?? 0}%</dd>
                <dt>Alerts today</dt><dd className="num">{alertsToday(alerts, selected.camera_id)}</dd>
                <dt>Heartbeat</dt><dd>{timeAgo(selected.last_heartbeat)}</dd>
              </dl>
            </Panel>
            <Panel title="Cameras" meta={`${filtered.length}`}>
              <ul className="p-1.5">
                {filtered.map(cam => {
                  const t = topThreat(cam.camera_id);
                  const on = selected.id === cam.id;
                  return (
                    <li key={cam.id}>
                      <button
                        type="button"
                        onClick={() => setSelected(cam)}
                        aria-pressed={on}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${on ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--hover)]"}`}
                      >
                        <span
                          aria-hidden
                          className="w-2 h-2 rounded-full shrink-0"
                          style={cam.status !== "ONLINE" ? { border: `1px dashed ${SYS_FAULT}` } : { background: t ? THREAT[t] : INFO_FILL }}
                        />
                        <span className="num text-xs text-slate-400 w-12 shrink-0">{cam.camera_id}</span>
                        <span className={`text-ui truncate ${on ? "text-slate-50 font-medium" : "text-slate-200"}`}>{titleCase(cam.name)}</span>
                        <span className="ml-auto text-xs shrink-0">
                          {cam.status !== "ONLINE" ? <span className="text-sys-fault">Offline</span> : t ? <SeverityBadge level={t} /> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          </div>
        </div>
      )}

      {fullscreen && (
        <Modal onClose={() => setFullscreen(null)} label={`${fullscreen.camera_id} full view`} fullscreen>
          <SurveillanceVideo camera={fullscreen} showPTZ isFullscreen onClose={() => setFullscreen(null)} />
        </Modal>
      )}

      {showAddModal && <AddCameraDialog onClose={() => setShowAddModal(false)} />}
    </div>
  );
}
