"""ByteTrack multi-object tracking (Zhang et al., 2022; reference implementation MIT-licensed).

Re-implemented here with NumPy only (no SciPy, no lap):
  * constant-velocity Kalman filter in (cx, cy, aspect, h) space
  * two-stage association: high-score detections first, then low-score detections
    against the remaining tracks (this is what lets ByteTrack keep tracks through occlusion)
  * Hungarian assignment (Kuhn-Munkres with potentials, O(n^3)) on 1 - IoU

Track identity is purely positional (box motion). Nothing here identifies a person.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from ibvap.edge.detector import Detection

INF = 1e9


def linear_assignment(cost: np.ndarray, thresh: float) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Minimum-cost assignment; pairs with cost > thresh are rejected. Returns (matches, unmatched_rows, unmatched_cols)."""
    n_rows, n_cols = cost.shape
    if n_rows == 0 or n_cols == 0:
        return [], list(range(n_rows)), list(range(n_cols))
    transposed = n_rows > n_cols
    c = cost.T if transposed else cost
    n, m = c.shape  # n <= m
    u, v = np.zeros(n + 1), np.zeros(m + 1)
    p, way = np.zeros(m + 1, dtype=int), np.zeros(m + 1, dtype=int)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = np.full(m + 1, INF)
        used = np.zeros(m + 1, dtype=bool)
        while True:
            used[j0] = True
            i0 = p[j0]
            cur = c[i0 - 1] - u[i0] - v[1:]
            free = ~used[1:]
            better = free & (cur < minv[1:])
            minv[1:][better] = cur[better]
            way[1:][better] = j0
            cand = np.where(free, minv[1:], INF)
            j1 = int(np.argmin(cand)) + 1
            delta = cand[j1 - 1]
            u[p[used]] += delta
            v[used] -= delta
            minv[1:][free] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    pairs = [(p[j] - 1, j - 1) for j in range(1, m + 1) if p[j] != 0]
    if transposed:
        pairs = [(b, a) for a, b in pairs]
    matches = [(r, k) for r, k in pairs if cost[r, k] <= thresh]
    mr = {r for r, _ in matches}
    mc = {k for _, k in matches}
    return matches, [r for r in range(n_rows) if r not in mr], [k for k in range(n_cols) if k not in mc]


def iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)))
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    return inter / (area_a[:, None] + area_b[None, :] - inter + 1e-9)


class KalmanFilter:
    """8-state constant velocity model (cx, cy, a, h, vcx, vcy, va, vh), as in SORT/ByteTrack."""
    std_pos, std_vel = 1 / 20, 1 / 160

    def __init__(self):
        self.F = np.eye(8)
        for i in range(4):
            self.F[i, 4 + i] = 1
        self.H = np.eye(4, 8)

    def initiate(self, z: np.ndarray):
        mean = np.r_[z, np.zeros(4)]
        h = z[3]
        std = [2 * self.std_pos * h, 2 * self.std_pos * h, 1e-2, 2 * self.std_pos * h,
               10 * self.std_vel * h, 10 * self.std_vel * h, 1e-5, 10 * self.std_vel * h]
        return mean, np.diag(np.square(std))

    def predict(self, mean, cov):
        h = mean[3]
        q = np.diag(np.square([self.std_pos * h, self.std_pos * h, 1e-2, self.std_pos * h,
                               self.std_vel * h, self.std_vel * h, 1e-5, self.std_vel * h]))
        return self.F @ mean, self.F @ cov @ self.F.T + q

    def update(self, mean, cov, z):
        h = mean[3]
        r = np.diag(np.square([self.std_pos * h, self.std_pos * h, 1e-1, self.std_pos * h]))
        s = self.H @ cov @ self.H.T + r
        k = cov @ self.H.T @ np.linalg.inv(s)
        mean = mean + k @ (z - self.H @ mean)
        cov = (np.eye(8) - k @ self.H) @ cov
        return mean, cov


def tlbr_to_xyah(b: np.ndarray) -> np.ndarray:
    w, h = b[2] - b[0], b[3] - b[1]
    return np.array([b[0] + w / 2, b[1] + h / 2, w / max(h, 1e-6), h])


def xyah_to_tlbr(m: np.ndarray) -> np.ndarray:
    w = m[2] * m[3]
    return np.array([m[0] - w / 2, m[1] - m[3] / 2, m[0] + w / 2, m[1] + m[3] / 2])


