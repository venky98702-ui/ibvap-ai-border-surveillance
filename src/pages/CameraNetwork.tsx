import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, TriangleAlert } from "lucide-react";
import AddCameraDialog from "../components/AddCameraDialog";
import { DEMO_CAMERAS, DEMO_SYSTEM_HEALTH } from "../services/demoData";
import { useOperations } from "../hooks/useOperations";
import { alertsToday } from "../lib/alertStats";
import type { Camera } from "../types";
import { GuardedButton, Meter, PageHeader, Panel, StatStrip, StatusBadge, timeAgo, titleCase } from "../components/ui";
import { equipmentTone, reliabilityColor } from "../lib/semantics";
import { formatDateTime } from "../lib/time";

/** Plain-language explanation for a camera that is not healthy. */
function faultReason(cam: Camera) {
  if (cam.status === "OFFLINE")
    return `No heartbeat since ${cam.last_heartbeat ? formatDateTime(cam.last_heartbeat, false) : "registration"}. The camera is sending neither video nor status; check power and uplink at ${cam.location}.`;
  if (cam.status === "DEGRADED") return "Heartbeat is arriving but the stream is unstable; detections on this camera may be delayed.";
  if (cam.ai_status !== "ACTIVE") return "Video is arriving but AI analysis is stopped, so no detections are produced.";
  return null;
}

export default function CameraNetwork() {
  const cameras = DEMO_CAMERAS;
  const { alerts } = useOperations();
  const [showAdd, setShowAdd] = useState(false);
  const nav = useNavigate();

  const online = cameras.filter(c => c.status === "ONLINE").length;
  const faults = cameras.filter(c => faultReason(c));
  const live = cameras.filter(c => c.status === "ONLINE" && c.fps);
  const avgFps = live.length ? Math.round(live.reduce((s, c) => s + (c.fps ?? 0), 0) / live.length) : 0;

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1600px] mx-auto">
      <PageHeader
        title="Camera Network"
        description="Health of every registered camera: connection, frame rate, heartbeat and reliability."
        actions={
          <GuardedButton permission="cameras.write" onClick={() => setShowAdd(true)} className="btn btn-neutral">
            <Plus size={15} aria-hidden />Add camera
          </GuardedButton>
        }
      />

      <StatStrip
        label="Camera health summary"
        items={[
          { label: "Online", value: online, unit: ` / ${cameras.length}` },
          { label: "Faults", value: faults.length, alert: faults.length ? "fault" : undefined, detail: faults.length ? faults.map(f => f.camera_id).join(", ") : "None" },
          { label: "Average frame rate", value: avgFps, unit: " fps", detail: "Online cameras" },
          { label: "Pipeline latency", value: DEMO_SYSTEM_HEALTH.avg_latency_ms, unit: " ms", detail: "System average" },
        ]}
      />

      {faults.length > 0 && (
        <Panel title="Needs attention" meta={`${faults.length}`}>
          <ul className="divide-y divide-slate-800">
            {faults.map(cam => (
              <li key={cam.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <TriangleAlert size={16} className="text-sys-fault mt-0.5 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="text-ui font-medium text-slate-100"><span className="num">{cam.camera_id}</span> · {titleCase(cam.name)}</div>
                  <p className="text-ui text-slate-300 mt-0.5">{faultReason(cam)}</p>
                </div>
                <StatusBadge status={cam.status} tone={equipmentTone(cam.status)} dot />
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="All cameras" meta={`${cameras.length}`}>
        <div className="hidden md:block overflow-x-auto">
          <table className="data-table min-w-[960px]">
            <thead>
              <tr>
                <th scope="col" className="th pl-4">Camera</th>
                <th scope="col" className="th">Status</th>
                <th scope="col" className="th">Sector</th>
                <th scope="col" className="th">Type</th>
                <th scope="col" className="th">AI</th>
                <th scope="col" className="th text-right">Frame rate</th>
                <th scope="col" className="th">Heartbeat</th>
                <th scope="col" className="th text-right">Alerts today</th>
                <th scope="col" className="th w-44">Reliability</th>
                <th scope="col" className="th pr-4"><span className="sr-only">Feed</span></th>
              </tr>
            </thead>
            <tbody>
              {cameras.map(cam => (
                <tr key={cam.id}>
                  <td className="td pl-4">
                    <div className="text-slate-100 font-medium">{titleCase(cam.name)}</div>
                    <div className="text-xs text-slate-400"><span className="num text-xs">{cam.camera_id}</span> · {cam.location}</div>
                  </td>
                  <td className="td"><StatusBadge status={cam.status} tone={equipmentTone(cam.status)} dot /></td>
                  <td className="td num">{cam.sector}</td>
                  <td className="td text-slate-300 whitespace-nowrap">{titleCase(cam.type)}</td>
                  <td className="td">{cam.ai_status === "ACTIVE" ? <span className="text-slate-200">Running</span> : <span className="text-sys-fault">Stopped</span>}</td>
                  <td className="td num text-right">{cam.fps ? `${cam.fps} fps` : "—"}</td>
                  <td className="td whitespace-nowrap" title={cam.last_heartbeat ? formatDateTime(cam.last_heartbeat) : undefined}>
                    <span className={cam.status === "ONLINE" ? "text-slate-300" : "text-sys-fault"}>{timeAgo(cam.last_heartbeat)}</span>
                  </td>
                  <td className="td num text-right">{alertsToday(alerts, cam.camera_id)}</td>
                  <td className="td">
                    <div className="flex items-center gap-2.5">
                      <Meter className="flex-1" value={cam.status === "OFFLINE" ? 0 : cam.reliability_score ?? 0} color={reliabilityColor(cam.reliability_score)} label={`${cam.camera_id} reliability`} />
                      <span className="num text-xs text-slate-300 w-9 text-right">{cam.status === "OFFLINE" ? "—" : `${cam.reliability_score}%`}</span>
                    </div>
                  </td>
                  <td className="td pr-4 text-right">
                    {cam.status === "ONLINE" && <button type="button" className="link whitespace-nowrap" onClick={() => nav("/surveillance")}>View feed</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Phone: one row per camera */}
        <ul className="md:hidden divide-y divide-slate-800">
          {cameras.map(cam => (
            <li key={cam.id} className="p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-100 truncate">{titleCase(cam.name)}</div>
                  <div className="text-xs text-slate-400"><span className="num text-xs">{cam.camera_id}</span> · Sector {cam.sector}</div>
                </div>
                <StatusBadge status={cam.status} tone={equipmentTone(cam.status)} dot />
              </div>
              <dl className="kv text-xs">
                <dt>Frame rate</dt><dd className="num">{cam.fps ? `${cam.fps} fps` : "—"}</dd>
                <dt>Heartbeat</dt><dd>{timeAgo(cam.last_heartbeat)}</dd>
                <dt>AI</dt><dd>{cam.ai_status === "ACTIVE" ? "Running" : "Stopped"}</dd>
                <dt>Alerts today</dt><dd className="num">{alertsToday(alerts, cam.camera_id)}</dd>
              </dl>
            </li>
          ))}
        </ul>
      </Panel>

      {showAdd && <AddCameraDialog onClose={() => setShowAdd(false)} />}
    </div>
  );
}
