/**
 * IBVAP Backend API Client (FastAPI).
 *
 * Implements the OpenAPI contracts documented in contracts/openapi.yaml:
 *  - Keycloak JWT bearer token auth
 *  - Optimistic locking (If-Match / ETag)
 *  - SSE event stream subscription (/v1/events/stream)
 *  - Typed wrappers for all core platform operations
 */

export interface MeResponse {
  user: {
    id: string;
    email: string;
    fullName: string;
    role: "ADMIN" | "COMMANDER" | "OPERATOR" | "ANALYST";
    permissions: string[];
    sites: string[];
  };
}

export interface ApiCamera {
  id: string;
  code: string;
  name: string;
  siteId: string;
  type: string;
  mode: "LIVE" | "DEMO" | "SIMULATED";
  streamKind: "RTSP" | "HTTP" | "WHEP" | "NONE";
  status: "ONLINE" | "OFFLINE" | "DEGRADED";
  nominalFps: number;
  aiEnabled: boolean;
  edgeNodeId?: string;
  webrtcUrl?: string;
  hlsUrl?: string;
}

export interface ApiZone {
  id: string;
  cameraId: string;
  name: string;
  type: "SAFE" | "WARNING" | "RESTRICTED" | "CRITICAL";
  polygon: { x: number; y: number }[];
  riskWeight: number;
  loiterSeconds?: number;
  version: number;
  active: boolean;
}

export interface ApiAlert {
  id: string;
  siteId: string;
  cameraId?: string;
  severity: "INFO" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  title: string;
  description?: string;
  status: "ACTIVE" | "ACKNOWLEDGED" | "INVESTIGATING" | "RESOLVED" | "FALSE_POSITIVE";
  source: "EDGE" | "SYSTEM" | "OPERATOR";
  rule?: string;
  confidence?: number;
  trackEdgeId?: string;
  reasons: string[];
  occurredAt: string;
  createdAt: string;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolution?: string;
  incidentId?: string;
  etag?: string;
}

export interface ApiIncident {
  id: string;
  code: string;
  siteId: string;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  riskScore: number;
  status: "NEW" | "ACKNOWLEDGED" | "INVESTIGATING" | "RESOLVED" | "FALSE_POSITIVE";
  threatType: string;
  summary: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolution?: string;
  assignedTo?: string;
  leadInvestigator?: string;
}

export interface ApiEvidence {
  id: string;
  code: string;
  cameraId: string;
  kind: "SNAPSHOT" | "CLIP" | "EXPORT";
  sha256: string;
  bytes: number;
  mimeType: string;
  verificationStatus: "VERIFIED" | "PENDING" | "MISMATCH";
  source: "EDGE" | "OPERATOR" | "SYSTEM";
  capturedAt: string;
  alertId?: string;
  incidentId?: string;
}

export interface ApiHealth {
  status: "HEALTHY" | "DEGRADED" | "UNHEALTHY";
  components: Record<string, { status: string; detail?: string; latencyMs?: number }>;
  version: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public detail?: any) {
    super(message);
    this.name = "ApiError";
  }
}

class ApiClient {
  private token: string | null = null;
  private baseUrl: string = import.meta.env.VITE_API_BASE_URL || "/v1";

  setToken(token: string | null) {
    this.token = token;
    if (token) {
      localStorage.setItem("ibvap_jwt_token", token);
    } else {
      localStorage.removeItem("ibvap_jwt_token");
    }
  }

  getToken(): string | null {
    if (!this.token) {
      this.token = localStorage.getItem("ibvap_jwt_token");
    }
    return this.token;
  }

  private async request<T>(path: string, options: RequestInit = {}, etagOut?: { etag?: string }): Promise<T> {
    const token = this.getToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const response = await fetch(`${this.baseUrl}${path}`, {
      ...options,
      headers,
    });

    if (etagOut && response.headers.has("etag")) {
      etagOut.etag = response.headers.get("etag") || undefined;
    }

    if (!response.ok) {
      let errDetail: any;
      try {
        errDetail = await response.json();
      } catch {
        errDetail = await response.text();
      }
      throw new ApiError(response.status, errDetail?.title || errDetail?.detail || `HTTP ${response.status}`, errDetail);
    }

    if (response.status === 204) {
      return {} as T;
    }

    return response.json();
  }

