import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Copy, Check, X, ChevronRight, FileJson, Download, Lock, ShieldQuestion, ImageOff, SearchX } from "lucide-react";
import { Modal } from "../components/Modal";
import { DEMO_EVIDENCE } from "../services/demoData";
import type { Evidence } from "../types";
import { SeverityBadge, StatusBadge, EmptyState, GuardedButton, PageHeader, Segmented, Timeline, humanize } from "../components/ui";
import { threatTextColor, workflowTone } from "../lib/semantics";
import { formatDateTime } from "../lib/time";

type ReviewFilter = "ALL" | "PENDING" | "VERIFIED" | "FLAGGED";

function CopyHash({ hash }: { hash: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn w-8 h-8"
      aria-label={copied ? "Hash copied" : "Copy hash"}
      title={copied ? "Copied" : "Copy hash"}
      onClick={() => { void navigator.clipboard?.writeText(hash); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }}
    >
      {copied ? <Check size={14} className="text-cyan-300" aria-hidden /> : <Copy size={14} aria-hidden />}
    </button>
  );
}

/** Media slot: the real frame or clip when stored, otherwise an honest absence. */
function Media({ ev, large = false }: { ev: Evidence; large?: boolean }) {
  if (ev.image_url) return <img src={ev.image_url} alt={`Evidence frame ${ev.evidence_id} from ${ev.camera_id}`} className="w-full rounded-lg border border-slate-800" />;
  if (ev.video_url) return <video src={ev.video_url} controls className="w-full rounded-lg border border-slate-800" aria-label={`Evidence clip ${ev.evidence_id}`} />;
  return large ? (
    <div className="media-placeholder rounded-lg border border-slate-800 px-4 py-10 text-center">
      <ImageOff size={20} className="mx-auto text-slate-400 mb-2" aria-hidden />
      <div className="text-ui font-medium text-slate-200">No frame or clip stored</div>
      <div className="text-xs text-slate-400 mt-1">Demo evidence carries metadata only. Captured media needs the evidence storage backend.</div>
    </div>
  ) : (
    <span className="media-placeholder flex items-center justify-center w-16 h-10 rounded-md border border-slate-800" title="No media stored">
      <ImageOff size={14} className="text-slate-500" aria-hidden />
      <span className="sr-only">No media stored</span>
    </span>
  );
}

