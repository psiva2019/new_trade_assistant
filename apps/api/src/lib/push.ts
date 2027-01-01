import { query } from "../db/client";

export type NotificationEventType =
  | "ENTRY"
  | "CLOSE"
  | "MANUAL_CLOSE"
  | "MANUAL_CANCEL"
  | "TP_HIT"
  | "SL_HIT"
  | "SL_TP_FAILED"
  | "DRAWDOWN_KILL"
  | "AUTO_RUN"
  | "EVENT_WINDOW"
  | "EVENT_ENTRY"
  | "EVENT_SKIPPED"
  | "TEST";

export interface PushPayload {
  title: string;
  body: string;
  eventType?: NotificationEventType;
  data?: Record<string, unknown>;
}

export interface SendResult {
  saved: boolean;
  expoSent: boolean;
  ntfySent: boolean;
  ntfyConfigured: boolean;
  ntfyError?: string;
}

/** Parse a bare topic name or full ntfy URL into { baseUrl, topic }. */
function parseNtfyTarget(raw: string): { baseUrl: string; topic: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const u = new URL(trimmed);
      const topic = decodeURIComponent(u.pathname.replace(/^\/+|\/+$/g, ""));
      if (!topic) return null;
      return { baseUrl: u.origin, topic };
    } catch {
      return null;
    }
  }
  return { baseUrl: "https://ntfy.sh", topic: trimmed.replace(/^\/+|\/+$/g, "") };
}

/**
 * Records a notification in Postgres (for iPhone in-app local notifications & history)
 * and delivers via:
 *   1. Expo Push Service (when expo_push_token is registered — requires paid Apple Dev for standalone APNs)
 *   2. ntfy.sh (when ntfy_topic is set — works 24/7 on iPhone lock screen even with a free Personal Team)
 *
 * Never throws so notification errors cannot interrupt trading execution.
 */
export async function sendExpoPush(userId: string, payload: PushPayload): Promise<SendResult> {
  const result: SendResult = { saved: false, expoSent: false, ntfySent: false, ntfyConfigured: false };
  const eventType = payload.eventType ?? "ENTRY";

  try {
    await query(
      `INSERT INTO notifications (user_id, event_type, title, body, data)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, eventType, payload.title, payload.body, JSON.stringify(payload.data ?? {})]
    );
    result.saved = true;
  } catch (err: any) {
    console.warn(`[notify] failed to persist notification: ${err?.message ?? err}`);
  }

  let expoToken = String(process.env.EXPO_PUSH_TOKEN || "").trim();
  let ntfyTopic = String(process.env.NTFY_TOPIC || "").trim();
  let eventNotifyEnabled = true;

  try {
    const rows = (await query(
      "SELECT expo_push_token, ntfy_topic, event_notify_enabled FROM user_settings WHERE user_id = $1",
      [userId]
    )) as any[];
    if (rows[0]?.expo_push_token) expoToken = String(rows[0].expo_push_token).trim();
    if (rows[0]?.ntfy_topic) ntfyTopic = String(rows[0].ntfy_topic).trim();
    if (rows[0]?.event_notify_enabled === false) eventNotifyEnabled = false;
  } catch (err: any) {
    console.warn(`[notify] failed to read push prefs: ${err?.message ?? err}`);
  }

  if (
    !eventNotifyEnabled &&
    (eventType === "EVENT_WINDOW" || eventType === "EVENT_ENTRY" || eventType === "EVENT_SKIPPED")
  ) {
    return result;
  }

  const tasks: Promise<void>[] = [];

  if (expoToken && (expoToken.startsWith("ExponentPushToken[") || expoToken.startsWith("ExpoPushToken["))) {
    tasks.push(
      fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          to: expoToken,
          sound: "default",
          title: payload.title,
          body: payload.body,
          data: { eventType, ...(payload.data ?? {}) },
        }),
        signal: AbortSignal.timeout(8000),
      })
        .then((res) => {
          if (res.ok) result.expoSent = true;
          else console.warn(`[notify] Expo push failed (${res.status})`);
        })
        .catch((err: any) => console.warn(`[notify] Expo push error: ${err?.message ?? err}`))
    );
  }

  const ntfyTarget = ntfyTopic ? parseNtfyTarget(ntfyTopic) : null;
  if (ntfyTarget) {
    result.ntfyConfigured = true;
    const priority =
      eventType === "SL_TP_FAILED"
        ? 5
        : eventType === "SL_HIT" || eventType === "TP_HIT" || eventType === "EVENT_ENTRY"
          ? 4
          : eventType === "EVENT_WINDOW"
            ? 3
            : 3;
    const tags = [
      eventType === "TP_HIT"
        ? "chart_with_upwards_trend"
        : eventType === "SL_HIT" || eventType === "SL_TP_FAILED"
          ? "warning"
          : eventType === "EVENT_WINDOW"
            ? "loudspeaker"
            : eventType === "EVENT_ENTRY"
              ? "zap"
              : "robot",
    ];
    tasks.push(
      fetch(ntfyTarget.baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: ntfyTarget.topic,
          title: payload.title,
          message: payload.body,
          priority,
          tags,
        }),
        signal: AbortSignal.timeout(8000),
      })
        .then(async (res) => {
          if (res.ok) {
            result.ntfySent = true;
          } else {
            const errText = await res.text().catch(() => "");
            result.ntfyError = `ntfy HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`;
            console.warn(`[notify] ntfy failed: ${result.ntfyError}`);
          }
        })
        .catch((err: any) => {
          result.ntfyError = String(err?.message ?? err);
          console.warn(`[notify] ntfy error: ${result.ntfyError}`);
        })
    );
  } else if (ntfyTopic) {
    result.ntfyError = "Invalid ntfy topic or URL format";
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return result;
}