@dataclass
class Track:
    track_id: int
    cls: str
    mean: np.ndarray
    cov: np.ndarray
    score: float
    first_frame: int
    last_frame: int
    max_score: float
    hits: int = 1
    state: str = "TENTATIVE"  # TENTATIVE -> ACTIVE -> LOST -> REMOVED
    extra: dict = field(default_factory=dict)

    @property
    def tlbr(self) -> np.ndarray:
        return xyah_to_tlbr(self.mean[:4])


class ByteTracker:
    def __init__(self, high_thresh: float = 0.5, low_thresh: float = 0.1, new_track_thresh: float = 0.6,
                 match_thresh: float = 0.8, track_buffer: int = 30, min_hits: int = 2):
        self.high, self.low, self.new_thresh = high_thresh, low_thresh, new_track_thresh
        self.match_thresh, self.buffer, self.min_hits = match_thresh, track_buffer, min_hits
        self.kf = KalmanFilter()
        self.tracks: list[Track] = []
        self.frame = 0
        self._next_id = 1
        self.removed: list[Track] = []

    def _match(self, tracks: list[Track], dets: list[Detection], thresh: float):
        if not tracks or not dets:
            return [], list(range(len(tracks))), list(range(len(dets)))
        cost = 1 - iou_matrix(np.array([t.tlbr for t in tracks]), np.array([d.tlbr for d in dets]))
        # Never associate across object classes.
        for i, t in enumerate(tracks):
            for j, d in enumerate(dets):
                if t.cls != d.cls:
                    cost[i, j] = 1.0 + 1e-3
        return linear_assignment(cost, thresh)

    def _update(self, t: Track, d: Detection) -> None:
        t.mean, t.cov = self.kf.update(t.mean, t.cov, tlbr_to_xyah(d.tlbr))
        t.score, t.max_score, t.last_frame = d.score, max(t.max_score, d.score), self.frame
        t.hits += 1
        if t.state in ("TENTATIVE", "LOST") and t.hits >= self.min_hits:
            t.state = "ACTIVE"

    def update(self, dets: list[Detection]) -> list[Track]:
        """Advance one frame. Returns tracks that are ACTIVE and were matched this frame."""
        self.frame += 1
        for t in self.tracks:
            t.mean, t.cov = self.kf.predict(t.mean, t.cov)
        high = [d for d in dets if d.score >= self.high]
        low = [d for d in dets if self.low <= d.score < self.high]
        confirmed = [t for t in self.tracks if t.state in ("ACTIVE", "LOST")]
        tentative = [t for t in self.tracks if t.state == "TENTATIVE"]

        # 1st association: confirmed/lost tracks with high-score detections
        m1, u_tracks, u_high = self._match(confirmed, high, self.match_thresh)
        for ti, di in m1:
            self._update(confirmed[ti], high[di])
        remaining = [confirmed[i] for i in u_tracks if confirmed[i].state == "ACTIVE"]
        # 2nd association: remaining active tracks with low-score detections (occlusion recovery)
        m2, u_rem, _ = self._match(remaining, low, 0.5)
        for ti, di in m2:
            self._update(remaining[ti], low[di])
        for i in u_rem:
            remaining[i].state = "LOST"
        for i in u_tracks:
            if confirmed[i].state == "LOST" and self.frame - confirmed[i].last_frame > self.buffer:
                confirmed[i].state = "REMOVED"
        # tentative tracks with leftover high detections
        left = [high[i] for i in u_high]
        m3, u_tent, u_left = self._match(tentative, left, 0.7)
        for ti, di in m3:
            self._update(tentative[ti], left[di])
        for i in u_tent:
            tentative[i].state = "REMOVED"
        for i in u_left:
            d = left[i]
            if d.score >= self.new_thresh:
                mean, cov = self.kf.initiate(tlbr_to_xyah(d.tlbr))
                t = Track(self._next_id, d.cls, mean, cov, d.score, self.frame, self.frame, d.score)
                self._next_id += 1
                if self.min_hits <= 1:
                    t.state = "ACTIVE"
                self.tracks.append(t)
        self.removed.extend(t for t in self.tracks if t.state == "REMOVED")
        self.tracks = [t for t in self.tracks if t.state != "REMOVED"]
        return [t for t in self.tracks if t.state == "ACTIVE" and t.last_frame == self.frame]
