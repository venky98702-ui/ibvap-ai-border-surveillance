import { useState } from "react";
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { PageHeader, Panel, SeverityBadge, StatStrip, Meter, humanize } from "../components/ui";
import { THREAT, THREAT_TEXT, INFO_FILL, isThreatLevel } from "../lib/semantics";
import { useOperations } from "../hooks/useOperations";
import { DEMO_CAMERAS } from "../services/demoData";
import { isLast24h } from "../lib/alertStats";

/*
 * Detections (persons, vehicles) are a static demo dataset: there is no detection store.
 * Threat events are NOT static: they are the alerts in this console (useOperations), so the
 * counts here always match Threat Intelligence, the Command Center and Camera Network.
 */
const detectionsByHour = [
  { hour: "00", persons: 1, vehicles: 0 },
  { hour: "02", persons: 0, vehicles: 1 },
  { hour: "04", persons: 1, vehicles: 0 },
  { hour: "06", persons: 2, vehicles: 1 },
  { hour: "08", persons: 3, vehicles: 6 },
  { hour: "10", persons: 3, vehicles: 5 },
  { hour: "12", persons: 4, vehicles: 5 },
  { hour: "14", persons: 3, vehicles: 4 },
  { hour: "16", persons: 5, vehicles: 6 },
  { hour: "18", persons: 3, vehicles: 4 },
  { hour: "20", persons: 2, vehicles: 3 },
  { hour: "22", persons: 2, vehicles: 3 },
];
const detectionsByCamera: Record<string, number> = { "CAM-01": 18, "CAM-02": 11, "CAM-03": 22, "CAM-04": 9, "CAM-05": 7 };

const LEVELS = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/*
 * Aggregate threat counts are not a severity level, so they are drawn in the bright
 * neutral, with detections in the accent. Only the per-severity breakdown uses threat hues.
 */
const SERIES_THREATS = "var(--ink)";
const SERIES_PERSONS = "var(--accent)";
const SERIES_VEHICLES = INFO_FILL;

const TOOLTIP_STYLE = { background: "var(--surface-raised)", border: "1px solid var(--line-strong)", borderRadius: 10, fontFamily: "Inter, sans-serif", fontSize: 12, color: "var(--color-slate-200)", boxShadow: "0 8px 24px rgba(16,24,40,0.12)" };
const AXIS_TICK = { fill: "var(--color-slate-500)", fontSize: 11, fontFamily: "Inter, sans-serif" };
const GRID = "var(--line)";

function ChartKey({ items }: { items: [string, string][] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300" aria-label="Legend">
      {items.map(([label, color]) => (
        <li key={label} className="flex items-center gap-1.5">
          <span aria-hidden className="w-2.5 h-2.5 rounded-sm" style={{ background: color }} />
          {label}
        </li>
      ))}
    </ul>
  );
}

const RANGES = [
  { value: "24h", label: "24 hours", available: true },
  { value: "7d", label: "7 days", available: false },
  { value: "30d", label: "30 days", available: false },
];

