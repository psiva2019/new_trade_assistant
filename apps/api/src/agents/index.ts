import { Worker } from "bullmq";
import { worker as scannerWorker } from "./scanner/worker";
import { worker as taWorker } from "./ta/worker";
import { worker as sentimentWorker } from "./sentiment/worker";
import { worker as superWorker } from "./super/worker";
import { worker as executionWorker } from "./execution/worker";
import { worker as reporterWorker } from "./reporter/worker";
import { worker as eventMonitorWorker } from "./events/worker";
import { enqueueAutoAnalysis, getQueues, closeBullMQ } from "../bull/queues";
import { query } from "../db/client";
import { monitorOpenPositions } from "./monitor";
import { sendExpoPush } from "../lib/push";
import { seedPresetEvents } from "./events/presets";
import { pollEventFeeds } from "./events/feeds";
import { getActiveEventsForUser, getActiveGuardEvent } from "./events/queries";

const workers: Worker[] = [
  scannerWorker,
  taWorker,
  sentimentWorker,
  superWorker,
  executionWorker,
  reporterWorker,
  eventMonitorWorker,
];

let started = false;
let autoPickTimer: ReturnType<typeof setInterval> | null = null;
let autoPickRunning = false;
let monitorTimer: ReturnType<typeof setInterval> | null = null;
let monitorRunning = false;
let eventTimer: ReturnType<typeof setInterval> | null = null;
let eventRunning = false;
let eventFeedTimer: ReturnType<typeof setInterval> | null = null;
let eventFeedRunning = false;

/**
 * Checks every minute for users whose Auto-Pick schedule is enabled and due.
 * Skips any user who is paused, inside an active HIGH-impact event guard window,
 * or has reached risk_max_open_positions across Spot + Futures combined.
 */
async function runAutoPickSchedulerTick() {
  if (autoPickRunning) return;
  autoPickRunning = true;
  try {
    const users = (await query(
      `SELECT
         us.user_id,
         us.binance_mode,
         us.auto_pick_interval_mins,
         us.auto_pick_last_run_at,
         us.risk_max_open_positions,
         us.event_guard_enabled,
         (
           SELECT COUNT(*)::int
           FROM positions p
           WHERE p.user_id = us.user_id AND p.status IN ('open', 'pending')
         ) AS open_positions
       FROM user_settings us
       WHERE us.auto_pick_enabled = true AND us.paused = false`
    )) as any[];

    const now = Date.now();
    for (const u of users) {
      const userId = String(u.user_id);
      const intervalMins = Math.max(1, Number(u.auto_pick_interval_mins ?? 10));
      const maxOpen = Math.max(1, Number(u.risk_max_open_positions ?? 5));
      const openPositions = Number(u.open_positions ?? 0);

      // Auto-pause normal Auto-Pick during active high-impact market event windows
      if (u.event_guard_enabled !== false) {
        const activeEvent = await getActiveGuardEvent(userId, now);
        if (activeEvent) {
          console.log(`[auto-pick] paused for user ${userId} during event "${activeEvent.title}"`);
          continue;
        }
      }

      if (openPositions >= maxOpen) {
        continue;
      }

      if (u.auto_pick_last_run_at) {
        const elapsedMs = now - new Date(u.auto_pick_last_run_at).getTime();
        if (elapsedMs < intervalMins * 60_000) {
          continue;
        }
      }

      await query(
        "UPDATE user_settings SET auto_pick_last_run_at = NOW(), updated_at = NOW() WHERE user_id = $1",
        [userId]
      );
      const binanceMode = (u.binance_mode as "SPOT" | "FUTURES" | "BOTH") || "SPOT";
      await enqueueAutoAnalysis(userId, "1h", { binanceMode }, "scheduler");
      console.log(
        `[auto-pick] queued cycle for user ${userId} (interval=${intervalMins}m, open=${openPositions}/${maxOpen}, mode=${binanceMode})`
      );
    }
  } catch (err: any) {
    console.error("[auto-pick] scheduler tick failed:", err?.message ?? err);
  } finally {
    autoPickRunning = false;
  }
}

/**
 * Fast 20-second tick that wakes ONLY when a high-impact event window is active.
 * Handles pre-event notifications, enqueues non-overlapping event-monitor jobs, and completes ended windows.
 */