export default function EvidenceVault() {
  const [evidence] = useState<Evidence[]>(DEMO_EVIDENCE);
  const [review, setReview] = useState<ReviewFilter>("ALL");
  const [risk, setRisk] = useState("ALL");
  const [params, setParams] = useSearchParams();
  const openId = params.get("open");
  const viewing = openId ? evidence.find(e => e.evidence_id === openId) ?? null : null;
  const setViewing = (ev: Evidence | null) =>
    setParams(prev => {
      const next = new URLSearchParams(prev);
      if (ev) next.set("open", ev.evidence_id); else next.delete("open");
      return next;
    });
  const nav = useNavigate();
  const openIncident = (ev: Evidence) => nav(`/incidents?open=${encodeURIComponent(ev.incident_id)}`);

  const filtered = evidence.filter(e =>
    (risk === "ALL" || e.risk_level === risk) && (review === "ALL" || e.operator_status === review));
  const count = (r: ReviewFilter) => evidence.filter(e => r === "ALL" || e.operator_status === r).length;

  const downloadMetadata = (ev: Evidence) => {
    const data = JSON.stringify({ ...ev, image_url: undefined, video_url: undefined }, null, 2);
    const blob = new Blob([data], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${ev.evidence_id}-metadata.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1600px] mx-auto">
      <PageHeader
        title="Evidence Vault"
        description="Scene evidence linked to incidents, with its integrity hash and review state. Every download is an audited custody event."
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="max-w-full max-sm:w-full">
          <Segmented<ReviewFilter>
            label="Filter by review status"
            value={review}
            onChange={setReview}
            options={[
              { value: "ALL", label: "All", count: count("ALL") },
              { value: "PENDING", label: "Pending review", count: count("PENDING") },
              { value: "VERIFIED", label: "Verified", count: count("VERIFIED") },
              { value: "FLAGGED", label: "Flagged", count: count("FLAGGED") },
            ]}
          />
        </div>
        <select aria-label="Filter by risk" value={risk} onChange={e => setRisk(e.target.value)} className="field w-auto min-h-9 py-1.5 text-ui">
          <option value="ALL">All risk levels</option>
          {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map(r => <option key={r} value={r}>{humanize(r)}</option>)}
        </select>
      </div>

      <div className="panel overflow-hidden">
        {filtered.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No evidence matches these filters"
            action={<button type="button" className="btn btn-neutral" onClick={() => { setRisk("ALL"); setReview("ALL"); }}>Clear filters</button>}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-[880px]">
              <thead>
                <tr>
                  <th scope="col" className="th pl-4">Media</th>
                  <th scope="col" className="th">Evidence</th>
                  <th scope="col" className="th">Incident</th>
                  <th scope="col" className="th">Captured</th>
                  <th scope="col" className="th">Object</th>
                  <th scope="col" className="th">Risk</th>
                  <th scope="col" className="th">Review</th>
                  <th scope="col" className="th">Integrity</th>
                  <th scope="col" className="th pr-4"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(ev => (
                  <tr key={ev.id} className="cursor-pointer" aria-selected={viewing?.id === ev.id} onClick={() => setViewing(ev)}>
                    <td className="td pl-4"><Media ev={ev} /></td>
                    <td className="td">
                      <div className="num text-slate-100">{ev.evidence_id}</div>
                      <div className="text-xs text-slate-400">{ev.camera_id} · Sector {ev.sector ?? "—"}</div>
                    </td>
                    <td className="td">
                      <button type="button" className="link num" onClick={e => { e.stopPropagation(); openIncident(ev); }}>{ev.incident_id}</button>
                    </td>
                    <td className="td num text-slate-300 whitespace-nowrap">{formatDateTime(ev.timestamp)}</td>
                    <td className="td text-slate-300"><span className="capitalize">{ev.object_class}</span> · <span className="num">{ev.tracking_id}</span></td>
                    <td className="td"><SeverityBadge level={ev.risk_level || "LOW"} /></td>
                    <td className="td"><StatusBadge status={ev.operator_status} tone={workflowTone(ev.operator_status)} label={ev.operator_status === "PENDING" ? "Pending review" : undefined} /></td>
                    <td className="td">
                      <span className="inline-flex items-center gap-1.5 text-xs text-slate-300" title="A hash is recorded; verifying it needs the stored original.">
                        <ShieldQuestion size={14} className="text-slate-400" aria-hidden />Hash recorded
                      </span>
                    </td>
                    <td className="td pr-4 text-right">
                      <button type="button" className="icon-btn w-8 h-8" aria-label={`Open ${ev.evidence_id}`} onClick={e => { e.stopPropagation(); setViewing(ev); }}>
                        <ChevronRight size={16} aria-hidden />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {openId && !viewing && (
        <div role="alert" className="panel flex flex-wrap items-center gap-3 p-4 text-ui text-slate-200">
          Evidence <span className="num">{openId}</span> was not found.
          <button type="button" className="btn btn-neutral btn-sm ml-auto" onClick={() => setViewing(null)}>Dismiss</button>
        </div>
      )}

      {viewing && (
        <Modal sheet onClose={() => setViewing(null)} labelledBy="evidence-detail-title">
          <div className="sticky top-0 z-10 flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-800" style={{ background: "var(--surface)" }}>
            <div>
              <h2 id="evidence-detail-title" className="num text-lg font-semibold text-slate-50">{viewing.evidence_id}</h2>
              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                <SeverityBadge level={viewing.risk_level || "LOW"} />
                <StatusBadge status={viewing.operator_status} tone={workflowTone(viewing.operator_status)} label={viewing.operator_status === "PENDING" ? "Pending review" : undefined} />
              </div>
            </div>
            <button type="button" onClick={() => setViewing(null)} className="icon-btn -mr-2" aria-label="Close evidence"><X size={18} aria-hidden /></button>
          </div>
          <div className="p-5 space-y-7">
            <Media ev={viewing} large />

            <section aria-labelledby="ev-capture">
              <h3 id="ev-capture" className="panel-title mb-3">Capture</h3>
              <dl className="kv">
                <dt>Incident</dt><dd><button type="button" className="link num" onClick={() => openIncident(viewing)}>{viewing.incident_id}</button></dd>
                <dt>Camera</dt><dd className="num">{viewing.camera_id} · {viewing.sector ?? "—"}</dd>
                <dt>Captured</dt><dd className="num">{formatDateTime(viewing.timestamp)}</dd>
                <dt>Object</dt><dd><span className="capitalize">{viewing.object_class}</span> · <span className="num">{viewing.tracking_id}</span></dd>
                <dt>Detection confidence</dt><dd className="num">{viewing.confidence}%</dd>
                <dt>Threat score</dt><dd className="num" style={{ color: threatTextColor(viewing.risk_level || "LOW") }}>{viewing.threat_score} / 100</dd>
              </dl>
            </section>

            <section aria-labelledby="ev-integrity">
              <h3 id="ev-integrity" className="panel-title mb-3">Integrity</h3>
              <div className="rounded-lg border border-slate-800 p-3" style={{ background: "var(--rail)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">SHA-256</span>
                  <CopyHash hash={viewing.hash} />
                </div>
                <div className="num text-xs text-slate-100 break-all">{viewing.hash}</div>
                <p className="text-xs text-slate-400 mt-2 flex items-center gap-1.5"><ShieldQuestion size={13} aria-hidden />Not verified: demo hashes are truncated, and verification needs the stored original.</p>
              </div>
            </section>

            <section aria-labelledby="ev-custody">
              <h3 id="ev-custody" className="panel-title mb-3">Chain of custody</h3>
              <Timeline
                label="Chain of custody"
                items={[
                  { title: <>Captured by <span className="num">{viewing.camera_id}</span></>, time: viewing.timestamp },
                  { title: <>Linked to incident <span className="num">{viewing.incident_id}</span></> },
                  { title: viewing.operator_status === "PENDING" ? "Awaiting operator review" : `Review: ${humanize(viewing.operator_status)}`, state: viewing.operator_status === "PENDING" ? "pending" : "done" },
                ]}
              />
              <p className="text-xs text-slate-400 mt-3">Downloads, reviews and legal holds are recorded here once the evidence backend is connected.</p>
            </section>

            <section aria-labelledby="ev-actions" className="space-y-2">
              <h3 id="ev-actions" className="panel-title mb-3">Actions</h3>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => downloadMetadata(viewing)} className="btn btn-neutral"><FileJson size={15} aria-hidden />Download metadata</button>
                <GuardedButton permission="evidence.download" className="btn btn-neutral" disabled title="Signed downloads need the evidence storage backend">
                  <Download size={15} aria-hidden />Download original
                </GuardedButton>
                <GuardedButton permission="evidence.legal_hold" className="btn btn-neutral" disabled title="Legal hold needs the evidence backend">
                  <Lock size={15} aria-hidden />Place legal hold
                </GuardedButton>
              </div>
              <p className="text-xs text-slate-400">Original download and legal hold are unavailable in this session: no evidence backend is connected.</p>
            </section>
          </div>
        </Modal>
      )}
    </div>
  );
}
