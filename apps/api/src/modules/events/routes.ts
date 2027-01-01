import { FastifyInstance } from "fastify";
import { z } from "zod";
import { query } from "../../db/client";
import { authenticate } from "../../middleware/auth";
import { seedPresetEvents } from "../../agents/events/presets";
import { pollEventFeeds } from "../../agents/events/feeds";
import { clampEventAllocationPct } from "../../agents/events/logic";

const CreateEventSchema = z.object({
  title: z.string().trim().min(3).max(140),
  category: z.enum(["MACRO", "OPTIONS_EXPIRY", "LISTING", "DELISTING", "UPGRADE", "REGULATORY", "HACK", "CUSTOM"]).default("CUSTOM"),
  impact: z.enum(["HIGH", "MEDIUM"]).default("HIGH"),
  symbols: z.array(z.string().trim().min(2).max(20)).max(12).optional(),
  notes: z.string().trim().max(500).optional(),
  startAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Invalid startAt date"),
  preBufferMins: z.number().int().min(0).max(120).optional(),
  postWindowMins: z.number().int().min(5).max(180).optional(),
});

const PatchEventSchema = z.object({
  enabled: z.boolean().optional(),
  title: z.string().trim().min(3).max(140).optional(),
  impact: z.enum(["HIGH", "MEDIUM"]).optional(),
  symbols: z.array(z.string().trim().min(2).max(20)).max(12).optional(),
  startAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Invalid startAt date").optional(),
  preBufferMins: z.number().int().min(0).max(120).optional(),
  postWindowMins: z.number().int().min(5).max(180).optional(),
  notes: z.string().trim().max(500).optional(),
});

const EventSettingsSchema = z.object({
  eventGuardEnabled: z.boolean().optional(),
  eventMonitorEnabled: z.boolean().optional(),
  eventNotifyEnabled: z.boolean().optional(),
  eventAllocationPct: z.number().min(1).max(5).optional(),
  eventPreBufferMins: z.number().int().min(0).max(120).optional(),
  eventPostWindowMins: z.number().int().min(5).max(180).optional(),
});

function normalizeSymbols(raw?: string[]): string[] {
  if (!raw || raw.length === 0) return [];
  return Array.from(
    new Set(
      raw
        .map((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, ""))
        .filter(Boolean)
        .map((s) => (s.endsWith("USDT") ? s : `${s}USDT`))
    )
  ).slice(0, 10);
}

function mapEvent(r: any) {
  return {
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    isGlobal: !r.user_id,
    title: String(r.title),
    category: String(r.category),
    impact: String(r.impact),
    source: String(r.source),
    symbols: Array.isArray(r.symbols) ? r.symbols : [],
    notes: r.notes ? String(r.notes) : null,
    startAt: new Date(r.start_at).toISOString(),
    preBufferMins: Number(r.pre_buffer_mins ?? 15),
    postWindowMins: Number(r.post_window_mins ?? 30),
    enabled: Boolean(r.effective_enabled ?? r.enabled),
    run: r.run_status
      ? {
          status: String(r.run_status),
          checksCount: Number(r.run_checks_count ?? 0),
          lastCheckAt: r.run_last_check_at ? new Date(r.run_last_check_at).toISOString() : null,
          lastNote: r.run_last_note ? String(r.run_last_note) : null,
          selectedSymbol: r.run_selected_symbol ? String(r.run_selected_symbol) : null,
          selectedMarket: r.run_selected_market ? String(r.run_selected_market) : null,
          selectedSide: r.run_selected_side ? String(r.run_selected_side) : null,
          tradeExecuted: Boolean(r.run_trade_executed),
        }
      : null,
  };
}

