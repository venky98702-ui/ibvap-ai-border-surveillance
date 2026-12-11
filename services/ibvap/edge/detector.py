"""Interchangeable object detectors (ADR 0006). Person-first; no face detection or recognition.

Backends:
  * yolox   - YOLOX ONNX export (official Megvii export: output [1, N, 5 + 80], grid-relative).
  * rtdetr  - RT-DETR ONNX export with outputs (boxes [1,Q,4] cxcywh normalised, scores [1,Q,C]).
              Adapter written to the documented export format; NOT yet verified against a real model here.
  * rtmdet  - RTMDet via MMDeploy ONNX export (dets [1,N,5] x1y1x2y2score, labels [1,N]).
              Adapter written to the documented export format; NOT yet verified against a real model here.
  * null    - detects nothing (camera health and streaming only).

Every detector reports `name` and `version`, which travel with every track so an analyst
can tell which model produced a detection. Model licences are checked by `licence.py`
before a model is loaded.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Protocol

import numpy as np

# COCO class ids -> IBVAP object classes. Everything else is ignored. There is no face class.
COCO_TO_CLASS = {0: "person", 1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck",
                 14: "animal", 15: "animal", 16: "animal", 17: "animal", 18: "animal", 19: "animal"}


@dataclass(frozen=True)
class Detection:
    x1: float
    y1: float
    x2: float
    y2: float
    score: float
    cls: str

    @property
    def tlbr(self) -> np.ndarray:
        return np.array([self.x1, self.y1, self.x2, self.y2], dtype=np.float32)


class Detector(Protocol):
    name: str
    version: str

    def detect(self, frame: np.ndarray) -> list[Detection]: ...


def nms(boxes: np.ndarray, scores: np.ndarray, iou: float) -> list[int]:
    """Greedy non-maximum suppression. boxes: [N,4] x1y1x2y2."""
    if len(boxes) == 0:
        return []
    x1, y1, x2, y2 = boxes.T
    areas = np.maximum(0, x2 - x1) * np.maximum(0, y2 - y1)
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0, xx2 - xx1) * np.maximum(0, yy2 - yy1)
        ov = inter / (areas[i] + areas[order[1:]] - inter + 1e-9)
        order = order[1:][ov <= iou]
    return keep


def letterbox(frame: np.ndarray, size: tuple[int, int]) -> tuple[np.ndarray, float]:
    """YOLOX preprocessing: resize keeping aspect ratio, pad with 114, BGR, CHW float32 (0-255)."""
    import cv2
    h, w = frame.shape[:2]
    r = min(size[0] / h, size[1] / w)
    resized = cv2.resize(frame, (int(w * r), int(h * r)), interpolation=cv2.INTER_LINEAR)
    out = np.full((size[0], size[1], 3), 114, dtype=np.uint8)
    out[: resized.shape[0], : resized.shape[1]] = resized
    return np.ascontiguousarray(out.transpose(2, 0, 1), dtype=np.float32), r


def yolox_decode(raw: np.ndarray, input_size: tuple[int, int], strides=(8, 16, 32)) -> np.ndarray:
    """Official YOLOX ONNX output is grid-relative: add grids, multiply strides, exp() for w/h."""
    grids, expanded = [], []
    for s in strides:
        hs, ws = input_size[0] // s, input_size[1] // s
        xv, yv = np.meshgrid(np.arange(ws), np.arange(hs))
        grids.append(np.stack((xv, yv), 2).reshape(1, -1, 2))
        expanded.append(np.full((1, hs * ws, 1), s))
    grid = np.concatenate(grids, 1)
    stride = np.concatenate(expanded, 1)
    out = raw.copy()
    out[..., :2] = (out[..., :2] + grid) * stride
    out[..., 2:4] = np.exp(out[..., 2:4]) * stride
    return out


def yolox_postprocess(pred: np.ndarray, ratio: float, score_thr: float, nms_thr: float, frame_shape) -> list[Detection]:
    """pred: [N, 5 + C] decoded (cx, cy, w, h, obj, cls...) in letterboxed pixels."""
    boxes = np.empty((pred.shape[0], 4), dtype=np.float32)
    boxes[:, 0] = pred[:, 0] - pred[:, 2] / 2
    boxes[:, 1] = pred[:, 1] - pred[:, 3] / 2
    boxes[:, 2] = pred[:, 0] + pred[:, 2] / 2
    boxes[:, 3] = pred[:, 1] + pred[:, 3] / 2
    boxes /= ratio
    cls_ids = pred[:, 5:].argmax(1)
    scores = pred[:, 4] * pred[np.arange(len(pred)), 5 + cls_ids]
    wanted = np.array([c in COCO_TO_CLASS for c in cls_ids]) & (scores >= score_thr)
    h, w = frame_shape[:2]
    dets: list[Detection] = []
    for c in np.unique(cls_ids[wanted]):
        idx = np.where(wanted & (cls_ids == c))[0]
        for k in nms(boxes[idx], scores[idx], nms_thr):
            b = boxes[idx[k]]
            x1, y1, x2, y2 = float(max(0, b[0])), float(max(0, b[1])), float(min(w, b[2])), float(min(h, b[3]))
            if x2 > x1 and y2 > y1:
                dets.append(Detection(x1, y1, x2, y2, float(scores[idx[k]]), COCO_TO_CLASS[int(c)]))
    return dets


def _session(path: str):
    import onnxruntime as ort
    providers = [p for p in ("CUDAExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider")
                 if p in ort.get_available_providers()]
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(path, so, providers=providers or ["CPUExecutionProvider"])


class YoloxOnnx:
    def __init__(self, path: str, name: str, version: str, score_thr: float = 0.35, nms_thr: float = 0.45):
        self.session = _session(path)
        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        self.input_size = (int(inp.shape[2]), int(inp.shape[3]))
        self.name, self.version, self.score_thr, self.nms_thr = name, version, score_thr, nms_thr
        self.providers = self.session.get_providers()

    def detect(self, frame: np.ndarray) -> list[Detection]:
        img, r = letterbox(frame, self.input_size)
        raw = self.session.run(None, {self.input_name: img[None]})[0]
        pred = yolox_decode(raw, self.input_size)[0]
        return yolox_postprocess(pred, r, self.score_thr, self.nms_thr, frame.shape)


class RtDetrOnnx:
    """UNVERIFIED adapter: written to the RT-DETR ONNX export format; validate with a real model first."""

    def __init__(self, path: str, name: str, version: str, score_thr: float = 0.45, size: int = 640):
        self.session = _session(path)
        self.name, self.version, self.score_thr, self.size = name, version, score_thr, size

    def detect(self, frame: np.ndarray) -> list[Detection]:
        import cv2
        h, w = frame.shape[:2]
        img = cv2.cvtColor(cv2.resize(frame, (self.size, self.size)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        feeds = {self.session.get_inputs()[0].name: img.transpose(2, 0, 1)[None]}
        boxes, scores = self.session.run(None, feeds)[:2]
        out = []
        for b, s in zip(boxes[0], scores[0]):
            c = int(np.argmax(s))
            if s[c] < self.score_thr or c not in COCO_TO_CLASS:
                continue
            cx, cy, bw, bh = b
            out.append(Detection(max(0, (cx - bw / 2) * w), max(0, (cy - bh / 2) * h), min(w, (cx + bw / 2) * w),
                                 min(h, (cy + bh / 2) * h), float(s[c]), COCO_TO_CLASS[c]))
        return out


class RtmdetOnnx:
    """UNVERIFIED adapter: MMDeploy RTMDet ONNX export (dets, labels); validate with a real model first."""

    def __init__(self, path: str, name: str, version: str, score_thr: float = 0.45, size: int = 640):
        self.session = _session(path)
        self.name, self.version, self.score_thr, self.size = name, version, score_thr, size

    def detect(self, frame: np.ndarray) -> list[Detection]:
        import cv2
        h, w = frame.shape[:2]
        img = cv2.resize(frame, (self.size, self.size)).astype(np.float32)
        img = (img - np.array([103.53, 116.28, 123.675])) / np.array([57.375, 57.12, 58.395])
        dets, labels = self.session.run(None, {self.session.get_inputs()[0].name: img.transpose(2, 0, 1)[None].astype(np.float32)})[:2]
        sx, sy = w / self.size, h / self.size
        return [Detection(float(d[0] * sx), float(d[1] * sy), float(d[2] * sx), float(d[3] * sy), float(d[4]), COCO_TO_CLASS[int(l)])
                for d, l in zip(dets[0], labels[0]) if d[4] >= self.score_thr and int(l) in COCO_TO_CLASS]


class NullDetector:
    name, version = "none", "0"

    def detect(self, frame: np.ndarray) -> list[Detection]:
        return []


class ScriptedDetector:
    """Test double: returns pre-defined detections per call. Never used for live operation;
    events from it carry model name 'scripted-test'."""
    name, version = "scripted-test", "0"

    def __init__(self, frames: list[list[Detection]]):
        self.frames, self.i = frames, 0

    def detect(self, frame: np.ndarray) -> list[Detection]:
        d = self.frames[self.i] if self.i < len(self.frames) else []
        self.i += 1
        return d


BACKENDS = {"yolox": YoloxOnnx, "rtdetr": RtDetrOnnx, "rtmdet": RtmdetOnnx}


def make_detector(backend: str, path: str | None, name: str, version: str, **kw) -> Detector:
    if backend in ("none", "null", ""):
        return NullDetector()
    if backend not in BACKENDS:
        raise ValueError(f"unknown detector backend '{backend}' (choose: {', '.join(BACKENDS)}, none)")
    if not path:
        raise ValueError(f"detector '{backend}' needs a model path")
    return BACKENDS[backend](path, name, version, **kw)


def timed(det: Detector, frame: np.ndarray) -> tuple[list[Detection], float]:
    t = time.perf_counter()
    out = det.detect(frame)
    return out, (time.perf_counter() - t) * 1000
