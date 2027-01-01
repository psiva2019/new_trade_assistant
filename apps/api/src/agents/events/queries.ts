import { query } from "../../db/client";

export interface ActiveEventRow {
  id: string;
  userId: string | null;
  title: string;
  category: string;
  impact: string;
  source: string;
  symbols: string[];
  notes: string | null;
  startAt: string;
  preBufferMins: number;
  postWindowMins: number;
  enabled: boolean;
}

function mapEventRow(r: any): ActiveEventRow {
  const symbolsRaw = Array.isArray(r.symbols) ? r.symbols : [];
  return {
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    title: String(r.title),
    category: String(r.category),
    impact: String(r.impact),
    source: String(r.source),
    symbols: symbolsRaw.map((s: any) => String(s).toUpperCase()).filter(Boolean),
    notes: r.notes ? String(r.notes) : null,
    startAt: new Date(r.start_at).toISOString(),
    preBufferMins: Number(r.pre_buffer_mins ?? 15),
    postWindowMins: Number(r.post_window_mins ?? 30),
    enabled: Boolean(r.effective_enabled ?? r.enabled),
  };
}

/** Return all currently active enabled events visible to userId (respecting per-user overrides on global events). */
export async function getActiveEventsForUser(
  userId: string,
  nowMs = Date.now(),
  highImpactOnly = true
): Promise<ActiveEventRow[]> {
  const nowIso = new Date(nowMs).toISOString();
  const rows = (await query(
    `SELECT e.*,
            COALESCE(o.enabled, e.enabled) AS effective_enabled
     FROM market_events e
     LEFT JOIN user_event_overrides o
       ON o.event_id = e.id AND o.user_id = $1
     WHERE (e.user_id IS NULL OR e.user_id = $1)
       AND COALESCE(o.enabled, e.enabled) = true
       ${highImpactOnly ? "AND e.impact = 'HIGH'" : ""}
       AND $2::timestamp >= (e.start_at - (e.pre_buffer_mins || ' minutes')::interval)
       AND $2::timestamp <= (e.start_at + (e.post_window_mins || ' minutes')::interval)
     ORDER BY e.start_at ASC`,
    [userId, nowIso]
  )) as any[];
  return rows.map(mapEventRow);
}

/** Return the first active HIGH-impact event that should pause normal Auto-Pick, if event_guard_enabled is on. */
export async function getActiveGuardEvent(
  userId: string,
  nowMs = Date.now()
): Promise<ActiveEventRow | null> {
  const active = await getActiveEventsForUser(userId, nowMs, true);
  return active[0] ?? null;
}

/** True if this user already executed an event trade during any currently overlapping active event window. */
export async function hasExecutedEventInActiveWindow(
  userId: string,
  nowMs = Date.now()
): Promise<boolean> {
  const nowIso = new Date(nowMs).toISOString();
  const rows = (await query(
    `SELECT 1
     FROM event_monitor_runs r
     JOIN market_events e ON e.id = r.event_id
     WHERE r.user_id = $1
       AND r.trade_executed = true
       AND $2::timestamp >= (e.start_at - (e.pre_buffer_mins || ' minutes')::interval)
       AND $2::timestamp <= (e.start_at + (e.post_window_mins || ' minutes')::interval)
     LIMIT 1`,
    [userId, nowIso]
  )) as any[];
  return rows.length > 0;
}
