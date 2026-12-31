import { query } from "../db/client";

export type NotificationEventType =
  | "ENTRY"
  | "CLOSE"
  | "TP_HIT"
  | "SL_HIT"
  | "AUTO_RUN"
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
  const result: SendResult = { saved: false, expoSent: false, ntfySent: false };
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

  try {
    const rows = (await query(
      "SELECT expo_push_token, ntfy_topic FROM user_settings WHERE user_id = $1",
      [userId]
    )) as any[];
    if (rows[0]?.expo_push_token) expoToken = String(rows[0].expo_push_token).trim();
    if (rows[0]?.ntfy_topic) ntfyTopic = String(rows[0].ntfy_topic).trim();
  } catch (err: any) {
    console.warn(`[notify] failed to read push prefs: ${err?.message ?? err}`);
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

  if (ntfyTopic) {
    const targetUrl = ntfyTopic.startsWith("http://") || ntfyTopic.startsWith("https://")
      ? ntfyTopic
      : `https://ntfy.sh/${encodeURIComponent(ntfyTopic)}`;
    const priority = eventType === "SL_HIT" || eventType === "TP_HIT" ? "4" : "3";
    tasks.push(
      fetch(targetUrl, {
        method: "POST",
        headers: {
          Title: payload.title,
          Priority: priority,
          Tags: eventType === "TP_HIT" ? "chart_with_upwards_trend" : eventType === "SL_HIT" ? "warning" : "robot",
        },
        body: payload.body,
        signal: AbortSignal.timeout(8000),
      })
        .then((res) => {
          if (res.ok) result.ntfySent = true;
          else console.warn(`[notify] ntfy failed (${res.status})`);
        })
        .catch((err: any) => console.warn(`[notify] ntfy error: ${err?.message ?? err}`))
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return result;
}
