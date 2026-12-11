import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Crosshair, Maximize2, VideoOff, X, ZoomIn, ZoomOut } from "lucide-react";
import {
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useId,
  type MouseEvent,
} from "react";
import type {
  Camera,
  Detection,
  FeedState,
  PTZState,
} from "../types";
import { useReportFault } from "../hooks/useSystemStatus";
import { THREAT, THREAT_TEXT_ON_DARK as THREAT_TEXT, SYS_FAULT_ON_DARK as SYS_FAULT } from "../lib/semantics";
import { useCameraZones } from "../hooks/useOperations";
import { useSettings } from "../hooks/useSettings";
import type { Zone, ZoneType } from "../types";
import { formatDateTime } from "../lib/time";

/*
 * Zones are coloured by the alert they raise (same rule as the Virtual Zones page):
 * SAFE → LOW, WARNING → HIGH, RESTRICTED → CRITICAL.
 */
const RISK_COLORS: Record<string, string> = {
  ...THREAT,
  SAFE: THREAT.LOW,
  WARNING: THREAT.HIGH,
  RESTRICTED: THREAT.CRITICAL,
};

/** Lighter tints of the threat colours for text on the dark label plates (≥7:1). */
const RISK_TEXT: Record<string, string> = {
  ...THREAT_TEXT,
  SAFE: THREAT_TEXT.LOW,
  WARNING: THREAT_TEXT.HIGH,
  RESTRICTED: THREAT_TEXT.CRITICAL,
};

/**
 * Some demo clips have a circular "binocular" mask baked into the footage.
 * The black corners carry no picture, so the only honest fix is to show the
 * largest clear 16:9 window. Values were measured from frames across each
 * clip (centred crop where all four corners stop being black). Remove an
 * entry when the clip is replaced with unmasked footage.
 */
const FRAME_CROP: Record<string, number> = {
  "/videos/cam01.mp4": 1.32,
  "/videos/cam03.mp4": 1.18,
};

/** Zone type → severity of the alert it raises (shared with the Virtual Zones page). */
const ZONE_SEVERITY: Record<ZoneType, "LOW" | "HIGH" | "CRITICAL"> = {
  SAFE: "LOW",
  WARNING: "HIGH",
  RESTRICTED: "CRITICAL",
  CRITICAL: "CRITICAL",
};

interface ZoneShape {
  key: string;
  type: ZoneType;
  points: string;
  minX: number;
  minY: number;
  maxY: number;
  stroke: string;
  fill: string;
  text: string;
  /** SAFE zones are drawn faintly and not labelled: they raise no alert. */
  labelled: boolean;
}

function toShape(zone: Zone): ZoneShape {
  const hue = THREAT[ZONE_SEVERITY[zone.type]];
  const xs = zone.points.map(p => p.x);
  const ys = zone.points.map(p => p.y);
  const safe = zone.type === "SAFE";
  return {
    key: zone.id,
    type: zone.type,
    points: zone.points.map(p => `${p.x},${p.y}`).join(" "),
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
    stroke: `${hue}${safe ? "40" : "8c"}`,
    fill: `${hue}${safe ? "05" : "0d"}`,
    text: THREAT_TEXT[ZONE_SEVERITY[zone.type]],
    labelled: !safe,
  };
}

const MAX_RECONNECT_ATTEMPTS = 3;
/** A first connection that shows no frame within this time is treated as a failed stream. */
const CONNECT_TIMEOUT_MS = 15000;

interface Props {
  camera?: Camera | null;
  detections?: Detection[];
  showPTZ?: boolean;
  onFullscreen?: () => void;
  compact?: boolean;
  isFullscreen?: boolean;
  onClose?: () => void;
  /** Notified whenever the feed's connection state changes. */
  onFeedStateChange?: (state: FeedState) => void;
  /** The surrounding tile already names the camera; drop the duplicate caption. */
  hideCaption?: boolean;
}

/* ------------------------------------------------------------------ */
/* Label layout                                                        */
/* ------------------------------------------------------------------ */

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 3;

function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.w + GAP && a.x + a.w + GAP > b.x && a.y < b.y + b.h + GAP && a.y + a.h + GAP > b.y;
}

function fits(box: Box, stage: { w: number; h: number }) {
  return box.x >= 2 && box.y >= 2 && box.x + box.w <= stage.w - 2 && box.y + box.h <= stage.h - 2;
}

/** First candidate that stays in frame and clears every obstacle; otherwise the first one, clamped. */
function place(candidates: Box[], obstacles: Box[], stage: { w: number; h: number }): Box {
  const clear = candidates.find(c => fits(c, stage) && !obstacles.some(o => overlaps(c, o)));
  const chosen = clear ?? candidates[0];
  return {
    ...chosen,
    x: Math.min(Math.max(chosen.x, 2), Math.max(2, stage.w - chosen.w - 2)),
    y: Math.min(Math.max(chosen.y, 2), Math.max(2, stage.h - chosen.h - 2)),
  };
}

