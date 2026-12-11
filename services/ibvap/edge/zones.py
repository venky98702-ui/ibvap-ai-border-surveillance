"""Zone engine and alert rules.

Membership uses the track's foot point (bottom-centre of the box), normalised 0..1, so a
person standing outside a fence line is not "inside" just because their head overlaps it.
Enter/exit use hysteresis (N consecutive frames) so jitter at a boundary does not flap.

Events produced per track and zone:
  ENTER, EXIT, LOITER (dwell >= zone.loiterSeconds, once per visit),
  RESTRICTED_VIOLATION (on entering a RESTRICTED zone).
Rules turn these into alert.raise events with a per (track, rule, zone) cooldown.
"""
from __future__ import annotations

from dataclasses import dataclass, field


def point_in_polygon(x: float, y: float, poly: list[dict]) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi, xj, yj = poly[i]["x"], poly[i]["y"], poly[j]["x"], poly[j]["y"]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


@dataclass
class Zone:
    zone_id: str
    version: int
    type: str  # RESTRICTED | WARNING | MONITORING | SAFE
    polygon: list[dict]
    loiter_seconds: int | None = None


@dataclass
class Membership:
    inside: bool = False
    streak: int = 0
    entered_at: float | None = None
    loiter_reported: bool = False


@dataclass
class ZoneEvent:
    track_id: int
    zone: Zone
    kind: str  # ENTER | EXIT | LOITER | RESTRICTED_VIOLATION
    at: float
    dwell_seconds: int | None = None


class ZoneEngine:
    def __init__(self, zones: list[Zone], hysteresis: int = 3):
        self.zones = zones
        self.hysteresis = hysteresis
        self.state: dict[tuple[int, str], Membership] = {}

    def set_zones(self, zones: list[Zone]) -> None:
        keep = {z.zone_id for z in zones}
        self.zones = zones
        self.state = {k: v for k, v in self.state.items() if k[1] in keep}

    def current_zone(self, track_id: int) -> Zone | None:
        """Highest-risk zone the track is inside (RESTRICTED > WARNING > MONITORING > SAFE)."""
        order = {"RESTRICTED": 0, "WARNING": 1, "MONITORING": 2, "SAFE": 3}
        inside = [z for z in self.zones if self.state.get((track_id, z.zone_id), Membership()).inside]
        return min(inside, key=lambda z: order.get(z.type, 9)) if inside else None

    def update(self, track_id: int, foot: tuple[float, float], now: float) -> list[ZoneEvent]:
        events: list[ZoneEvent] = []
        for z in self.zones:
            m = self.state.setdefault((track_id, z.zone_id), Membership())
            hit = point_in_polygon(foot[0], foot[1], z.polygon)
            if hit != m.inside:
                m.streak += 1
                if m.streak >= self.hysteresis:
                    m.inside, m.streak = hit, 0
                    if hit:
                        m.entered_at, m.loiter_reported = now, False
                        events.append(ZoneEvent(track_id, z, "ENTER", now))
                        if z.type == "RESTRICTED":
                            events.append(ZoneEvent(track_id, z, "RESTRICTED_VIOLATION", now))
                    else:
                        dwell = int(now - (m.entered_at or now))
                        events.append(ZoneEvent(track_id, z, "EXIT", now, dwell))
                        m.entered_at = None
            else:
                m.streak = 0
            if m.inside and z.loiter_seconds and not m.loiter_reported and m.entered_at is not None:
                dwell = now - m.entered_at
                if dwell >= z.loiter_seconds:
                    m.loiter_reported = True
                    events.append(ZoneEvent(track_id, z, "LOITER", now, int(dwell)))
        return events

    def forget(self, track_id: int, now: float) -> list[ZoneEvent]:
        """Track ended: close any open memberships with EXIT."""
        out = []
        for z in self.zones:
            m = self.state.pop((track_id, z.zone_id), None)
            if m and m.inside:
                out.append(ZoneEvent(track_id, z, "EXIT", now, int(now - (m.entered_at or now))))
        return out


@dataclass
class AlertDecision:
    rule: str
    severity: str
    title: str
    reasons: list[str]


RULE_FOR = {
    ("RESTRICTED_VIOLATION", "RESTRICTED"): ("RESTRICTED_ZONE", "CRITICAL", "RESTRICTED ZONE INTRUSION"),
    ("ENTER", "WARNING"): ("ZONE_ENTRY", "HIGH", "WARNING ZONE ENTRY"),
    ("LOITER", "RESTRICTED"): ("LOITERING", "CRITICAL", "LOITERING IN RESTRICTED ZONE"),
    ("LOITER", "WARNING"): ("LOITERING", "HIGH", "LOITERING IN WARNING ZONE"),
    ("LOITER", "MONITORING"): ("LOITERING", "MEDIUM", "LOITERING IN MONITORED ZONE"),
}


@dataclass
class RuleEngine:
    cooldown_seconds: int = 60
    min_confidence: float = 0.45
    last: dict = field(default_factory=dict)

    def evaluate(self, ev: ZoneEvent, cls: str, confidence: float) -> AlertDecision | None:
        spec = RULE_FOR.get((ev.kind, ev.zone.type))
        if spec is None or confidence < self.min_confidence:
            return None
        rule, severity, title = spec
        key = (ev.track_id, rule, ev.zone.zone_id)
        if ev.at - self.last.get(key, -1e12) < self.cooldown_seconds:
            return None
        self.last[key] = ev.at
        reasons = [f"{cls} detected (confidence {confidence:.2f})", f"{ev.zone.type.lower()} zone {ev.kind.replace('_', ' ').lower()}"]
        if ev.dwell_seconds is not None and ev.kind == "LOITER":
            reasons.append(f"dwell {ev.dwell_seconds}s >= {ev.zone.loiter_seconds}s threshold")
        return AlertDecision(rule, severity, title, reasons)
