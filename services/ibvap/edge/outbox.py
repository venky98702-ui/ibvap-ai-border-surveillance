"""Durable edge outbox (SQLite, WAL).

Events are written here *before* any network I/O, with the timestamp at which they
happened (occurredAt). The uplink sends them in order, in batches; the server dedupes on
eventId (ibvap.edge_event_receipts), so a batch interrupted mid-flight is simply resent.

  applied / duplicate -> removed from the outbox
  rejected            -> moved to dead_letter with the server's reason (never retried)
  network/5xx error   -> stays, retried with backoff; nothing is lost while offline
Evidence uploads have their own table: they are retried until finalised.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path


class Outbox:
    def __init__(self, path: str | Path, max_events: int = 2_000_000):
        self.path = str(path)
        self.max_events = max_events
        self.lock = threading.Lock()
        self.db = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        self.db.execute("pragma journal_mode=wal")
        self.db.execute("pragma synchronous=full")
        self.db.executescript("""
          create table if not exists events (
            seq integer primary key autoincrement, event_id text unique not null, payload text not null,
            created_at real not null, attempts integer not null default 0, next_attempt real not null default 0);
          create table if not exists dead_letter (
            event_id text primary key, payload text not null, reason text, failed_at real not null);
          create table if not exists uploads (
            event_id text primary key, path text not null, meta text not null, evidence_id text, state text not null,
            attempts integer not null default 0, next_attempt real not null default 0, last_error text);
        """)

    # ------------------------------------------------------------------ events
    def put(self, event: dict) -> str:
        event = dict(event)
        event.setdefault("eventId", str(uuid.uuid4()))
        with self.lock:
            n = self.db.execute("select count(*) from events").fetchone()[0]
            if n >= self.max_events:
                # Bounded: drop the oldest sampled observations first, never alerts or health.
                self.db.execute("delete from events where seq in (select seq from events where payload like '%\"kind\": \"track.upsert\"%' "
                                "order by seq limit 1000)")
            self.db.execute("insert or ignore into events (event_id, payload, created_at) values (?, ?, ?)",
                            (event["eventId"], json.dumps(event), time.time()))
        return event["eventId"]

    def batch(self, limit: int = 200) -> list[dict]:
        with self.lock:
            rows = self.db.execute("select payload from events where next_attempt <= ? order by seq limit ?",
                                   (time.time(), limit)).fetchall()
        return [json.loads(r[0]) for r in rows]

    def ack(self, results: list[dict], sent: list[dict]) -> dict:
        by_id = {e["eventId"]: e for e in sent}
        counts = {"applied": 0, "duplicate": 0, "rejected": 0}
        with self.lock:
            self.db.execute("begin")
            for r in results:
                eid, outcome = r["eventId"], r["outcome"]
                counts[outcome] = counts.get(outcome, 0) + 1
                if outcome == "rejected":
                    self.db.execute("insert or replace into dead_letter values (?, ?, ?, ?)",
                                    (eid, json.dumps(by_id.get(eid, {})), r.get("detail"), time.time()))
                self.db.execute("delete from events where event_id = ?", (eid,))
            self.db.execute("commit")
        return counts

    def defer(self, sent: list[dict], delay: float) -> None:
        with self.lock:
            self.db.executemany("update events set attempts = attempts + 1, next_attempt = ? where event_id = ?",
                                [(time.time() + delay, e["eventId"]) for e in sent])

    def depth(self) -> int:
        with self.lock:
            return self.db.execute("select count(*) from events").fetchone()[0]

    def dead_letters(self) -> list[dict]:
        with self.lock:
            return [{"eventId": r[0], "reason": r[1]} for r in self.db.execute("select event_id, reason from dead_letter")]

    # ------------------------------------------------------------------ uploads
    def put_upload(self, event_id: str, path: str, meta: dict) -> None:
        with self.lock:
            self.db.execute("insert or ignore into uploads (event_id, path, meta, state) values (?, ?, ?, 'PENDING')",
                            (event_id, path, json.dumps(meta)))

    def pending_uploads(self) -> list[dict]:
        with self.lock:
            rows = self.db.execute("select event_id, path, meta, evidence_id, state, attempts from uploads "
                                   "where state <> 'DONE' and next_attempt <= ?", (time.time(),)).fetchall()
        return [{"eventId": r[0], "path": r[1], "meta": json.loads(r[2]), "evidenceId": r[3], "state": r[4], "attempts": r[5]}
                for r in rows]

    def update_upload(self, event_id: str, state: str, evidence_id: str | None = None, error: str | None = None,
                      delay: float = 0) -> None:
        with self.lock:
            self.db.execute("update uploads set state = ?, evidence_id = coalesce(?, evidence_id), last_error = ?, "
                            "attempts = attempts + (case when ? is null then 0 else 1 end), next_attempt = ? where event_id = ?",
                            (state, evidence_id, error, error, time.time() + delay, event_id))

    def close(self) -> None:
        self.db.close()