/**
 * Label box metrics for JetBrains Mono (advance width 0.6em), plus 0.05em per
 * character when the label uses `tracking-wider`, 6px/3px padding and a 1px border.
 */
function metrics(fontPx: number) {
  const lineH = Math.round(fontPx * 1.35);
  return {
    lineH,
    size: (lines: string[], tracked = false) => ({
      w: Math.ceil(Math.max(...lines.map(l => l.length)) * fontPx * (tracked ? 0.65 : 0.6)) + 14,
      h: lines.length * lineH + 8,
    }),
  };
}

/** Horizontal anchor: start at the box's left edge, or end at its right edge if that would overflow. */
function anchorX(boxLeft: number, boxRight: number, labelW: number, stageW: number) {
  return boxLeft + labelW <= stageW - 2 ? boxLeft : boxRight - labelW;
}

/** Candidate spots for a label around a box, in preference order. */
function around(box: Box, label: { w: number; h: number }, stageW: number): Box[] {
  const x = anchorX(box.x, box.x + box.w, label.w, stageW);
  return [
    { x, y: box.y - label.h - 4, ...label }, // above
    { x, y: box.y + box.h + 4, ...label }, // below
    { x: box.x - label.w - 4, y: box.y, ...label }, // left, top-aligned
    { x: box.x + box.w + 4, y: box.y, ...label }, // right, top-aligned
    { x: box.x - label.w - 4, y: box.y + box.h - label.h, ...label }, // left, bottom-aligned
    { x: box.x + box.w + 4, y: box.y + box.h - label.h, ...label }, // right, bottom-aligned
    { x: box.x + 2, y: box.y + 2, ...label }, // inside, top
  ];
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}





export default function SurveillanceVideo(props: Props) {
  // Defensive guard: prevents a blank React screen if a camera is temporarily undefined.
  // Kept outside the feed component so the feed's hooks always run in the same order.
  if (!props.camera) {
    return (
      <div className="theme-dark w-full min-h-[220px] flex items-center justify-center no-signal-bg border border-slate-800">
        <span className="text-ui text-slate-400">Camera data unavailable</span>
      </div>
    );
  }
  return <SurveillanceFeed {...props} camera={props.camera} />;
}

