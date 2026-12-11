import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ShieldAlert, ShieldCheck, TriangleAlert, ArrowLeft } from "lucide-react";
import { ConsoleProviders } from "../components/Layout";
import { useOperations } from "../hooks/useOperations";
import { useSystemStatus } from "../hooks/useSystemStatus";
import { useAuth } from "../hooks/useAuth";
import { BrandMark, sentenceCase, timeAgo } from "../components/ui";
import { derivePosture, deriveSectors } from "../lib/posture";
import { THREAT, THREAT_TEXT, SYS_FAULT, INFO_FILL, type ThreatLevel } from "../lib/semantics";
import { DEMO_CAMERAS } from "../services/demoData";
import { formatTime, formatWeekday } from "../lib/time";

/*
 * Wall view: a read-only display for a monitor read from about 3 m in the control room.
 * Posture, six sectors, the newest unacknowledged critical alert and three figures, at roughly
 * twice the desk type scale. It reads the same operations store and posture logic as the
 * Command Center. Live sessions agree through the API and event stream; in demo mode each tab has its
 * own in-memory store, so desk actions in another tab do not reach the wall (known gap). Nothing on it can be actioned.
 */
function Wall() {
  const { alerts, incidents, tracks } = useOperations();
  const { faults } = useSystemStatus();
  const { isDemo } = useAuth();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    const prev = document.title;
    document.title = "IBVAP wall view";
    return () => { document.title = prev; };
  }, []);

  const posture = derivePosture(alerts, incidents);
  const sectors = deriveSectors(alerts);
  const top = posture.top;
  const hue = top === "NONE" ? INFO_FILL : THREAT[top as ThreatLevel];
  const wordColor = top === "NONE" ? "var(--ink)" : THREAT_TEXT[top as ThreatLevel];
  const newestCritical = alerts
    .filter(a => a.severity === "CRITICAL" && !a.acknowledged && a.status !== "RESOLVED")
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
  const unackedAlerts = alerts.filter(a => !a.acknowledged && a.status !== "RESOLVED").length;
  const activeTracks = tracks.filter(t => t.status === "ACTIVE").length;
  const onlineCameras = DEMO_CAMERAS.filter(c => c.status === "ONLINE").length;

  return (
    <div className="min-h-dvh flex flex-col gap-6 p-6 xl:p-10" style={{ background: "var(--bg)" }}>
      <h1 className="sr-only">IBVAP wall view</h1>
      {/* Header: identity, faults, clock. */}
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex items-center gap-3">
          <BrandMark size={44} />
          <div>
            <div className="text-wall-md font-semibold text-slate-50 leading-tight" style={{ fontFamily: "var(--font-display)" }}>IBVAP</div>
            <div className="text-ui text-slate-400 leading-tight">Wall view · read only</div>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {faults.length > 0 && (
            <div role="status" className="flex items-center gap-2 rounded-full border border-dashed px-4 py-1.5 text-wall-md font-semibold text-sys-fault" style={{ borderColor: "var(--fault-border)", background: "var(--fault-tint)" }}>
              <TriangleAlert size={20} aria-hidden />
              Degraded · {faults.length} fault{faults.length > 1 ? "s" : ""}
            </div>
          )}
          {isDemo && <div className="badge badge-demo rounded-full px-3 py-1 text-ui">Demo data</div>}
          <div className="text-right">
            <div className="font-mono text-wall-lg font-medium text-slate-50 leading-none tabular">{formatTime(now)}</div>
            <div className="text-ui text-slate-400 mt-1">{formatWeekday(now)}</div>
          </div>
          <Link to="/" className="btn btn-ghost" aria-label="Back to the console">
            <ArrowLeft size={16} aria-hidden />Console
          </Link>
        </div>
      </header>

      <main className="flex-1 grid gap-6 grid-cols-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Posture and the newest critical. */}
        <section aria-label="Threat posture" className="panel p-8 flex flex-col gap-8" style={top === "NONE" ? undefined : { background: `linear-gradient(160deg, ${hue}${posture.handled ? "0d" : "1c"}, var(--surface) 55%)` }}>
          <div>
            <div className="label-caps !text-ui">Threat posture</div>
            <div className="flex items-center gap-5 mt-2">
              <span aria-hidden style={{ color: wordColor }}>
                {top === "NONE" || posture.handled ? <ShieldCheck size={72} strokeWidth={1.5} /> : <ShieldAlert size={72} strokeWidth={1.5} />}
              </span>
              <div className="figure text-wall-hero font-semibold leading-none" style={{ color: wordColor }}>{posture.word}</div>
            </div>
            <p role="status" className={`mt-4 text-wall-lg ${posture.unacked ? "text-red-200 font-semibold" : "text-slate-300"}`}>{posture.hint}</p>
          </div>

          <div className="mt-auto rounded-2xl border p-6" style={newestCritical ? { borderColor: "var(--critical-border)", background: "var(--critical-tint)" } : { borderColor: "var(--line)" }}>
            <div className="label-caps !text-ui">Newest unacknowledged critical alert</div>
            {newestCritical ? (
              <>
                <div className="mt-2 text-wall-xl font-semibold text-slate-50 leading-tight">{sentenceCase(newestCritical.title)}</div>
                <div className="mt-2 text-wall-md text-slate-300">
                  <span className="font-mono">{newestCritical.camera_id}</span>
                  {newestCritical.sector && <> · Sector <span className="font-mono">{newestCritical.sector}</span></>}
                  {" · "}{timeAgo(newestCritical.timestamp, now.getTime())}
                </div>
              </>
            ) : (
              <div className="mt-2 flex items-center gap-3 text-wall-lg text-slate-300">
                <ShieldCheck size={28} className="text-signal-400" aria-hidden />None. Every critical alert has been acknowledged.
              </div>
            )}
          </div>
        </section>

        {/* Sectors: printed state in every cell. */}
        <section aria-label="Sector status" className="panel p-8 flex flex-col">
          <div className="label-caps !text-ui mb-4">Sectors</div>
          <ul className="flex-1 grid grid-cols-2 sm:grid-cols-3 gap-4">
            {sectors.map(sct => {
              const c = sct.level ? THREAT[sct.level] : sct.fault ? SYS_FAULT : INFO_FILL;
              const text = sct.level ? THREAT_TEXT[sct.level] : sct.fault ? SYS_FAULT : "var(--color-slate-400)";
              return (
                <li
                  key={sct.letter}
                  aria-label={`Sector ${sct.letter}: ${sct.word}${sct.openCount ? `, ${sct.openCount} open alert${sct.openCount > 1 ? "s" : ""}` : ""}`}
                  className="rounded-2xl flex flex-col items-center justify-center gap-1 py-6 min-h-[9rem]"
                  style={{
                    background: sct.level ? `${c}1a` : "var(--surface-tint)",
                    boxShadow: `inset 0 0 0 ${sct.level ? 2 : 1}px ${c}${sct.level ? "88" : "44"}`,
                    ...(sct.fault && !sct.level ? { backgroundImage: `repeating-linear-gradient(135deg, ${c}14 0 6px, transparent 6px 12px)` } : {}),
                  }}
                >
                  <span aria-hidden className="figure text-wall-figure font-semibold text-slate-50 leading-none">{sct.letter}</span>
                  <span aria-hidden className="text-wall-md font-semibold" style={{ color: text }}>
                    {sct.word}{sct.openCount > 0 && <span className="font-mono"> {sct.openCount}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      </main>

      {/* Figures */}
      <section aria-label="Operational summary" className="grid grid-cols-1 sm:grid-cols-3 gap-px rounded-[var(--radius)] overflow-hidden border border-slate-800" style={{ background: "var(--line)" }}>
        {[
          { label: "Unacknowledged alerts", value: unackedAlerts, critical: posture.unacked > 0 && top === "CRITICAL" },
          { label: "Active tracks", value: activeTracks },
          { label: "Live cameras", value: `${onlineCameras} / ${DEMO_CAMERAS.length}`, fault: onlineCameras < DEMO_CAMERAS.length },
        ].map(f => (
          <div key={f.label} className="px-8 py-6" style={{ background: f.critical ? "var(--critical-wash)" : "var(--surface)" }}>
            <div className={`label-caps !text-ui ${f.critical ? "!text-red-200" : f.fault ? "!text-sys-fault" : ""}`}>{f.label}</div>
            <div className={`figure text-wall-figure font-semibold leading-tight mt-1 ${f.critical ? "text-red-300" : "text-slate-50"}`}>{f.value}</div>
          </div>
        ))}
      </section>
    </div>
  );
}

export default function WallView() {
  return (
    <ConsoleProviders>
      <Wall />
    </ConsoleProviders>
  );
}
