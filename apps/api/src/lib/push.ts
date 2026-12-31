import { query } from "../db/client";

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

/**
 * Send a push notification to a user's iPhone via the Expo Push Service.
 * Never throws so notification errors cannot interrupt trade execution.
 */
export async function sendExpoPush(userId: string, payload: PushPayload): Promise<boolean> {
  try {
    const rows = (await query(
      "SELECT expo_push_token FROM user_settings WHERE user_id = $1",
      [userId]
    )) as any[];
    const token = String(rows[0]?.expo_push_token || process.env.EXPO_PUSH_TOKEN || "").trim();
    if (!token || (!token.startsWith("ExponentPushToken[") && !token.startsWith("ExpoPushToken["))) {
      return false;
    }

    const res = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        to: token,
        sound: "default",
        title: payload.title,
        body: payload.body,
        data: payload.data ?? {},
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(`[push] Expo push failed (${res.status}): ${text.slice(0, 140)}`);
      return false;
    }
    return true;
  } catch (err: any) {
    console.warn(`[push] error: ${err?.message ?? err}`);
    return false;
  }
}
