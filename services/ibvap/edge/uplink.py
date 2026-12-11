"""Edge -> API uplink over mutual TLS.

In deployment the edge presents its client certificate to the edge gateway, which
terminates mTLS, checks the certificate against the edge CA and forwards the request
with the certificate fingerprint. The edge never holds user tokens or database access.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from pathlib import Path

import httpx

from ibvap.edge.outbox import Outbox

log = logging.getLogger("ibvap.edge.uplink")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Uplink:
    def __init__(self, base_url: str, edge_node_id: str, outbox: Outbox, cert: tuple[str, str] | None = None,
                 ca: str | None = None, extra_headers: dict | None = None, timeout: float = 15.0):
        self.edge_node_id, self.outbox = edge_node_id, outbox
        self.client = httpx.Client(base_url=base_url, cert=cert, verify=ca if ca else True, timeout=timeout,
                                   headers=extra_headers or {})
        self.storage = httpx.Client(timeout=120, verify=ca if ca else True)
        self.config_etag: str | None = None
        self.connected = False
        self.failures = 0

    # ------------------------------------------------------------------ config & heartbeat
    def fetch_config(self) -> dict | None:
        headers = {"if-none-match": self.config_etag} if self.config_etag else {}
        r = self.client.get("/v1/edge/config", headers=headers)
        if r.status_code == 304:
            return None
        r.raise_for_status()
        self.config_etag = r.headers.get("etag")
        return r.json()

    def heartbeat(self, software: str, model: dict | None, acked: list[dict], disk_free: int | None = None) -> None:
        body = {"sentAt": now_iso(), "softwareVersion": software, "outboxDepth": self.outbox.depth()}
        if model:
            body["modelName"], body["modelVersion"] = model["name"][:80], model["version"][:80]
        if acked:
            body["ackedCommands"] = acked[:100]
        if disk_free is not None:
            body["diskFreeBytes"] = disk_free
        self.client.post("/v1/edge/heartbeat", json=body).raise_for_status()

    # ------------------------------------------------------------------ events
    def flush(self, max_batches: int = 20, batch: int = 200) -> dict:
        """Send queued events in order. Stops at the first transport/server failure (retried later)."""
        totals = {"applied": 0, "duplicate": 0, "rejected": 0, "sent_batches": 0}
        for _ in range(max_batches):
            events = self.outbox.batch(batch)
            if not events:
                break
            try:
                r = self.client.post("/v1/edge/events", json={"edgeNodeId": self.edge_node_id, "events": events})
            except httpx.HTTPError as e:
                self._fail(events, f"{type(e).__name__}")
                break
            if r.status_code >= 500 or r.status_code in (401, 403, 429):
                self._fail(events, f"HTTP {r.status_code}")
                break
            if r.status_code >= 400:
                # The whole batch was malformed: dead-letter it so one bad event cannot block the queue.
                results = [{"eventId": e["eventId"], "outcome": "rejected", "detail": f"batch HTTP {r.status_code}: {r.text[:200]}"}
                           for e in events]
            else:
                results = r.json()["results"]
            counts = self.outbox.ack(results, events)
            for k, v in counts.items():
                totals[k] = totals.get(k, 0) + v
            totals["sent_batches"] += 1
            self.connected, self.failures = True, 0
        return totals

    def _fail(self, events: list[dict], why: str) -> None:
        self.connected = False
        self.failures += 1
        delay = min(2 ** self.failures, 60)
        log.warning("uplink unavailable (%s); %d events kept, retry in %ss", why, self.outbox.depth(), delay)
        self.outbox.defer(events, delay)

    # ------------------------------------------------------------------ evidence
    def upload_pending(self) -> int:
        done = 0
        for u in self.outbox.pending_uploads():
            try:
                if u["state"] == "PENDING":
                    r = self.client.post("/v1/edge/evidence", json=u["meta"])
                    if r.status_code == 409 and "already uploaded" in r.text:
                        self.outbox.update_upload(u["eventId"], "DONE")
                        continue
                    r.raise_for_status()
                    info = r.json()
                    data = Path(u["path"]).read_bytes()
                    # Presigned URL on the object store (no edge credentials needed or sent).
                    put = self.storage.put(info["uploadUrl"], content=data, headers={"content-type": u["meta"]["mimeType"]})
                    if put.status_code not in (200, 201, 204, 409):
                        put.raise_for_status()
                    self.outbox.update_upload(u["eventId"], "UPLOADED", evidence_id=info["evidenceId"])
                    u["evidenceId"], u["state"] = info["evidenceId"], "UPLOADED"
                if u["state"] == "UPLOADED":
                    r = self.client.post(f"/v1/edge/evidence/{u['evidenceId']}/finalize")
                    r.raise_for_status()
                    status = r.json()["verificationStatus"]
                    self.outbox.update_upload(u["eventId"], "DONE" if status in ("VERIFIED", "MISMATCH") else "UPLOADED")
                    if status == "MISMATCH":
                        log.error("evidence %s failed server verification (hash mismatch)", u["eventId"])
                    done += 1
            except (httpx.HTTPError, OSError) as e:
                self.outbox.update_upload(u["eventId"], u["state"], error=type(e).__name__, delay=min(2 ** (u["attempts"] + 1), 300))
        return done

    def close(self) -> None:
        self.client.close()
        self.storage.close()