  // ---------------- Auth & User
  async getMe(): Promise<MeResponse> {
    return this.request<MeResponse>("/me");
  }

  // ---------------- Cameras & Streams
  async getCameras(siteId?: string): Promise<{ items: ApiCamera[] }> {
    const qs = siteId ? `?siteId=${encodeURIComponent(siteId)}` : "";
    return this.request<{ items: ApiCamera[] }>(`/cameras${qs}`);
  }

  async getCamera(id: string): Promise<ApiCamera> {
    return this.request<ApiCamera>(`/cameras/${id}`);
  }

  async getCameraStreamSession(cameraId: string): Promise<{ webrtcUrl?: string; hlsUrl?: string; expiresAt?: string }> {
    return this.request<{ webrtcUrl?: string; hlsUrl?: string; expiresAt?: string }>(
      `/cameras/${cameraId}/stream-session`,
      { method: "POST" }
    );
  }

  async reconnectCamera(cameraId: string): Promise<{ commandId: string; status: string }> {
    return this.request<{ commandId: string; status: string }>(`/cameras/${cameraId}/reconnect`, {
      method: "POST",
    });
  }

  // ---------------- Zones
  async getZones(cameraId?: string): Promise<{ items: ApiZone[] }> {
    const qs = cameraId ? `?cameraId=${encodeURIComponent(cameraId)}` : "";
    return this.request<{ items: ApiZone[] }>(`/zones${qs}`);
  }

