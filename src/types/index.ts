export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type CameraStatus = "ONLINE" | "OFFLINE" | "DEGRADED";
export type IncidentStatus = "NEW" | "ACKNOWLEDGED" | "INVESTIGATING" | "RESOLVED" | "FALSE_POSITIVE";
export type AlertSeverity = "INFO" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type ZoneType = "SAFE" | "WARNING" | "RESTRICTED" | "CRITICAL";
export type ObjectType = "person" | "car" | "motorcycle" | "bus" | "truck" | "unknown";
export type UserRole = "ADMIN" | "COMMANDER" | "OPERATOR" | "ANALYST";

export interface Camera {
  id: string;
  camera_id: string;
  code?: string;
  name: string;
  sector: string;
  type: string;
  location: string;
  rtsp_url?: string;
  video_source?: string;
  status: CameraStatus;
  fps?: number;
  resolution?: string;
  ai_status?: "ACTIVE" | "INACTIVE";
  reliability_score?: number;
  alerts_today?: number;
  last_heartbeat?: string;
  lat?: number;
  lng?: number;
}

export interface Detection {
  id: string;
  camera_id: string;
  object_type: ObjectType;
  confidence: number;
  tracking_id: string;
  bounding_box: { x: number; y: number; width: number; height: number };
  zone: string;
  risk_level: RiskLevel;
  timestamp: string;
}

export interface TrackedObject {
  tracking_id: string;
  object_type: ObjectType;
  camera_id: string;
  zone: string;
  confidence: number;
  risk_level: RiskLevel;
  status: "ACTIVE" | "LOST";
  first_seen: string;
  last_seen: string;
  duration_seconds?: number;
  threat_score?: number;
}

export interface Zone {
  id: string;
  name: string;
  type: ZoneType;
  camera_id: string;
  sector: string;
  risk_weight: number;
  active: boolean;
  points: { x: number; y: number }[];
  version?: number;
  loiter_seconds?: number;
}

export interface Alert {
  id: string;
  incident_id?: string;
  camera_id: string;
  severity: AlertSeverity;
  title: string;
  description: string;
  status: AlertStatus;
  acknowledged: boolean;
  tracking_id?: string;
  risk_level?: RiskLevel;
  sector?: string;
  confidence?: number;
  timestamp: string;
  /** Delivery of this alert to other operators. Undefined for alerts that were never broadcast from this console. */
  broadcast_status?: BroadcastStatus;
  broadcast_error?: string;
  /** "simulated" when no distribution backend is configured: nothing actually left this browser. */
  broadcast_mode?: "simulated" | "live";
  broadcast_attempt?: number;
  /** Server-issued delivery id (live transport only). */
  broadcast_receipt?: string;
  /** Operator's resolution note (mirrors ApiAlert.resolution; required for HIGH and CRITICAL). */
  resolution?: string;
  etag?: string;
}

/** ACKNOWLEDGED = an operator has seen it; INVESTIGATING = someone owns the follow-up. */
export type AlertStatus = "ACTIVE" | "ACKNOWLEDGED" | "INVESTIGATING" | "RESOLVED";

export type BroadcastStatus = "PENDING" | "SENT" | "FAILED";

/**
 * Connection state of a camera feed as the console sees it.
 * - connecting: first load in progress
 * - live: frames are arriving
 * - reconnecting: the stream dropped and automatic retries are running
 * - disconnected: retries are exhausted; an operator must retry
 * - unavailable: the camera itself is offline
 * - simulated: no stream is configured; a demo background is shown
 */
export type FeedState = "connecting" | "live" | "reconnecting" | "disconnected" | "unavailable" | "simulated";

export interface Incident {
  id: string;
  incident_code: string;
  camera_id: string;
  camera_name?: string;
  sector?: string;
  timestamp: string;
  object_type: ObjectType;
  tracking_id: string;
  confidence: number;
  threat_type: string;
  risk_score: number;
  risk_level: RiskLevel;
  status: IncidentStatus;
  operator?: string;
  notes?: string;
  evidence_url?: string;
  ai_reasons?: string[];
  timeline?: IncidentTimelineEvent[];
  created_at: string;
  resolved_at?: string;
}

export interface IncidentTimelineEvent {
  time: string;
  event: string;
  status: "done" | "active" | "pending";
}

export interface Evidence {
  id: string;
  evidence_id: string;
  incident_id: string;
  camera_id: string;
  timestamp: string;
  object_class: ObjectType;
  tracking_id: string;
  confidence: number;
  threat_score: number;
  hash: string;
  operator_status: "VERIFIED" | "PENDING" | "FLAGGED";
  image_url?: string;
  video_url?: string;
  sector?: string;
  risk_level?: RiskLevel;
}

export interface SystemHealth {
  ai_engine: "ONLINE" | "OFFLINE" | "DEGRADED";
  api_server: "ONLINE" | "OFFLINE" | "DEGRADED";
  database: "ONLINE" | "OFFLINE" | "DEGRADED";
  websocket: "CONNECTED" | "DISCONNECTED";
  cameras_online: number;
  cameras_total: number;
  ai_fps: number;
  avg_latency_ms: number;
  memory_usage: number;
  cpu_usage: number;
  gpu_usage?: number;
}


export interface PTZState {
  panX: number;
  panY: number;
  zoom: number;
}

export interface KPIData {
  live_cameras: number;
  active_tracks: number;
  alerts_today: number;
  critical_threats: number;
  uptime_pct: number;
  avg_confidence: number;
}

export interface User {
  id: string;
  email: string;
  full_name?: string;
  role: UserRole;
  permissions?: string[];
  sites?: string[];
}
