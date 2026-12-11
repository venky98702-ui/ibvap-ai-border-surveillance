"""Detector + tracker benchmark (ADR 0006: benchmark on target hardware before procurement).

    python -m ibvap.edge.benchmark --video clip.mp4 --detector yolox --model yolox_s.onnx \
        [--gt annotations.txt] [--frames 600] [--out report.json]

Measures what it can and says plainly what it cannot:
  * throughput (FPS) and per-frame latency p50/p95/p99 (detector, tracker, end-to-end)
  * process CPU % and peak RSS (psutil); GPU utilisation/memory if nvidia-smi exists
  * with ground truth (MOTChallenge format: frame,id,x,y,w,h,...): person precision/recall
    at IoU >= 0.5 and identity switches (tracking stability)
  * without ground truth, accuracy fields are null with "not measured: no labelled ground truth"
Results describe the footage given. Recorded demo footage is not evidence of field accuracy.
"""
from __future__ import annotations

import argparse
import json
import platform
import shutil
import subprocess
import time
from collections import defaultdict
from pathlib import Path

import numpy as np

from ibvap.edge.detector import Detector, make_detector
from ibvap.edge.tracker import ByteTracker, iou_matrix, linear_assignment


def percentiles(xs: list[float]) -> dict:
    if not xs:
        return {"p50": None, "p95": None, "p99": None, "mean": None}
    a = np.array(xs)
    return {"p50": round(float(np.percentile(a, 50)), 2), "p95": round(float(np.percentile(a, 95)), 2),
            "p99": round(float(np.percentile(a, 99)), 2), "mean": round(float(a.mean()), 2)}


def load_mot(path: str | Path) -> dict[int, list[tuple[int, np.ndarray]]]:
    """MOTChallenge gt.txt: frame, id, left, top, width, height, conf/flag, [class, visibility]."""
    gt: dict[int, list[tuple[int, np.ndarray]]] = defaultdict(list)
    for line in Path(path).read_text().splitlines():
        p = [float(x) for x in line.replace(" ", "").split(",") if x != ""]
        if len(p) < 6:
            continue
        if len(p) >= 7 and p[6] == 0:  # ignored region
            continue
        if len(p) >= 8 and int(p[7]) not in (1, -1):  # MOT17/20: class 1 = pedestrian
            continue
        gt[int(p[0])].append((int(p[1]), np.array([p[2], p[3], p[2] + p[4], p[3] + p[5]])))
    return gt


class AccuracyMeter:
    """Detection precision/recall at IoU>=0.5 and ID switches (CLEAR-MOT style)."""

    def __init__(self, iou: float = 0.5):
        self.iou, self.tp, self.fp, self.fn, self.idsw = iou, 0, 0, 0, 0
        self.last_match: dict[int, int] = {}

    def add(self, gt: list[tuple[int, np.ndarray]], preds: list[tuple[int, np.ndarray]]) -> None:
        if not gt and not preds:
            return
        g = np.array([b for _, b in gt]) if gt else np.zeros((0, 4))
        p = np.array([b for _, b in preds]) if preds else np.zeros((0, 4))
        matches, um_g, um_p = linear_assignment(1 - iou_matrix(g, p), 1 - self.iou)
        self.tp += len(matches)
        self.fn += len(um_g)
        self.fp += len(um_p)
        for gi, pi in matches:
            gid, pid = gt[gi][0], preds[pi][0]
            if gid in self.last_match and self.last_match[gid] != pid:
                self.idsw += 1
            self.last_match[gid] = pid

    def result(self) -> dict:
        prec = self.tp / (self.tp + self.fp) if self.tp + self.fp else None
        rec = self.tp / (self.tp + self.fn) if self.tp + self.fn else None
        return {"precision": round(prec, 4) if prec is not None else None, "recall": round(rec, 4) if rec is not None else None,
                "truePositives": self.tp, "falsePositives": self.fp, "falseNegatives": self.fn, "idSwitches": self.idsw}


