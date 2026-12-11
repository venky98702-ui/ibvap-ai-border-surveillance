"""Shared SELECTs (used by REST handlers and the SSE hub). All run under RLS as the actor."""

CAMERA_SELECT = """
select c.*, s.code as site_code, s.sector
from ibvap.cameras c join ibvap.sites s on s.id = c.site_id"""

ALERT_SELECT = """
select a.*, s.sector, c.code as camera_code, t.edge_track_id, i.code as incident_code
from ibvap.alerts a
join ibvap.sites s on s.id = a.site_id
left join ibvap.cameras c on c.id = a.camera_id
left join ibvap.tracks t on t.id = a.track_id
left join ibvap.incident_alerts ia on ia.alert_id = a.id
left join ibvap.incidents i on i.id = ia.incident_id"""

INCIDENT_SELECT = """
select i.*, s.sector, c.code as camera_code, t.edge_track_id,
       array(select ia.alert_id from ibvap.incident_alerts ia where ia.incident_id = i.id order by ia.linked_at) as alert_ids,
       array(select e.code from ibvap.evidence e where e.incident_id = i.id order by e.code) as evidence_codes,
       exists(select 1 from ibvap.legal_holds h where h.incident_id = i.id and h.released_at is null) as under_hold
from ibvap.incidents i
join ibvap.sites s on s.id = i.site_id
left join ibvap.cameras c on c.id = i.primary_camera_id
left join ibvap.tracks t on t.id = i.primary_track_id"""

TRACK_SELECT = """
select t.*, c.code as camera_code
from ibvap.tracks t join ibvap.cameras c on c.id = t.camera_id"""

EVIDENCE_SELECT = """
select e.*, i.code as incident_code, c.code as camera_code, t.edge_track_id,
       ibvap.is_under_legal_hold(e.id) as under_hold, s.code as site_code
from ibvap.evidence e
join ibvap.sites s on s.id = e.site_id
join ibvap.cameras c on c.id = e.camera_id
left join ibvap.incidents i on i.id = e.incident_id
left join ibvap.tracks t on t.id = e.track_id"""