export default function Analytics() {
  const [range, setRange] = useState("24h");
  const { alerts, incidents } = useOperations();
  const threats = alerts.filter(a => isThreatLevel(a.severity) && isLast24h(a.timestamp));

  const hourlyData = detectionsByHour.map(h => ({
    ...h,
    threats: threats.filter(a => Math.floor(new Date(a.timestamp).getHours() / 2) * 2 === Number(h.hour)).length,
  }));
  const totals = {
    threats: threats.length,
    persons: sum(detectionsByHour.map(h => h.persons)),
    vehicles: sum(detectionsByHour.map(h => h.vehicles)),
  };
  const peak = hourlyData.reduce((p, h) => (h.threats > p.threats ? h : p), hourlyData[0]);
  const tracked = DEMO_CAMERAS.filter(c => detectionsByCamera[c.camera_id] !== undefined);
  const cameraData = tracked.map(c => ({
    name: c.camera_id,
    threats: threats.filter(a => a.camera_id === c.camera_id).length,
    detections: detectionsByCamera[c.camera_id],
  }));
  const riskData = LEVELS.map(name => ({ name, value: threats.filter(a => a.severity === name).length }));
  const riskMax = Math.max(1, ...riskData.map(r => r.value));
  const sectors = tracked.map(c => {
    const own = threats.filter(a => a.camera_id === c.camera_id);
    const risk = LEVELS.find(l => own.some(a => a.severity === l)) ?? null;
    return { sector: c.sector, cameras: 1, alerts: own.length, incidents: incidents.filter(i => i.camera_id === c.camera_id).length, risk };
  }).sort((x, y) => (x.risk ? LEVELS.indexOf(x.risk) : 9) - (y.risk ? LEVELS.indexOf(y.risk) : 9) || y.alerts - x.alerts);

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1600px] mx-auto">
      <PageHeader
        title="Analytics"
        description={<>Detection and threat trends by hour, camera and sector. <span className="text-slate-300">Threat events are the alerts in this console; person and vehicle counts are a static demo dataset.</span> <span id="range-note">7- and 30-day views need stored history, which the demo dataset does not have.</span></>}
        actions={
          <div className="seg" role="group" aria-label="Time range">
            {RANGES.map(r => (
              <button
                key={r.value}
                type="button"
                aria-pressed={range === r.value}
                disabled={!r.available}
                aria-describedby={r.available ? undefined : "range-note"}
                onClick={() => setRange(r.value)}
                className="disabled:text-slate-600 disabled:cursor-not-allowed"
              >
                {r.label}
              </button>
            ))}
          </div>
        }
      />

      <StatStrip
        label="Last 24 hours"
        items={[
          { label: "Detections", value: totals.persons + totals.vehicles, detail: `Persons and vehicles, ${cameraData.length} cameras` },
          { label: "Threat events", value: totals.threats, detail: totals.threats ? `Peak ${peak.hour}:00–${String(Number(peak.hour) + 2).padStart(2, "0")}:00` : "None in the last 24 hours" },
          { label: "Person detections", value: totals.persons },
          { label: "Vehicle detections", value: totals.vehicles },
        ]}
      />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <Panel title="Activity by hour" meta="Last 24 hours" actions={<ChartKey items={[["Threat events", SERIES_THREATS], ["Persons", SERIES_PERSONS], ["Vehicles", SERIES_VEHICLES]]} />}>
          <div className="p-4 pt-5 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={hourlyData} margin={{ top: 4, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="hour" tick={AXIS_TICK} tickFormatter={v => `${v}:00`} axisLine={{ stroke: GRID }} tickLine={false} />
                <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip contentStyle={TOOLTIP_STYLE} labelFormatter={v => `${v}:00`} cursor={{ stroke: "var(--line-hover)" }} />
                <Area type="monotone" dataKey="persons" stroke={SERIES_PERSONS} fill={SERIES_PERSONS} fillOpacity={0.14} strokeWidth={2} name="Persons" />
                <Area type="monotone" dataKey="vehicles" stroke={SERIES_VEHICLES} fill={SERIES_VEHICLES} fillOpacity={0.06} strokeWidth={1.75} name="Vehicles" />
                <Area type="monotone" dataKey="threats" stroke={SERIES_THREATS} fill="transparent" strokeWidth={2} name="Threat events" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>

        <Panel title="By camera" meta="Last 24 hours" actions={<ChartKey items={[["Threat events", SERIES_THREATS], ["Detections", SERIES_PERSONS]]} />}>
          <div className="p-4 pt-5 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cameraData} margin={{ top: 4, right: 8, left: -18, bottom: 0 }} barGap={4}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="name" tick={AXIS_TICK} axisLine={{ stroke: GRID }} tickLine={false} />
                <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "var(--hover)" }} />
                <Bar dataKey="threats" fill={SERIES_THREATS} radius={[3, 3, 0, 0]} name="Threat events" maxBarSize={18} />
                <Bar dataKey="detections" fill={SERIES_PERSONS} fillOpacity={0.7} radius={[3, 3, 0, 0]} name="Detections" maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>

        <Panel title="Threat events by severity" meta={`${totals.threats} event${totals.threats === 1 ? "" : "s"}, last 24 hours`}>
          <ul className="p-4 space-y-3.5">
            {riskData.map(r => (
              <li key={r.name} className="grid grid-cols-[5.5rem_minmax(0,1fr)_2rem] items-center gap-3">
                <span className="text-ui" style={{ color: THREAT_TEXT[r.name] }}>{humanize(r.name)}</span>
                <Meter value={r.value} max={riskMax} color={THREAT[r.name]} label={`${humanize(r.name)}: ${r.value}`} className="h-2.5" />
                <span className="num text-right text-slate-100">{r.value}</span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Sectors" meta={`${totals.threats} alert${totals.threats === 1 ? "" : "s"} in total. Highest risk first`}>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col" className="th pl-4">Sector</th>
                  <th scope="col" className="th text-right">Cameras</th>
                  <th scope="col" className="th text-right">Alerts</th>
                  <th scope="col" className="th text-right">Incidents</th>
                  <th scope="col" className="th pr-4">Highest risk</th>
                </tr>
              </thead>
              <tbody>
                {sectors.map(row => (
                  <tr key={row.sector}>
                    <td className="td pl-4 num text-slate-100">{row.sector}</td>
                    <td className="td num text-right">{row.cameras}</td>
                    <td className="td num text-right">{row.alerts}</td>
                    <td className="td num text-right">{row.incidents}</td>
                    <td className="td pr-4">{row.risk ? <SeverityBadge level={row.risk} /> : <span className="text-ui text-slate-400">None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </div>
  );
}