  async updateZone(zoneId: string, body: Partial<ApiZone>, ifMatch?: string): Promise<ApiZone> {
    const headers: Record<string, string> = {};
    if (ifMatch) headers["If-Match"] = ifMatch;
    return this.request<ApiZone>(`/zones/${zoneId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    });
  }

  // ---------------- Alerts
  async getAlerts(params: { cameraId?: string; status?: string; severity?: string; limit?: number } = {}): Promise<{ items: ApiAlert[] }> {
    const search = new URLSearchParams();
    if (params.cameraId) search.set("cameraId", params.cameraId);
    if (params.status) search.set("status", params.status);
    if (params.severity) search.set("severity", params.severity);
    if (params.limit) search.set("limit", String(params.limit));
    const qs = search.toString() ? `?${search.toString()}` : "";
    return this.request<{ items: ApiAlert[] }>(`/alerts${qs}`);
  }

  async getAlert(alertId: string, etagRef?: { etag?: string }): Promise<ApiAlert> {
    return this.request<ApiAlert>(`/alerts/${alertId}`, {}, etagRef);
  }

  async acknowledgeAlert(alertId: string, ifMatch?: string): Promise<ApiAlert> {
    const headers: Record<string, string> = {};
    if (ifMatch) headers["If-Match"] = ifMatch;
    return this.request<ApiAlert>(`/alerts/${alertId}/acknowledge`, {
      method: "POST",
      headers,
    });
  }

  async investigateAlert(alertId: string, ifMatch?: string): Promise<ApiAlert> {
    const headers: Record<string, string> = {};
    if (ifMatch) headers["If-Match"] = ifMatch;
    return this.request<ApiAlert>(`/alerts/${alertId}/investigate`, {
      method: "POST",
      headers,
    });
  }

  async resolveAlert(alertId: string, resolution: string, ifMatch?: string): Promise<ApiAlert> {
    const headers: Record<string, string> = {};
    if (ifMatch) headers["If-Match"] = ifMatch;
    return this.request<ApiAlert>(`/alerts/${alertId}/resolve`, {
      method: "POST",
      headers,
      body: JSON.stringify({ resolution }),
    });
  }

  async broadcastAlert(alertId: string, idempotencyKey: string): Promise<{ deliveryId: string; status: string }> {
    return this.request<{ deliveryId: string; status: string }>(`/alerts/${alertId}/broadcasts`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
    });
  }

  // ---------------- Incidents
  async getIncidents(params: { status?: string; limit?: number } = {}): Promise<{ items: ApiIncident[] }> {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.limit) search.set("limit", String(params.limit));
    const qs = search.toString() ? `?${search.toString()}` : "";
    return this.request<{ items: ApiIncident[] }>(`/incidents${qs}`);
  }

  async getIncident(code: string): Promise<ApiIncident> {
    return this.request<ApiIncident>(`/incidents/${code}`);
  }

  async createIncident(body: { siteId: string; riskLevel: string; riskScore: number; threatType: string; summary: string }): Promise<ApiIncident> {
    return this.request<ApiIncident>("/incidents", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    });
  }

  async transitionIncident(code: string, toStatus: string, resolution?: string): Promise<ApiIncident> {
    return this.request<ApiIncident>(`/incidents/${code}/transition`, {
      method: "POST",
      body: JSON.stringify({ toStatus, resolution }),
    });
  }

  async addIncidentNote(code: string, text: string): Promise<{ id: string; author: string; createdAt: string }> {
    return this.request<{ id: string; author: string; createdAt: string }>(`/incidents/${code}/notes`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  // ---------------- Evidence
  async getEvidence(params: { cameraId?: string; status?: string; limit?: number } = {}): Promise<{ items: ApiEvidence[] }> {
    const search = new URLSearchParams();
    if (params.cameraId) search.set("cameraId", params.cameraId);
    if (params.status) search.set("status", params.status);
    if (params.limit) search.set("limit", String(params.limit));
    const qs = search.toString() ? `?${search.toString()}` : "";
    return this.request<{ items: ApiEvidence[] }>(`/evidence${qs}`);
  }

  async getEvidenceItem(code: string): Promise<ApiEvidence> {
    return this.request<ApiEvidence>(`/evidence/${code}`);
  }

  async getEvidenceDownloadUrl(code: string): Promise<{ url: string; expiresAt: string }> {
    return this.request<{ url: string; expiresAt: string }>(`/evidence/${code}/download-url`, {
      method: "POST",
    });
  }

  async getEvidenceCustody(code: string): Promise<Array<{ action: string; actor: string; timestamp: string; details?: string }>> {
    return this.request<Array<{ action: string; actor: string; timestamp: string; details?: string }>>(`/evidence/${code}/custody`);
  }

  // ---------------- Analytics
  async getAnalyticsSummary(): Promise<any> {
    return this.request<any>("/analytics/summary");
  }

  async getAnalyticsTimeseries(interval: "1h" | "1d" | "7d" = "1d"): Promise<any> {
    return this.request<any>(`/analytics/timeseries?interval=${interval}`);
  }

  async getAnalyticsSectors(): Promise<any> {
    return this.request<any>("/analytics/sectors");
  }

  // ---------------- System Health
  async getSystemHealth(): Promise<ApiHealth> {
    return this.request<ApiHealth>("/system/health");
  }

  // ---------------- Settings
  async getSettings(): Promise<any> {
    return this.request<any>("/me/settings");
  }

  async updateSettings(body: any): Promise<any> {
    return this.request<any>("/me/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  // ---------------- SSE Real-Time Stream
  subscribeToEvents(onEvent: (event: any) => void, onError?: (err: any) => void): () => void {
    const token = this.getToken();
    const url = `${this.baseUrl}/events/stream${token ? `?token=${encodeURIComponent(token)}` : ""}`;
    const es = new EventSource(url);

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        onEvent(data);
      } catch (err) {
        console.warn("Failed to parse SSE event data:", err);
      }
    };

    es.onerror = (err) => {
      if (onError) onError(err);
    };

    return () => {
      es.close();
    };
  }
}

export const api = new ApiClient();