export function eventsRoutes(app: FastifyInstance, prefix = "") {
  app.get(`${prefix}/events`, { preHandler: [authenticate] }, async (request) => {
    const userId = (request.user as { sub: string }).sub;

    // Seed verified 2027 presets automatically on first visit if empty
    const countRows = (await query(
      "SELECT COUNT(*)::int AS cnt FROM market_events WHERE source = 'preset'"
    )) as any[];
    if (Number(countRows[0]?.cnt ?? 0) === 0) {
      await seedPresetEvents().catch(() => {});
    }

    const sRows = (await query(
      `SELECT event_guard_enabled, event_monitor_enabled, event_notify_enabled,
              event_allocation_pct, event_pre_buffer_mins, event_post_window_mins,
              binance_mode, paused
       FROM user_settings WHERE user_id = $1`,
      [userId]
    )) as any[];
    const s = sRows[0] ?? {};

    const nowMs = Date.now();
    const rows = (await query(
      `SELECT e.*,
              COALESCE(o.enabled, e.enabled) AS effective_enabled,
              r.status AS run_status,
              r.checks_count AS run_checks_count,
              r.last_check_at AS run_last_check_at,
              r.last_note AS run_last_note,
              r.selected_symbol AS run_selected_symbol,
              r.selected_market AS run_selected_market,
              r.selected_side AS run_selected_side,
              r.trade_executed AS run_trade_executed
       FROM market_events e
       LEFT JOIN user_event_overrides o
         ON o.event_id = e.id AND o.user_id = $1
       LEFT JOIN event_monitor_runs r
         ON r.event_id = e.id AND r.user_id = $1
       WHERE (e.user_id IS NULL OR e.user_id = $1)
         AND e.start_at >= NOW() - INTERVAL '14 days'
       ORDER BY e.start_at ASC
       LIMIT 100`,
      [userId]
    )) as any[];

    const mapped = rows.map(mapEvent);
    const activeEvents: any[] = [];
    const upcomingEvents: any[] = [];
    const recentEvents: any[] = [];

    for (const ev of mapped) {
      const releaseMs = new Date(ev.startAt).getTime();
      const winStart = releaseMs - ev.preBufferMins * 60_000;
      const winEnd = releaseMs + ev.postWindowMins * 60_000;
      if (ev.enabled && nowMs >= winStart && nowMs <= winEnd) {
        activeEvents.push(ev);
      } else if (winEnd >= nowMs) {
        upcomingEvents.push(ev);
      } else {
        recentEvents.push(ev);
      }
    }

    return {
      ok: true,
      settings: {
        eventGuardEnabled: s.event_guard_enabled !== false,
        eventMonitorEnabled: Boolean(s.event_monitor_enabled),
        eventNotifyEnabled: s.event_notify_enabled !== false,
        eventAllocationPct: clampEventAllocationPct(s.event_allocation_pct, 5),
        eventPreBufferMins: Number(s.event_pre_buffer_mins ?? 15),
        eventPostWindowMins: Number(s.event_post_window_mins ?? 30),
        binanceMode: s.binance_mode || "SPOT",
        paused: Boolean(s.paused),
      },
      activeEvents,
      upcomingEvents: upcomingEvents.slice(0, 30),
      recentEvents: recentEvents.reverse().slice(0, 15),
    };
  });

  app.post(`${prefix}/events`, { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const parsed = CreateEventSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid event payload", details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const symbols = normalizeSymbols(d.symbols);
    const rows = (await query(
      `INSERT INTO market_events
         (user_id, title, category, impact, source, symbols, notes, start_at, pre_buffer_mins, post_window_mins, enabled)
       VALUES ($1, $2, $3, $4, 'manual', $5::jsonb, $6, $7, $8, $9, true)
       RETURNING *`,
      [
        userId,
        d.title,
        d.category,
        d.impact,
        JSON.stringify(symbols),
        d.notes || null,
        new Date(d.startAt).toISOString(),
        d.preBufferMins ?? 15,
        d.postWindowMins ?? 30,
      ]
    )) as any[];
    return { ok: true, event: mapEvent(rows[0]) };
  });

  app.patch(`${prefix}/events/:id`, { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const eventId = String((request.params as any).id || "");
    const parsed = PatchEventSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid update payload" });
    }

    const existingRows = (await query("SELECT * FROM market_events WHERE id = $1 LIMIT 1", [eventId])) as any[];
    if (existingRows.length === 0) return reply.status(404).send({ error: "Event not found" });
    const existing = existingRows[0];

    // Global preset/feed event: store per-user enable/disable override without mutating shared row
    if (!existing.user_id) {
      if (typeof parsed.data.enabled !== "boolean") {
        return reply.status(400).send({ error: "Only enabled toggle can be changed on global events" });
      }
      await query(
        `INSERT INTO user_event_overrides (user_id, event_id, enabled, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (user_id, event_id)
         DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
        [userId, eventId, parsed.data.enabled]
      );
      return { ok: true, id: eventId, enabled: parsed.data.enabled };
    }

    if (String(existing.user_id) !== userId) {
      return reply.status(403).send({ error: "Forbidden" });
    }

    const d = parsed.data;
    const nextSymbols = d.symbols ? normalizeSymbols(d.symbols) : existing.symbols;
    const updated = (await query(
      `UPDATE market_events
       SET enabled = COALESCE($2, enabled),
           title = COALESCE($3, title),
           impact = COALESCE($4, impact),
           symbols = $5::jsonb,
           start_at = COALESCE($6::timestamp, start_at),
           pre_buffer_mins = COALESCE($7, pre_buffer_mins),
           post_window_mins = COALESCE($8, post_window_mins),
           notes = COALESCE($9, notes)
       WHERE id = $1
       RETURNING *`,
      [
        eventId,
        d.enabled ?? null,
        d.title ?? null,
        d.impact ?? null,
        JSON.stringify(nextSymbols),
        d.startAt ? new Date(d.startAt).toISOString() : null,
        d.preBufferMins ?? null,
        d.postWindowMins ?? null,
        d.notes ?? null,
      ]
    )) as any[];
    return { ok: true, event: mapEvent(updated[0]) };
  });

  app.delete(`${prefix}/events/:id`, { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const eventId = String((request.params as any).id || "");
    const res = (await query(
      "DELETE FROM market_events WHERE id = $1 AND user_id = $2 RETURNING id",
      [eventId, userId]
    )) as any[];
    if (res.length === 0) return reply.status(404).send({ error: "Manual event not found" });
    return { ok: true, deletedId: eventId };
  });

  app.post(`${prefix}/events/settings`, { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const parsed = EventSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid event settings", details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const alloc = d.eventAllocationPct !== undefined ? clampEventAllocationPct(d.eventAllocationPct) : null;
    const rows = (await query(
      `UPDATE user_settings
       SET event_guard_enabled = COALESCE($2, event_guard_enabled),
           event_monitor_enabled = COALESCE($3, event_monitor_enabled),
           event_notify_enabled = COALESCE($4, event_notify_enabled),
           event_allocation_pct = COALESCE($5, event_allocation_pct),
           event_pre_buffer_mins = COALESCE($6, event_pre_buffer_mins),
           event_post_window_mins = COALESCE($7, event_post_window_mins),
           updated_at = NOW()
       WHERE user_id = $1
       RETURNING event_guard_enabled, event_monitor_enabled, event_notify_enabled,
                 event_allocation_pct, event_pre_buffer_mins, event_post_window_mins`,
      [
        userId,
        d.eventGuardEnabled ?? null,
        d.eventMonitorEnabled ?? null,
        d.eventNotifyEnabled ?? null,
        alloc,
        d.eventPreBufferMins ?? null,
        d.eventPostWindowMins ?? null,
      ]
    )) as any[];
    if (rows.length === 0) {
      return reply.status(400).send({ error: "Save Binance settings first before configuring events." });
    }
    const s = rows[0];
    return {
      ok: true,
      settings: {
        eventGuardEnabled: Boolean(s.event_guard_enabled),
        eventMonitorEnabled: Boolean(s.event_monitor_enabled),
        eventNotifyEnabled: Boolean(s.event_notify_enabled),
        eventAllocationPct: clampEventAllocationPct(s.event_allocation_pct, 5),
        eventPreBufferMins: Number(s.event_pre_buffer_mins ?? 15),
        eventPostWindowMins: Number(s.event_post_window_mins ?? 30),
      },
    };
  });

  app.post(`${prefix}/events/refresh-feeds`, { preHandler: [authenticate] }, async () => {
    const res = await pollEventFeeds();
    return { ok: true, ...res };
  });
}
