import type { Alert } from "../types";

/**
 * Alert distribution: delivering an alert raised on this console to every other
 * operator console and on-call channel.
 *
 * TWO TRANSPORTS
 *  - "simulated" (default): no backend is configured. Nothing leaves the browser.
 *    The UI labels the outcome "SIMULATED" so no operator believes others were told.
 *  - "live": set VITE_ALERT_API_URL. Calls the HTTP contract documented in
 *    docs/PRODUCTION_READINESS.md ("Alert distribution").
 *
 * DELIVERY RULES (both transports)
 *  - Idempotency: the key is the alert id. Retries reuse it, so the server can
 *    return the existing delivery instead of sending twice.
 *  - In-flight de-duplication: a second request for the same alert while one is
 *    pending joins the pending promise (double-clicks never send twice).
 *  - Retries: up to 3 attempts with backoff (1s, 2s) for retryable failures
 *    (network, timeout, 5xx, 429). 4xx validation/auth errors fail immediately.
 *  - Failure is surfaced on the alert (FAILED + reason + RETRY) and as a header
 *    fault; it is never hidden.
 */

export interface BroadcastRequest {
  alertId: string;
  idempotencyKey: string;
  severity: Alert["severity"];
  title: string;
  description: string;
  cameraId: string;
  sector?: string;
  trackingId?: string;
  occurredAt: string;
}

export interface BroadcastReceipt {
  deliveryId: string;
  acceptedAt: string;
  /** Number of consoles/channels the server fanned out to, if it reports it. */
  recipients?: number;
}

export class BroadcastError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly status?: number) {
    super(message);
    this.name = "BroadcastError";
  }
}

export interface AlertTransport {
  readonly mode: "simulated" | "live";
  publish(request: BroadcastRequest, signal?: AbortSignal): Promise<BroadcastReceipt>;
}

/* ------------------------------------------------------------------ */
/* Simulated transport                                                 */
/* ------------------------------------------------------------------ */

export const simulatedTransport: AlertTransport = {
  mode: "simulated",
  async publish(request) {
    await new Promise(resolve => setTimeout(resolve, 900));
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new BroadcastError("Network unavailable", true);
    }
    return { deliveryId: `sim-${request.idempotencyKey}`, acceptedAt: new Date().toISOString(), recipients: 0 };
  },
};

/* ------------------------------------------------------------------ */
/* HTTP transport                                                      */
/* ------------------------------------------------------------------ */

export function createHttpTransport(baseUrl: string, getToken: () => Promise<string | undefined>): AlertTransport {
  const root = baseUrl.replace(/\/+$/, "");
  return {
    mode: "live",
    async publish(request, signal) {
      const token = await getToken();
      let res: Response;
      try {
        res = await fetch(`${root}/alerts/${encodeURIComponent(request.alertId)}/broadcasts`, {
          method: "POST",
          signal,
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": request.idempotencyKey,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(request),
        });
      } catch {
        throw new BroadcastError("Alert service unreachable", true);
      }
      // 200/201 = delivered now; 409 with a body = already delivered under this key (idempotent replay).
      if (res.ok || res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as Partial<BroadcastReceipt>;
        if (body.deliveryId) return { deliveryId: body.deliveryId, acceptedAt: body.acceptedAt ?? new Date().toISOString(), recipients: body.recipients };
        if (res.ok) throw new BroadcastError("Alert service returned no delivery id", true, res.status);
      }
      const retryable = res.status >= 500 || res.status === 429 || res.status === 408;
      const reason =
        res.status === 401 || res.status === 403 ? "Not authorised to broadcast"
        : res.status === 422 || res.status === 400 ? "Alert rejected by service"
        : `Alert service error ${res.status}`;
      throw new BroadcastError(reason, retryable, res.status);
    },
  };
}

async function supabaseAccessToken() {
  const { supabase, isSupabaseConfigured } = await import("../lib/supabase");
  if (!isSupabaseConfigured) return undefined;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token as string | undefined;
}

const apiUrl = import.meta.env.VITE_ALERT_API_URL as string | undefined;

export const alertTransport: AlertTransport = apiUrl ? createHttpTransport(apiUrl, supabaseAccessToken) : simulatedTransport;

/* ------------------------------------------------------------------ */
/* Delivery with retries + in-flight de-duplication                    */
/* ------------------------------------------------------------------ */

const inFlight = new Map<string, Promise<BroadcastReceipt>>();
const BACKOFF_MS = [1000, 2000];
export const MAX_BROADCAST_ATTEMPTS = BACKOFF_MS.length + 1;

export function toBroadcastRequest(alert: Alert): BroadcastRequest {
  return {
    alertId: alert.id,
    idempotencyKey: alert.id,
    severity: alert.severity,
    title: alert.title,
    description: alert.description,
    cameraId: alert.camera_id,
    sector: alert.sector,
    trackingId: alert.tracking_id,
    occurredAt: alert.timestamp,
  };
}

export function broadcastAlert(
  alert: Alert,
  { onAttempt, transport = alertTransport }: { onAttempt?: (attempt: number) => void; transport?: AlertTransport } = {}
): Promise<BroadcastReceipt> {
  const existing = inFlight.get(alert.id);
  if (existing) return existing;

  const request = toBroadcastRequest(alert);
  const run = (async () => {
    let lastError: BroadcastError | undefined;
    for (let attempt = 1; attempt <= MAX_BROADCAST_ATTEMPTS; attempt++) {
      onAttempt?.(attempt);
      try {
        return await transport.publish(request);
      } catch (err) {
        lastError = err instanceof BroadcastError ? err : new BroadcastError(err instanceof Error ? err.message : "Delivery failed", true);
        if (!lastError.retryable || attempt === MAX_BROADCAST_ATTEMPTS) break;
        await new Promise(resolve => setTimeout(resolve, BACKOFF_MS[attempt - 1]));
      }
    }
    throw lastError ?? new BroadcastError("Delivery failed", false);
  })();

  inFlight.set(alert.id, run);
  run.finally(() => inFlight.delete(alert.id)).catch(() => {});
  return run;
}