async function runEventMonitorTick() {
  if (eventRunning) return;
  eventRunning = true;
  try {
    const users = (await query(
      `SELECT user_id, event_guard_enabled, event_monitor_enabled, event_notify_enabled, paused
       FROM user_settings
       WHERE event_guard_enabled = true OR event_monitor_enabled = true OR event_notify_enabled = true`
    )) as any[];
    if (users.length === 0) return;

    const nowMs = Date.now();
    const { eventMonitorQueue } = getQueues();

    for (const u of users) {
      const userId = String(u.user_id);
      const activeEvents = await getActiveEventsForUser(userId, nowMs, true);

      for (const ev of activeEvents) {
        await query(
          `INSERT INTO event_monitor_runs (user_id, event_id, status, last_note)
           VALUES ($1, $2, 'PRE_PAUSE', 'Event window active — normal Auto-Pick auto-paused.')
           ON CONFLICT (user_id, event_id) DO NOTHING`,
          [userId, ev.id]
        );

        const runRows = (await query(
          `SELECT * FROM event_monitor_runs WHERE user_id = $1 AND event_id = $2 LIMIT 1`,
          [userId, ev.id]
        )) as any[];
        const run = runRows[0];
        if (!run) continue;

        if (!run.notified_start && u.event_notify_enabled !== false) {
          await query(
            `UPDATE event_monitor_runs SET notified_start = true, updated_at = NOW() WHERE id = $1`,
            [run.id]
          );
          const tradeNote =
            ev.source === "rss"
              ? "Alert & auto-pause only (RSS)."
              : u.event_monitor_enabled
                ? "Event Monitor active (20s checks, 5% max, 1 trade)."
                : "Auto-pause only (Event Monitor switch is OFF).";
          void sendExpoPush(userId, {
            eventType: "EVENT_WINDOW",
            title: `Event Window · ${ev.title}`,
            body: `Normal Auto-Pick paused. ${tradeNote}`,
            data: { eventId: ev.id, source: ev.source, category: ev.category },
          });
        }

        if (
          u.event_monitor_enabled &&
          !u.paused &&
          !run.trade_executed &&
          (run.status === "PRE_PAUSE" || run.status === "WATCHING")
        ) {
          const bucket = Math.floor(nowMs / 20_000);
          await eventMonitorQueue.add(
            "check",
            { userId, eventId: ev.id },
            {
              jobId: `ev-${userId}-${ev.id}-${bucket}`,
              attempts: 1,
              removeOnComplete: { age: 600, count: 100 },
              removeOnFail: { age: 3600, count: 100 },
            }
          );
        }
      }

      // Close out ended event windows that never executed a trade
      await query(
        `UPDATE event_monitor_runs r
         SET status = 'COMPLETED',
             last_note = COALESCE(NULLIF(r.last_note, ''), 'Event window closed — no trade executed.'),
             notified_end = true,
             updated_at = NOW()
         FROM market_events e
         WHERE r.event_id = e.id
           AND r.user_id = $1
           AND r.status IN ('PRE_PAUSE', 'WATCHING')
           AND r.trade_executed = false
           AND $2::timestamp > (e.start_at + (e.post_window_mins || ' minutes')::interval)`,
        [userId, new Date(nowMs).toISOString()]
      );
    }
  } catch (err: any) {
    console.error("[event-monitor] tick failed:", err?.message ?? err);
  } finally {
    eventRunning = false;
  }
}

export async function startWorkers() {
  if (started) return;
  started = true;

  // Idempotently seed verified 2027 macro/options preset events
  void seedPresetEvents()
    .then((n) => {
      if (n > 0) console.log(`[events] seeded ${n} preset market events`);
    })
    .catch((err) => console.warn("[events] preset seed failed:", err?.message ?? err));

  // 4-hour reporter schedule (0 */4 * * *): 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 UTC
  const { reporterQueue } = getQueues();
  await reporterQueue.add(
    "report-all",
    {},
    {
      repeat: { pattern: "0 */4 * * *" },
      jobId: "reporter-4h",
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 20 },
    }
  );

  // Per-user configurable Auto-Pick scheduler (default 10m; checks every 1m)
  autoPickTimer = setInterval(() => {
    void runAutoPickSchedulerTick();
  }, 60_000);
  if (typeof autoPickTimer.unref === "function") autoPickTimer.unref();

  // Open position TP/SL fill monitor (checks every 30s)
  monitorTimer = setInterval(() => {
    if (monitorRunning) return;
    monitorRunning = true;
    void monitorOpenPositions()
      .catch((err) => console.error("[monitor] tick failed:", err?.message ?? err))
      .finally(() => {
        monitorRunning = false;
      });
  }, 30_000);
  if (typeof monitorTimer.unref === "function") monitorTimer.unref();

  // High-impact Event Monitor scheduler (fast 20s tick; lightweight noop when no event is live)
  eventTimer = setInterval(() => {
    void runEventMonitorTick();
  }, 20_000);
  if (typeof eventTimer.unref === "function") eventTimer.unref();

  // Free RSS & Binance listing/delisting feed watcher (every 5m)
  eventFeedTimer = setInterval(() => {
    if (eventFeedRunning) return;
    eventFeedRunning = true;
    void pollEventFeeds()
      .then((res) => {
        if (res.inserted > 0) console.log(`[events] ingested ${res.inserted} breaking feed event(s)`);
      })
      .catch((err) => console.warn("[events] feed poll failed:", err?.message ?? err))
      .finally(() => {
        eventFeedRunning = false;
      });
  }, 5 * 60_000);
  if (typeof eventFeedTimer.unref === "function") eventFeedTimer.unref();

  console.log("[workers] started: scanner, ta, sentiment, super, event-monitor, execution, reporter (auto-pick 1m + event 20s + feeds 5m + tp/sl monitor 30s)");
}

export async function stopWorkers() {
  if (autoPickTimer) {
    clearInterval(autoPickTimer);
    autoPickTimer = null;
  }
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  if (eventTimer) {
    clearInterval(eventTimer);
    eventTimer = null;
  }
  if (eventFeedTimer) {
    clearInterval(eventFeedTimer);
    eventFeedTimer = null;
  }
  await Promise.allSettled(workers.map((w) => w.close()));
  await closeBullMQ();
  started = false;
}