function SurveillanceFeed({
  camera,
  detections = [],
  showPTZ = false,
  onFullscreen,
  compact = false,
  isFullscreen = false,
  onClose,
  onFeedStateChange,
  hideCaption = false,
}: Props & { camera: Camera }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const hudLeftRef = useRef<HTMLDivElement>(null);
  const hudRightRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const ptzRef = useRef<HTMLDivElement>(null);
  const retryTimer = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const instanceId = useId();

  const [ptz, setPTZ] = useState<PTZState>({
    panX: 0,
    panY: 0,
    zoom: 1,
  });

  const [loaded, setLoaded] = useState(false);

  // Stream link state. `attempt` counts consecutive failures; `nonce` remounts the <video> to retry.
  const [link, setLink] = useState<"connecting" | "live" | "reconnecting" | "disconnected">("connecting");
  const [attempt, setAttempt] = useState(0);
  const [nonce, setNonce] = useState(0);

  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [obstacles, setObstacles] = useState<Box[]>([]);

  const isThermal =
    camera.type === "THERMAL CAMERA";

  const isNightVision =
    camera.type === "NIGHT VISION";

  const hasVideoSource =
    Boolean(camera.video_source && camera.video_source.trim());

  const feedState: FeedState =
    camera.status === "OFFLINE"
      ? "unavailable"
      : !hasVideoSource
      ? "simulated"
      : link;

  const showsPicture = feedState === "live" || feedState === "simulated";
  // Small stages (grid tiles, phones): one-row PTZ strip, merged detection labels, essential HUD only.
  const smallStage = stage.w > 0 && stage.w < 520;

  // Overlays follow Settings and the camera's own configured zones (edited on Virtual Zones).
  const settings = useSettings();
  const cameraZones = useCameraZones(camera.camera_id);
  const zoneShapes = settings.zoneOverlays ? cameraZones.filter(z => z.active).map(toShape) : [];
  const visibleDetections = settings.aiOverlays ? detections : [];
  const crop = (camera.video_source && FRAME_CROP[camera.video_source]) || 1;

  const clearRetryTimer = () => {
    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  };

  /*
   * Reset component state whenever the camera or video source changes.
   * This prevents stale link errors, loading states, PTZ positions,
   * and overlays from carrying over to another camera.
   */
  useEffect(() => {
    clearRetryTimer();
    attemptRef.current = 0;
    setLink("connecting");
    setAttempt(0);
    setLoaded(false);

    setPTZ({
      panX: 0,
      panY: 0,
      zoom: 1,
    });
  }, [camera.id, camera.video_source]);

  useEffect(() => clearRetryTimer, []);

  useEffect(() => {
    // A local video_source is recorded demo footage (real streams use LivePlayer), so playing it
    // is reported as "simulated", never "live". The internal link state still drives overlays.
    onFeedStateChange?.(feedState === "live" && hasVideoSource ? "simulated" : feedState);
  }, [feedState, hasVideoSource, onFeedStateChange]);

  // A dropped or failed stream is a system fault; an intentionally offline camera is shown on its tile and KPIs.
  useReportFault(
    `feed:${camera.camera_id}:${instanceId}`,
    feedState === "disconnected"
      ? `${camera.camera_id} no signal`
      : feedState === "reconnecting"
      ? `${camera.camera_id} reconnecting`
      : null
  );

  /*
   * IMPORTANT:
   * Release the video resource when this component unmounts
   * or when the source changes.
   *
   * This is especially important when leaving the
   * Live Surveillance page.
   */
  useEffect(() => {
    return () => {
      const video = videoRef.current;

      if (video) {
        video.pause();

        video.removeAttribute("src");

        try {
          video.load();
        } catch {
          // Safe cleanup.
        }
      }
    };
  }, [camera.video_source]);

  /* Stage size, for placing HTML labels over the stretched SVG geometry. */
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /* HUD, bottom bar and PTZ panel are obstacles the labels must avoid. */
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const origin = el.getBoundingClientRect();
    const boxes: Box[] = [];
    for (const ref of [hudLeftRef, hudRightRef, barRef, ptzRef]) {
      const r = ref.current?.getBoundingClientRect();
      if (r && r.width > 0) boxes.push({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
    }
    setObstacles(prev =>
      prev.length === boxes.length && prev.every((b, i) => b.x === boxes[i].x && b.y === boxes[i].y && b.w === boxes[i].w && b.h === boxes[i].h)
        ? prev
        : boxes
    );
  }, [stage.w, stage.h, feedState, showPTZ, camera.id]);

  const applyPTZ = useCallback(
    (nextPTZ: PTZState) => {
      const video = videoRef.current;

      if (!video) return;

      video.style.transform =
        `translate(${nextPTZ.panX}px, ${nextPTZ.panY}px) ` +
        `scale(${nextPTZ.zoom})`;

      video.style.transition =
        "transform 0.2s ease";
    },
    []
  );

  const movePTZ = useCallback(
    (dx: number, dy: number) => {
      setPTZ((previous) => {
        const next: PTZState = {
          ...previous,

          panX: Math.max(
            -80,
            Math.min(
              80,
              previous.panX + dx
            )
          ),

          panY: Math.max(
            -60,
            Math.min(
              60,
              previous.panY + dy
            )
          ),
        };

        applyPTZ(next);

        return next;
      });
    },
    [applyPTZ]
  );

  const zoomPTZ = useCallback(
    (delta: number) => {
      setPTZ((previous) => {
        const next: PTZState = {
          ...previous,

          zoom: Math.max(
            1,
            Math.min(
              3,
              previous.zoom + delta
            )
          ),
        };

        applyPTZ(next);

        return next;
      });
    },
    [applyPTZ]
  );

  const resetPTZ = useCallback(() => {
    const next: PTZState = {
      panX: 0,
      panY: 0,
      zoom: 1,
    };

    setPTZ(next);
    applyPTZ(next);
  }, [applyPTZ]);

  /*
   * The stream failed or dropped. Release it, then retry with backoff
   * (1.5s, 3s, 6s). After the last attempt the feed is marked disconnected
   * and stays that way until an operator retries. The console never falls
   * back to a simulated picture for a camera that should be live.
   */
  const handleVideoError = useCallback(() => {
    const video = videoRef.current;

    if (video) {
      video.pause();

      video.removeAttribute("src");

      try {
        video.load();
      } catch {
        // Safe fallback.
      }
    }

    setLoaded(false);
    clearRetryTimer();

    const failures = attemptRef.current;
    if (failures >= MAX_RECONNECT_ATTEMPTS) {
      setLink("disconnected");
      return;
    }
    attemptRef.current = failures + 1;
    setAttempt(failures + 1);
    setLink("reconnecting");
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = null;
      setNonce(n => n + 1);
    }, 1500 * 2 ** failures);
  }, []);

  // Never spin forever: a connect or reconnect attempt that shows no frame within CONNECT_TIMEOUT_MS
  // counts as a failure, so the normal retry path ends in "No signal" with a Retry button.
  // nonce changes on every attempt, which restarts the clock for that attempt.
  useEffect(() => {
    if (feedState !== "connecting" && feedState !== "reconnecting") return;
    const t = window.setTimeout(handleVideoError, CONNECT_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [feedState, handleVideoError, nonce]);

  const markFrameReady = useCallback(() => {
    clearRetryTimer();
    setLoaded(true);
    setLink("live");
    attemptRef.current = 0;
    setAttempt(0);
  }, []);

  const retryNow = useCallback(() => {
    clearRetryTimer();
    attemptRef.current = 0;
    setAttempt(0);
    setLink("reconnecting");
    setNonce(n => n + 1);
  }, []);

  const videoSrc =
    camera.video_source && nonce > 0
      ? `${camera.video_source}${camera.video_source.includes("?") ? "&" : "?"}retry=${nonce}`
      : camera.video_source;

  const filterStyle = isThermal
    ? "sepia(1) saturate(3) hue-rotate(320deg) brightness(0.8)"
    : isNightVision
    ? "grayscale(1) brightness(1.3) contrast(1.2)"
    : undefined;

  const simulatedBackground = isThermal
    ? "linear-gradient(135deg, #1a0a00 0%, #3d1800 40%, #6b2800 70%, #1a0000 100%)"
    : isNightVision
    ? "linear-gradient(135deg, #000 0%, #0a1200 50%, #040d00 100%)"
    : "linear-gradient(135deg, #060a13 0%, #11141b 100%)";

  /* ---------------- Overlay layout (px, in stage space) ---------------- */

  const fontPx = stage.w > 0 && stage.w < 900 ? 11 : 12;
  const { lineH, size } = metrics(fontPx);
  const hasStage = stage.w > 0 && stage.h > 0;
  const hudBottom = Math.max(0, ...obstacles.filter(o => o.y < stage.h / 2).map(o => o.y + o.h));
  const barTop = barRef.current ? stage.h - barRef.current.offsetHeight : stage.h;

  const zoneLabels: (Box & { zone: ZoneShape })[] = [];
  const detectionLabels: { det: Detection; id: Box; meta: Box | null; metaLines: string[] }[] = [];

  if (hasStage && showsPicture) {
    const placed: Box[] = [...obstacles];

    for (const det of visibleDetections) {
      const bx = (det.bounding_box.x / 100) * stage.w;
      const by = (det.bounding_box.y / 100) * stage.h;
      const bw = (det.bounding_box.width / 100) * stage.w;
      const bh = (det.bounding_box.height / 100) * stage.h;

      const idText = `${det.object_type.toUpperCase()} #${det.tracking_id}`;
      // On recorded demo footage boxes are placed by zone, not tracked on the image: say so.
      const metaLines = hasVideoSource
        ? ["SIMULATED POSITION", `CONF ${det.confidence}% · ${det.zone}`, `RISK ${det.risk_level}`]
        : [`CONF ${det.confidence}% · ${det.zone}`, `TRACK ACTIVE · RISK ${det.risk_level}`];
      const box: Box = { x: bx, y: by, w: bw, h: bh };

      if (smallStage) {
        // One two-line plate: identity + confidence, then zone + risk.
        const lines = hasVideoSource
          ? [`${idText} · SIMULATED`, `${det.zone} · ${det.risk_level}`]
          : [`${idText} · ${det.confidence}%`, `${det.zone} · ${det.risk_level}`];
        const plate = place(around(box, size(lines, true), stage.w), placed, stage);
        placed.push(plate);
        detectionLabels.push({ det, id: plate, meta: null, metaLines: lines });
        continue;
      }

      // The box itself is not an obstacle (labels may sit inside it as a last resort),
      // but every label must clear the HUD, zone labels and other detections' labels.
      const id = place(around(box, size([idText], true), stage.w), placed, stage);
      placed.push(id);

      // Metadata stacks around the box and its ID label together, so the two never overlap.
      const meta = place(around(union(box, id), size(metaLines), stage.w), placed, stage);
      placed.push(meta);

      detectionLabels.push({ det, id, meta, metaLines });
    }

    /*
     * Zone labels come last: detection labels carry live threat information and
     * outrank them. A zone label that cannot find clear space is omitted rather
     * than overlapping anything; the zone stays visible as its coloured outline,
     * and every detection label already names its zone.
     */
    for (const zone of zoneShapes.filter(z => z.labelled)) {
      const { w, h } = size([zone.type], true);
      const x = (zone.minX / 100) * stage.w + 6;
      const top = (zone.minY / 100) * stage.h;
      const bottom = Math.min((zone.maxY / 100) * stage.h, barTop);
      // Preferred: top edge of the zone, then just under the HUD, then any free row down the zone edge.
      const rows = [top + 6, Math.max(top, hudBottom) + 4];
      for (let y = Math.max(top, hudBottom) + h + 8; y < bottom - h - 4; y += h + 4) rows.push(y);
      rows.push(bottom - h - 6);
      const spot = rows
        .map(y => ({ x, y, w, h }))
        .find(c => c.y >= top && c.y + c.h <= bottom && fits(c, stage) && !placed.some(o => overlaps(c, o)));
      if (!spot) continue;
      placed.push(spot);
      zoneLabels.push({ ...spot, zone });
    }
  }

  /* Stroke geometry stays in the 0–100 viewBox; corner ticks are a fixed 10px on screen. */
  const tickX = hasStage ? (10 / stage.w) * 100 : 2;
  const tickY = hasStage ? (10 / stage.h) * 100 : 2;

  const linkBadge =
    feedState === "live" && hasVideoSource
      ? { text: "RECORDED", color: "#aeb9cd", border: "rgba(174,185,205,0.35)" }
      : feedState === "live"
      ? { text: "LIVE", color: "#7cb2ff", border: "rgba(124,178,255,0.45)" }
      : feedState === "simulated"
      ? { text: "RECORDED", color: "#aeb9cd", border: "rgba(174,185,205,0.35)" }
      : feedState === "connecting"
      ? { text: "CONNECTING", color: "#aeb9cd", border: "rgba(174,185,205,0.35)" }
      : feedState === "reconnecting"
      ? { text: "RECONNECTING", color: SYS_FAULT, border: "rgba(192,132,252,0.6)" }
      : feedState === "disconnected"
      ? { text: "NO SIGNAL", color: SYS_FAULT, border: "rgba(192,132,252,0.6)" }
      : { text: "OFFLINE", color: "#8d9ab1", border: "rgba(149,156,171,0.4)" };

  return (
    <div
      className={`theme-dark relative flex flex-col overflow-hidden ${
        isFullscreen
          ? "fixed inset-0 z-50"
          : ""
      }`}
      style={{
        background: "#000",

        ...(isFullscreen
          ? {}
          : {
              aspectRatio: compact
                ? "16/9"
                : "16/9",
            }),
      }}
    >
      <div ref={stageRef} data-overlay="stage" className="relative flex-1 overflow-hidden">
        {feedState === "unavailable" ? (
          <div
            role="status"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 no-signal-bg"
          >
            <VideoOff size={20} strokeWidth={1.75} className="text-sys-fault" aria-hidden />

            <div className="text-ui font-medium text-slate-100">
              Camera offline
            </div>

            <div className="font-mono text-meta text-slate-400">
              {camera.camera_id}
              {camera.last_heartbeat
                ? ` · last heartbeat ${formatDateTime(camera.last_heartbeat, false)}`
                : ""}
            </div>
          </div>
        ) : (
          <>
            {hasVideoSource ? (
              <div
                className="absolute inset-0"
                style={{
                  transform:
                    crop !== 1
                      ? `scale(${crop})`
                      : undefined,
                }}
              >
                <video
                  key={nonce}
                  ref={videoRef}
                  src={videoSrc}
                  autoPlay
                  loop
                  muted
                  playsInline
                  preload="metadata"
                  // Any of these means a frame is decodable. loadeddata alone was missed on first
                  // attempts when several feeds load at once, leaving tiles on "Connecting".
                  onLoadedData={markFrameReady}
                  onCanPlay={markFrameReady}
                  onPlaying={markFrameReady}
                  onError={handleVideoError}
                  className="absolute inset-0 w-full h-full object-cover"
                  style={{
                    filter: filterStyle,
                    visibility: feedState === "live" ? "visible" : "hidden",
                  }}
                />
              </div>
            ) : (
              <div
                className="absolute inset-0"
                style={{
                  background:
                    simulatedBackground,
                }}
              >
                {/* Static simulated scan lines (decorative; no idle motion) */}
                <div aria-hidden className="absolute inset-0 overflow-hidden opacity-20 pointer-events-none">
                  {Array.from({
                    length: 4,
                  }).map((_, index) => (
                    <div
                      key={index}
                      className="absolute w-full h-px"
                      style={{
                        top:
                          `${12 + index * 25}%`,

                        background:
                          isThermal
                            ? "rgba(255,80,0,0.3)"
                            : "rgba(124,178,255,0.2)",
                      }}
                    />
                  ))}
                </div>

                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="text-center space-y-1">
                    <div
                      className="font-mono text-xs"
                      style={{
                        color: "#7cb2ff",
                      }}
                    >
                      {isThermal
                        ? "THERMAL MODE"
                        : isNightVision
                        ? "NIGHT VISION MODE"
                        : "DEMO FEED"}
                    </div>

                    <div className="font-mono text-meta text-slate-400">
                      SIMULATED LIVE FEED
                    </div>
                  </div>
                </div>

                {isThermal && (
                  <div
                    className="absolute pointer-events-none"
                    style={{
                      top: "30%",
                      left: "25%",
                      width: "15%",
                      paddingBottom: "20%",
                    }}
                  >
                    <div className="w-full h-full relative">
                      <div
                        className="absolute inset-0 border-2 border-orange-400"
                      />

                      <div className="absolute -top-5 left-0 font-mono text-meta text-orange-300 whitespace-nowrap">
                        HUMAN HEAT SIG.
                      </div>

                      <div className="absolute -bottom-5 left-0 font-mono text-meta text-orange-300 whitespace-nowrap">
                        T-001 | 96%
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* First connection */}
            {feedState === "connecting" && (
              <div
                role="status"
                className="absolute inset-0 flex items-center justify-center pointer-events-none"
                style={{
                  background:
                    "rgba(6,10,19,0.8)",
                }}
              >
                <div className="flex items-center gap-2 text-ui text-slate-300">
                  <span aria-hidden className="w-3.5 h-3.5 rounded-full border-2 border-slate-600 border-t-slate-200 animate-progress-spin" />
                  Connecting to {camera.camera_id}…
                </div>
              </div>
            )}

            {/* Stream dropped: automatic reconnect in progress */}
            {feedState === "reconnecting" && (
              <div
                role="status"
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 no-signal-bg pointer-events-none"
              >
                <div
                  aria-hidden
                  className="w-5 h-5 rounded-full border-2 animate-progress-spin"
                  style={{ borderColor: "rgba(192,132,252,0.25)", borderTopColor: SYS_FAULT }}
                />
                <div className="text-ui font-medium" style={{ color: SYS_FAULT }}>
                  Signal lost, reconnecting
                </div>
                <div className="text-xs text-slate-400">
                  Attempt {Math.max(1, attempt)} of {MAX_RECONNECT_ATTEMPTS}
                </div>
              </div>
            )}

            {/* Retries exhausted: operator action required */}
            {feedState === "disconnected" && (
              <div
                role="alert"
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 no-signal-bg px-4 text-center"
              >
                <div className="text-sm font-semibold" style={{ color: SYS_FAULT }}>
                  No signal
                </div>
                <div className="text-xs text-slate-300">
                  {camera.camera_id} feed disconnected. {MAX_RECONNECT_ATTEMPTS} reconnect attempts failed.
                </div>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    retryNow();
                  }}
                  className="btn mt-1 hover:bg-white/5"
                  style={{ color: SYS_FAULT, borderColor: "rgba(192,132,252,0.6)" }}
                >
                  Retry connection
                </button>
              </div>
            )}

            {/* Geometry: zones and detection boxes. Text lives in HTML below so it keeps its proportions. */}
            {showsPicture && (
              <svg
                aria-hidden
                className="absolute inset-0 w-full h-full pointer-events-none"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
              >
                {zoneShapes.map(zone => (
                  <polygon
                    key={zone.key}
                    points={zone.points}
                    fill={zone.fill}
                    stroke={zone.stroke}
                    strokeWidth={zone.type === "CRITICAL" ? 2 : 1}
                    strokeDasharray={zone.type === "CRITICAL" || zone.type === "SAFE" ? undefined : "6 4"}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}

                {visibleDetections.map(
                  (det, index) => {
                    const {
                      x,
                      y,
                      width,
                      height,
                    } = det.bounding_box;

                    const color =
                      RISK_COLORS[
                        det.risk_level
                      ] || "#7cb2ff";

                    const right = x + width;
                    const bottom = y + height;

                    return (
                      <g
                        key={
                          det.id ||
                          `${det.tracking_id}-${index}`
                        }
                        stroke={color}
                        vectorEffect="non-scaling-stroke"
                      >
                        <rect
                          x={x}
                          y={y}
                          width={width}
                          height={height}
                          fill="none"
                          strokeWidth="1.25"
                          opacity="0.9"
                          vectorEffect="non-scaling-stroke"
                        />

                        {/* Corner marks */}
                        {[
                          [x, y, x + tickX, y],
                          [x, y, x, y + tickY],
                          [right - tickX, y, right, y],
                          [right, y, right, y + tickY],
                          [x, bottom - tickY, x, bottom],
                          [x, bottom, x + tickX, bottom],
                          [right - tickX, bottom, right, bottom],
                          [right, bottom - tickY, right, bottom],
                        ].map(([x1, y1, x2, y2], i) => (
                          <line
                            key={i}
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            strokeWidth="2.5"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </g>
                    );
                  }
                )}
              </svg>
            )}

            {/* Zone labels */}
            {zoneLabels.map(({ zone, x, y }) => (
              <div
                key={zone.key}
                aria-hidden
                data-overlay="label"
                className="absolute font-mono font-semibold tracking-wider whitespace-nowrap pointer-events-none"
                style={{
                  left: x,
                  top: y,
                  fontSize: fontPx,
                  lineHeight: `${lineH}px`,
                  padding: "3px 6px",
                  color: zone.text,
                  background: "rgba(6,10,19,0.78)",
                  border: `1px dashed ${zone.stroke}`,
                }}
              >
                {zone.type}
              </div>
            ))}

            {/* Detection labels */}
            {detectionLabels.map(({ det, id, meta, metaLines }) => {
              const color = RISK_COLORS[det.risk_level] || "#7cb2ff";
              const text = RISK_TEXT[det.risk_level] || "#bcd6ff";
              return (
                <div
                  key={`${det.tracking_id}-${det.risk_level}`}
                  className="animate-detect-escalate"
                >
                  <div
                    data-overlay="label"
                    className="absolute font-mono font-bold tracking-wider whitespace-nowrap pointer-events-none"
                    style={{
                      left: id.x,
                      top: id.y,
                      fontSize: fontPx,
                      lineHeight: `${lineH}px`,
                      padding: "3px 6px",
                      color: text,
                      background: "rgba(6,10,19,0.9)",
                      border: `1px solid ${color}`,
                    }}
                  >
                    {meta ? (
                      `${det.object_type.toUpperCase()} #${det.tracking_id}`
                    ) : (
                      <>
                        <div>{metaLines[0]}</div>
                        <div className="text-slate-100 font-normal">
                          {metaLines[1]?.endsWith(det.risk_level)
                            ? <>{metaLines[1].slice(0, metaLines[1].lastIndexOf(det.risk_level))}<span className="font-bold" style={{ color: text }}>{det.risk_level}</span></>
                            : metaLines[1]}
                        </div>
                      </>
                    )}
                  </div>
                  {meta && (
                  <div
                    data-overlay="label"
                    className="absolute font-mono whitespace-nowrap pointer-events-none"
                    style={{
                      left: meta.x,
                      top: meta.y,
                      fontSize: fontPx,
                      lineHeight: `${lineH}px`,
                      padding: "3px 6px",
                      color: "#e6ecf6",
                      background: "rgba(6,10,19,0.9)",
                      border: `1px solid ${color}80`,
                    }}
                  >
                    {/* Render exactly the lines that were measured for placement, so the plate never overflows. */}
                    {metaLines.map((line, i) => {
                      const at = line.lastIndexOf(det.risk_level);
                      return (
                        <div key={i}>
                          {at > 0 && line.endsWith(det.risk_level) ? (
                            <>{line.slice(0, at)}<span style={{ color: text, fontWeight: 700 }}>{det.risk_level}</span></>
                          ) : line}
                        </div>
                      );
                    })}
                  </div>
                  )}
                </div>
              );
            })}

            {/* Top-left HUD */}
            <div ref={hudLeftRef} data-overlay="hud" className="absolute top-1.5 left-1.5 flex flex-col items-start gap-0.5 pointer-events-none">
              {/* "REC" only for a real stream: demo footage is already a recording. */}
              {feedState === "live" && !hasVideoSource && (
                <div
                  className="flex items-center gap-1 px-1.5 py-0.5"
                  style={{
                    background:
                      "rgba(0,0,0,0.7)",
                    border:
                      "1px solid rgba(174,185,205,0.35)",
                  }}
                >
                  <div aria-hidden className="w-1.5 h-1.5 bg-slate-200 rounded-full" />

                  <span className="font-mono text-meta text-slate-200">
                    REC
                  </span>
                </div>
              )}

              {showsPicture && !smallStage && (
                <div
                  className="px-1.5 py-0.5 font-mono text-meta"
                  style={{
                    background:
                      "rgba(0,0,0,0.7)",
                    color: "#7cb2ff",
                  }}
                >
                  {camera.fps} FPS |{" "}
                  {camera.resolution}
                </div>
              )}

              {isThermal && showsPicture && (
                <div
                  className="px-1.5 py-0.5 font-mono text-meta text-slate-200"
                  style={{
                    background:
                      "rgba(0,0,0,0.7)",
                  }}
                >
                  THERMAL
                </div>
              )}

              {isNightVision && showsPicture && (
                <div
                  className="px-1.5 py-0.5 font-mono text-meta text-slate-200"
                  style={{
                    background:
                      "rgba(0,0,0,0.7)",
                  }}
                >
                  NIGHT VISION
                </div>
              )}
            </div>

            {/* Top-right HUD */}
            <div ref={hudRightRef} data-overlay="hud" className="absolute top-1.5 right-1.5 flex flex-col items-end gap-0.5 pointer-events-none">
              <div
                className="flex items-center gap-1 px-1.5 py-0.5"
                style={{
                  background:
                    "rgba(0,0,0,0.75)",
                  border:
                    `1px solid ${linkBadge.border}`,
                }}
              >
                <div aria-hidden className="w-1.5 h-1.5 rounded-full" style={{ background: linkBadge.color }} />

                <span className="font-mono text-meta font-semibold tracking-wider" style={{ color: linkBadge.color }}>
                  {linkBadge.text}
                </span>
              </div>

              {showsPicture && !smallStage && (
                <div
                  className="px-1.5 py-0.5 font-mono text-meta text-slate-300"
                  style={{
                    background:
                      "rgba(0,0,0,0.7)",
                  }}
                >
                  {hasVideoSource ? "AI DEMO" : `AI ${camera.ai_status}`}
                </div>
              )}
            </div>
          </>
        )}

        {/* Bottom information bar */}
        <div
          ref={barRef}
          data-overlay="hud"
          className="absolute bottom-0 left-0 right-0 px-2 py-1 flex items-center justify-between gap-2"
          style={{
            background: hideCaption ? "transparent" : "rgba(0,0,0,0.75)",
          }}
        >
          <div className={`pointer-events-none min-w-0 ${hideCaption ? "invisible" : ""}`} aria-hidden={hideCaption || undefined}>
            <div className="font-mono text-meta text-cyan-400 truncate">
              {camera.camera_id} —{" "}
              {camera.name}
            </div>

            <div className="font-mono text-meta text-slate-400 truncate">
              SECTOR {camera.sector} |{" "}
              {camera.type}
              {hasVideoSource ? " | DEMO FOOTAGE" : ""}
            </div>
          </div>

          <div className="flex gap-1.5 shrink-0">

            {onFullscreen && (
              <button
                type="button"
                onClick={(
                  event: MouseEvent<HTMLButtonElement>
                ) => {
                  event.stopPropagation();
                  onFullscreen();
                }}
                aria-label={`Open ${camera.camera_id} full view`}
                title="Full view"
                className="w-8 h-8 flex items-center justify-center rounded-md border border-white/15 text-slate-200 hover:text-white hover:border-white/40 transition-colors"
                style={{ background: "rgba(0,0,0,0.55)" }}
              >
                <Maximize2 size={14} aria-hidden />
              </button>
            )}

            {isFullscreen &&
              onClose && (
                <button
                  type="button"
                  onClick={(
                    event: MouseEvent<HTMLButtonElement>
                  ) => {
                    event.stopPropagation();
                    onClose();
                  }}
                  className="h-8 px-2.5 flex items-center gap-1.5 rounded-md border border-white/15 text-xs font-medium text-slate-200 hover:text-white hover:border-white/40 transition-colors"
                  style={{ background: "rgba(0,0,0,0.55)" }}
                >
                  <X size={14} aria-hidden />Close
                </button>
              )}
          </div>
        </div>
      </div>

      {/* PTZ Controls: one-row strip on small stages so the frame stays readable */}
      {showPTZ &&
        showsPicture &&
        smallStage && (
          <div
            ref={ptzRef}
            data-overlay="hud"
            role="group"
            aria-label="Digital pan and zoom (view only)"
            className="absolute right-1.5 flex items-center gap-0.5 p-1"
            style={{
              bottom: (barRef.current?.offsetHeight ?? 36) + 4,
              background: "rgba(0,0,0,0.8)",
              border: "1px solid rgba(124,178,255,0.25)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="font-mono text-meta text-cyan-500 px-1" title="Digital pan/zoom of this view. Does not move the camera.">D-PTZ</span>
            {([
              [ChevronLeft, "Pan left", () => movePTZ(-10, 0)],
              [ChevronUp, "Tilt up", () => movePTZ(0, -10)],
              [ChevronDown, "Tilt down", () => movePTZ(0, 10)],
              [ChevronRight, "Pan right", () => movePTZ(10, 0)],
              [Crosshair, "Reset PTZ position", resetPTZ],
              [ZoomIn, "Zoom in", () => zoomPTZ(0.2)],
              [ZoomOut, "Zoom out", () => zoomPTZ(-0.2)],
            ] as const).map(([Glyph, label, action]) => (
              <button
                key={label}
                type="button"
                aria-label={label}
                onClick={action}
                className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 hover:text-white hover:bg-white/10 transition-colors"
              >
                <Glyph size={14} aria-hidden />
              </button>
            ))}
          </div>
        )}

      {showPTZ &&
        showsPicture &&
        !smallStage && (
          <div
            ref={ptzRef}
            data-overlay="hud"
            className="absolute bottom-14 right-2 flex flex-col items-end gap-1"
            onClick={(event) =>
              event.stopPropagation()
            }
          >
            <div
              className="px-1.5 py-0.5 text-meta font-mono text-cyan-300 text-right"
              style={{ background: "rgba(0,0,0,0.8)" }}
            >
              DIGITAL PTZ · VIEW ONLY
            </div>

            <div
              className="flex flex-col items-center gap-0.5"
              style={{
                background:
                  "rgba(0,0,0,0.8)",
                border:
                  "1px solid rgba(124,178,255,0.2)",
                padding: "6px",
              }}
            >
              <button
                type="button"
                onClick={() =>
                  movePTZ(0, -10)
                }
                className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 hover:text-white hover:bg-white/10 transition-colors"
              
                aria-label="Tilt up">
                <ChevronUp size={15} aria-hidden />
              </button>

              <div className="flex gap-0.5">
                <button
                  type="button"
                  onClick={() =>
                    movePTZ(-10, 0)
                  }
                  className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 hover:text-white hover:bg-white/10 transition-colors"
                
                  aria-label="Pan left">
                  <ChevronLeft size={15} aria-hidden />
                </button>

                <button
                  type="button"
                  onClick={resetPTZ}
                  className="w-7 h-7 flex items-center justify-center rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                
                  aria-label="Reset PTZ position">
                  <Crosshair size={13} aria-hidden />
                </button>

                <button
                  type="button"
                  onClick={() =>
                    movePTZ(10, 0)
                  }
                  className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 hover:text-white hover:bg-white/10 transition-colors"
                
                  aria-label="Pan right">
                  <ChevronRight size={15} aria-hidden />
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  movePTZ(0, 10)
                }
                className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 hover:text-white hover:bg-white/10 transition-colors"
              
                aria-label="Tilt down">
                <ChevronDown size={15} aria-hidden />
              </button>

              <div className="flex gap-0.5 mt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    zoomPTZ(0.2)
                  }
                  className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 border border-white/15 hover:text-white hover:border-white/40 transition-colors"
                
                  aria-label="Zoom in">
                  <ZoomIn size={14} aria-hidden />
                </button>

                <button
                  type="button"
                  onClick={() =>
                    zoomPTZ(-0.2)
                  }
                  className="w-7 h-7 flex items-center justify-center rounded-md text-slate-200 border border-white/15 hover:text-white hover:border-white/40 transition-colors"
                
                  aria-label="Zoom out">
                  <ZoomOut size={14} aria-hidden />
                </button>
              </div>
            </div>
          </div>
        )}
    </div>
  );
}
