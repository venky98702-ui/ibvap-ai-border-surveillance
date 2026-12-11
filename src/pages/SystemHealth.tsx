import { useState, useEffect, type ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import { AreaChart, Area, ResponsiveContainer, YAxis } from "recharts";
import { BrainCircuit, Server, Database, Radio, CircleCheck, TriangleAlert, HardDrive, Router } from "lucide-react";
import { DEMO_SYSTEM_HEALTH, DEMO_CAMERAS } from "../services/demoData";
import { EmptyState, Meter, PageHeader, Panel, StatStrip, StatusBadge } from "../components/ui";
import { useSettings } from "../hooks/useSettings";
import { useSystemStatus } from "../hooks/useSystemStatus";
import { equipmentTone, reliabilityColor, SYS_FAULT } from "../lib/semantics";

function generateHistory(base: number, variance = 5, count = 30) {
  return Array.from({ length: count }, (_, i) => ({ t: i, v: Math.max(0, Math.min(100, base + (Math.random() - 0.5) * variance)) }));
}

/** Above this a resource is a fault (violet). Below it the reading stays neutral: calm at rest. */
const THRESHOLD = 85;
const NEUTRAL = "var(--color-slate-500)";

function ResourceRow({ label, value, history }: { label: string; value: number; history?: { t: number; v: number }[] }) {
  const breach = value >= THRESHOLD;
  const color = breach ? SYS_FAULT : NEUTRAL;
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)_3.5rem] sm:grid-cols-[8rem_minmax(0,1fr)_7rem_3.5rem] items-center gap-4 px-4 py-3">
      <span className="text-ui text-slate-200">{label}</span>
      <Meter value={value} color={breach ? SYS_FAULT : "var(--accent)"} label={`${label} ${Math.round(value)}%`} />
      {history && (
        <div className="hidden sm:block h-8" aria-hidden>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart accessibilityLayer={false} data={history} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
              <YAxis domain={[0, 100]} hide />
              <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.25} fill={color} fillOpacity={0.08} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      {!history && <span className="hidden sm:block" />}
      <span className={`num text-right ${breach ? "text-sys-fault font-semibold" : "text-slate-100"}`}>{Math.round(value)}%</span>
    </div>
  );
}