def gpu_snapshot() -> dict | None:
    smi = shutil.which("nvidia-smi")
    if not smi:
        return None
    try:
        out = subprocess.run([smi, "--query-gpu=name,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5).stdout.strip().splitlines()[0]
        name, util, used, total = [x.strip() for x in out.split(",")]
        return {"name": name, "utilisationPct": float(util), "memoryUsedMiB": float(used), "memoryTotalMiB": float(total)}
    except Exception:  # noqa: BLE001
        return None


def run(video: str, detector: Detector, frames: int = 0, gt_path: str | None = None, warmup: int = 5,
        tracker: ByteTracker | None = None) -> dict:
    import cv2
    import psutil
    proc = psutil.Process()
    proc.cpu_percent(None)
    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        raise RuntimeError(f"cannot open {video}")
    tracker = tracker or ByteTracker()
    gt = load_mot(gt_path) if gt_path else None
    meter = AccuracyMeter() if gt is not None else None
    det_ms, trk_ms, total_ms = [], [], []
    tracks_seen: set[int] = set()
    lifetimes: dict[int, int] = defaultdict(int)
    peak_rss, gpu_samples = 0, []
    n = 0
    t_start = None
    while True:
        ok, frame = cap.read()
        if not ok or (frames and n >= frames + warmup):
            break
        n += 1
        t0 = time.perf_counter()
        dets = [d for d in detector.detect(frame) if d.cls == "person"]
        t1 = time.perf_counter()
        active = tracker.update(dets)
        t2 = time.perf_counter()
        if n <= warmup:
            continue
        if t_start is None:
            t_start = t0
        det_ms.append((t1 - t0) * 1000)
        trk_ms.append((t2 - t1) * 1000)
        total_ms.append((t2 - t0) * 1000)
        for t in active:
            tracks_seen.add(t.track_id)
            lifetimes[t.track_id] += 1
        if meter is not None:
            meter.add(gt.get(n, []), [(t.track_id, t.tlbr) for t in active])
        if n % 30 == 0:
            peak_rss = max(peak_rss, proc.memory_info().rss)
            g = gpu_snapshot()
            if g:
                gpu_samples.append(g)
    elapsed = (time.perf_counter() - t_start) if t_start else 0
    peak_rss = max(peak_rss, proc.memory_info().rss)
    measured = len(total_ms)
    life = list(lifetimes.values())
    return {
        "video": Path(video).name,
        "framesMeasured": measured,
        "resolution": f"{int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))}x{int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))}",
        "model": {"name": detector.name, "version": detector.version,
                  "providers": getattr(detector, "providers", None)},
        "host": {"platform": platform.platform(), "processor": platform.processor() or platform.machine(),
                 "cpuCount": psutil.cpu_count()},
        "throughputFps": round(measured / elapsed, 2) if elapsed else None,
        "latencyMs": {"detector": percentiles(det_ms), "tracker": percentiles(trk_ms), "endToEnd": percentiles(total_ms)},
        "cpuPercent": round(proc.cpu_percent(None), 1),
        "peakRssMiB": round(peak_rss / 2 ** 20, 1),
        "gpu": gpu_samples[-1] if gpu_samples else "not measured: no NVIDIA GPU / nvidia-smi on this host",
        "tracking": {"tracksStarted": len(tracks_seen),
                     "medianTrackLengthFrames": int(np.median(life)) if life else None},
        "accuracy": meter.result() if meter else "not measured: no labelled ground truth supplied (--gt)",
        "note": "Results describe this footage on this host only. Recorded/demo footage is not evidence of field accuracy.",
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--video", required=True)
    ap.add_argument("--detector", default="yolox", choices=["yolox", "rtdetr", "rtmdet", "none"])
    ap.add_argument("--model")
    ap.add_argument("--name", default=None)
    ap.add_argument("--gt")
    ap.add_argument("--frames", type=int, default=0)
    ap.add_argument("--out")
    a = ap.parse_args()
    det = make_detector(a.detector, a.model, a.name or (Path(a.model).stem if a.model else "none"), "benchmark")
    report = run(a.video, det, a.frames, a.gt)
    text = json.dumps(report, indent=2)
    if a.out:
        Path(a.out).write_text(text)
    print(text)


if __name__ == "__main__":
    main()