export default function SystemHealth() {
  const nav = useNavigate();
  const health = DEMO_SYSTEM_HEALTH;
  const { faults } = useSystemStatus();
  const [cpuHistory, setCpuHistory] = useState(() => generateHistory(42, 10));
  const [memHistory, setMemHistory] = useState(() => generateHistory(67, 5));
  const { simulatedMetrics } = useSettings();

  // Demo values only: no telemetry backend. Settings → "Simulated live metrics" holds them steady.
  useEffect(() => {
    if (!simulatedMetrics) return;
    const t = setInterval(() => {
      setCpuHistory(prev => [...prev.slice(1), { t: Date.now(), v: Math.max(0, Math.min(100, 42 + (Math.random() - 0.5) * 15)) }]);
      setMemHistory(prev => [...prev.slice(1), { t: Date.now(), v: Math.max(0, Math.min(100, 67 + (Math.random() - 0.5) * 8)) }]);
    }, 2000);
    return () => clearInterval(t);
  }, [simulatedMetrics]);

  const services: { label: string; detail: string; status: string; icon: ComponentType<{ size?: number; className?: string; strokeWidth?: number }> }[] = [
    { label: "AI detection engine", detail: `${health.ai_fps} frames/s inference`, status: health.ai_engine, icon: BrainCircuit },
    { label: "API server", detail: `${health.avg_latency_ms} ms average latency`, status: health.api_server, icon: Server },
    { label: "Database", detail: "PostgreSQL", status: health.database, icon: Database },
    { label: "Real-time updates", detail: "Event stream to consoles", status: health.websocket, icon: Radio },
  ];
  const servicesDown = services.filter(s => equipmentTone(s.status) !== "ok").length;
  const camerasDown = health.cameras_total - health.cameras_online;

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1400px] mx-auto">
      <PageHeader
        title="System Health"
        description={<>Services, compute and camera availability. <span className="text-slate-300">Demo values: no telemetry backend is connected.</span></>}
      />

      <StatStrip
        label="Health summary"
        items={[
          { label: "Services", value: services.length - servicesDown, unit: ` / ${services.length}`, alert: servicesDown ? "fault" : undefined, detail: servicesDown ? `${servicesDown} not healthy` : "All healthy" },
          { label: "Cameras", value: health.cameras_online, unit: ` / ${health.cameras_total}`, alert: camerasDown ? "fault" : undefined, detail: camerasDown ? `${camerasDown} offline` : "All online" },
          { label: "AI inference", value: health.ai_fps, unit: " fps" },
          { label: "Latency", value: health.avg_latency_ms, unit: " ms", detail: "Detection to console" },
        ]}
      />

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-5">
        <div className="space-y-5 min-w-0">
          <Panel title="Services">
            <ul className="divide-y divide-slate-800">
              {services.map(({ label, detail, status, icon: Icon }) => (
                <li key={label} className="flex items-center gap-3 px-4 py-3">
                  <Icon size={18} strokeWidth={1.75} className="text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-ui font-medium text-slate-100">{label}</div>
                    <div className="text-xs text-slate-400">{detail}</div>
                  </div>
                  <StatusBadge status={status} tone={equipmentTone(status)} dot />
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Compute" meta={`Fault above ${THRESHOLD}%`}>
            <div className="divide-y divide-slate-800">
              <ResourceRow label="CPU" value={cpuHistory[cpuHistory.length - 1]?.v ?? health.cpu_usage} history={cpuHistory} />
              <ResourceRow label="Memory" value={memHistory[memHistory.length - 1]?.v ?? health.memory_usage} history={memHistory} />
              {health.gpu_usage !== undefined && <ResourceRow label="GPU" value={health.gpu_usage} />}
              <div className="flex items-center gap-3 px-4 py-3 text-ui">
                <HardDrive size={16} className="text-slate-500" aria-hidden />
                <span className="text-slate-200 w-[5.75rem] sm:w-[6.75rem]">Storage</span>
                <span className="text-slate-400">No storage telemetry in this session</span>
              </div>
            </div>
          </Panel>

          <Panel title="Edge nodes">
            <EmptyState icon={Router} title="No edge-node telemetry" detail="Edge-node health appears here once the platform backend is connected." />
          </Panel>
        </div>

        <div className="space-y-5">
          <Panel title="Fault diagnostics" meta={`${faults.length}`}>
            {faults.length === 0 ? (
              <div className="flex items-center gap-2 px-4 py-4 text-ui text-slate-300"><CircleCheck size={16} className="text-cyan-400" aria-hidden />No active faults</div>
            ) : (
              <ul className="divide-y divide-slate-800">
                {faults.map(f => (
                  <li key={f.id} className="flex items-start gap-2.5 px-4 py-3">
                    <TriangleAlert size={15} className="text-sys-fault mt-0.5 shrink-0" aria-hidden />
                    <div className="text-ui text-slate-100 first-letter:uppercase">{f.label}</div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Camera availability" actions={<button type="button" className="link" onClick={() => nav("/cameras")}>Camera Network</button>}>
            <ul className="p-4 space-y-3">
              {DEMO_CAMERAS.map(({ camera_id, reliability_score, status }) => {
                const score = status === "OFFLINE" ? 0 : reliability_score ?? 0;
                return (
                  <li key={camera_id} className="grid grid-cols-[3.5rem_minmax(0,1fr)_3.75rem] items-center gap-3">
                    <span className="num text-xs text-slate-300">{camera_id}</span>
                    <Meter value={score} color={reliabilityColor(score)} label={`${camera_id} reliability`} />
                    <span className={`text-xs text-right ${score > 0 ? "num text-slate-300" : "text-sys-fault font-medium"}`}>{score > 0 ? `${score}%` : "Offline"}</span>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
