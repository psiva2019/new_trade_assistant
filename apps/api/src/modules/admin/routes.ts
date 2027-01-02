import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { requireAdmin, resolveUserAdminAccess } from "../../middleware/admin";
import { query, dbHealth } from "../../db/client";
import { getQueues, redisHealth } from "../../bull/queues";
import { getActiveGuardEvent } from "../../agents/events/queries";
import { loadAgentContext } from "../../agents/context";
import { checkAndEnforceDrawdownKill } from "../../agents/drawdown";
import { buildNoEntryDiagnosis } from "./admin-core";

const RolePatchSchema = z.object({
  role: z.enum(["user", "admin"]),
});

const PausePatchSchema = z.object({
  paused: z.boolean(),
});

const ALLOWED_QUEUE_NAMES = [
  "scanner-agent",
  "ta-agent",
  "sentiment-agent",
  "super-agent",
  "execution-agent",
  "reporter-agent",
  "event-monitor",
] as const;

type QueueName = (typeof ALLOWED_QUEUE_NAMES)[number];

function getQueueByName(name: QueueName) {
  const q = getQueues();
  switch (name) {
    case "scanner-agent":
      return q.scannerQueue;
    case "ta-agent":
      return q.taQueue;
    case "sentiment-agent":
      return q.sentimentQueue;
    case "super-agent":
      return q.superQueue;
    case "execution-agent":
      return q.executionQueue;
    case "reporter-agent":
      return q.reporterQueue;
    case "event-monitor":
      return q.eventMonitorQueue;
  }
}

export function adminRoutes(app: FastifyInstance, prefix = "") {
  // Non-admin-gated check so the web app can show/hide Admin entry points cleanly
  app.get(
    `${prefix}/admin/me`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const access = await resolveUserAdminAccess(userId);
      return reply.send({
        ok: true,
        isAdmin: access.isAdmin,
        email: access.email,
        role: access.role,
        reason: access.reason,
      });
    }
  );

  // Live system health, queue depths, and 24h counts
  app.get(
    `${prefix}/admin/overview`,
    { preHandler: [authenticate, requireAdmin] },
    async (_request, reply) => {
      const [db, redis, statsRows] = await Promise.all([
        dbHealth(),
        redisHealth(),
        query(
          `SELECT
             (SELECT COUNT(*)::int FROM users) AS total_users,
             (SELECT COUNT(*)::int FROM users WHERE role = 'admin') AS admin_users,
             (SELECT COUNT(*)::int FROM positions WHERE status = 'open') AS open_positions,
             (SELECT COUNT(*)::int FROM positions WHERE status = 'pending') AS pending_positions,
             (SELECT COUNT(*)::int FROM positions WHERE status IN ('closed', 'canceled')) AS history_positions,
             (SELECT COUNT(*)::int FROM decision_traces WHERE created_at >= NOW() - INTERVAL '24 hours') AS traces_24h,
             (SELECT COUNT(*)::int FROM decision_traces WHERE created_at >= NOW() - INTERVAL '24 hours' AND executed = true) AS executed_24h,
             (SELECT COUNT(*)::int FROM notifications WHERE created_at >= NOW() - INTERVAL '24 hours') AS notifications_24h,
             (SELECT COUNT(*)::int FROM event_monitor_runs WHERE status IN ('PRE_PAUSE', 'WATCHING', 'PROPOSED')) AS active_event_runs`
        ) as Promise<any[]>,
      ]);

      const queueSummaries = await Promise.all(
        ALLOWED_QUEUE_NAMES.map(async (name) => {
          try {
            const q = getQueueByName(name);
            const counts = await q.getJobCounts(
              "waiting",
              "active",
              "delayed",
              "completed",
              "failed"
            );
            return { name, ok: true, counts };
          } catch (err: any) {
            return {
              name,
              ok: false,
              error: String(err?.message ?? "unavailable").slice(0, 120),
              counts: { waiting: 0, active: 0, delayed: 0, completed: 0, failed: 0 },
            };
          }
        })
      );

      const mem = process.memoryUsage();
      const s = statsRows[0] ?? {};
      return reply.send({
        ok: true,
        health: { db, redis },
        runtime: {
          uptimeSec: Math.round(process.uptime()),
          nodeVersion: process.version,
          rssMb: Math.round(mem.rss / 1024 / 1024),
          heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
        },
        stats: {
          totalUsers: Number(s.total_users ?? 0),
          adminUsers: Number(s.admin_users ?? 0),
          openPositions: Number(s.open_positions ?? 0),
          pendingPositions: Number(s.pending_positions ?? 0),
          historyPositions: Number(s.history_positions ?? 0),
          traces24h: Number(s.traces_24h ?? 0),
          executed24h: Number(s.executed_24h ?? 0),
          notifications24h: Number(s.notifications_24h ?? 0),
          activeEventRuns: Number(s.active_event_runs ?? 0),
        },
        queues: queueSummaries,
        updatedAt: new Date().toISOString(),
      });
    }
  );

  // One-click root-cause diagnosis: "Why were no entries taken in the past X hours?"
  app.get(
    `${prefix}/admin/diagnose`,
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const q = request.query as { hours?: string; userId?: string } | undefined;
      const hours = Math.min(Math.max(Number(q?.hours) || 12, 1), 168);
      const userIdFilter = q?.userId?.trim() || null;

      const userRows = (await query(
        `SELECT u.id, u.email, u.name, u.role,
                us.binance_mode, us.testnet, us.paused,
                us.auto_pick_enabled, us.auto_pick_interval_mins, us.auto_pick_last_run_at,
                us.risk_max_open_positions, us.risk_daily_drawdown_kill_pct,
                us.event_guard_enabled, us.event_monitor_enabled, us.pnl_baseline_at,
                (us.binance_api_key_enc IS NOT NULL AND LENGTH(us.binance_api_key_enc) > 0) AS has_binance_key,
                (us.binance_futures_api_key_enc IS NOT NULL AND LENGTH(us.binance_futures_api_key_enc) > 0) AS has_futures_key,
                (us.ai_api_key_enc IS NOT NULL AND LENGTH(us.ai_api_key_enc) > 0) AS has_ai_key,
                us.ai_model, us.ai_fallback_model
         FROM users u
         LEFT JOIN user_settings us ON us.user_id = u.id
         ${userIdFilter ? "WHERE u.id = $1" : ""}
         ORDER BY u.created_at ASC`,
        userIdFilter ? [userIdFilter] : []
      )) as any[];

      // Count failed BullMQ jobs across all queues
      let totalFailedJobs = 0;
      await Promise.all(
        ALLOWED_QUEUE_NAMES.map(async (name) => {
          try {
            const c = await getQueueByName(name).getJobCounts("failed");
            totalFailedJobs += Number(c.failed ?? 0);
          } catch {
            // ignore
          }
        })
      );

      const results = await Promise.all(
        userRows.map(async (u) => {
          const uid = String(u.id);
          const [posCountsRows, traceCountsRows, guardEvent, recentAlertsRows] = await Promise.all([
            query(
              `SELECT
                 COUNT(*) FILTER (WHERE status = 'open')::int AS open_count,
                 COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
                 COUNT(*) FILTER (WHERE status = 'closed')::int AS closed_count
               FROM positions WHERE user_id = $1`,
              [uid]
            ) as Promise<any[]>,
            query(
              `SELECT
                 COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE executed = true)::int AS executed_count,
                 COUNT(*) FILTER (WHERE side = 'HOLD')::int AS hold_count,
                 COUNT(*) FILTER (WHERE reasoning ILIKE 'SKIPPED%')::int AS skipped_count
               FROM decision_traces
               WHERE user_id = $1 AND created_at >= NOW() - ($2::int * INTERVAL '1 hour')`,
              [uid, hours]
            ) as Promise<any[]>,
            u.event_guard_enabled !== false ? getActiveGuardEvent(uid, Date.now()).catch(() => null) : Promise.resolve(null),
            query(
              `SELECT event_type, title, body, created_at
               FROM notifications
               WHERE user_id = $1 AND created_at >= NOW() - ($2::int * INTERVAL '1 hour')
               ORDER BY created_at DESC LIMIT 8`,
              [uid, hours]
            ) as Promise<any[]>,
          ]);

          let drawdown: any = null;
          if (u.has_binance_key) {
            try {
              const ctx = await loadAgentContext(uid);
              drawdown = await checkAndEnforceDrawdownKill(uid, ctx);
            } catch {
              drawdown = null;
            }
          }

          const pc = posCountsRows[0] ?? {};
          const tc = traceCountsRows[0] ?? {};
          const openCount = Number(pc.open_count ?? 0);
          const pendingCount = Number(pc.pending_count ?? 0);
          const maxOpenPositions = Math.max(1, Number(u.risk_max_open_positions ?? 5));

          const diagnosis = buildNoEntryDiagnosis({
            hours,
            paused: Boolean(u.paused),
            autoPickEnabled: Boolean(u.auto_pick_enabled),
            autoPickIntervalMins: Math.max(1, Number(u.auto_pick_interval_mins ?? 10)),
            autoPickLastRunAt: u.auto_pick_last_run_at ? new Date(u.auto_pick_last_run_at).toISOString() : null,
            openCount,
            pendingCount,
            maxOpenPositions,
            activeGuardEventTitle: guardEvent?.title ?? null,
            drawdownTriggered: Boolean(drawdown?.triggered),
            drawdownReason: drawdown?.reason ?? null,
            hasBinanceKey: Boolean(u.has_binance_key),
            hasAiKey: Boolean(u.has_ai_key),
            recentTracesTotal: Number(tc.total ?? 0),
            recentExecutedCount: Number(tc.executed_count ?? 0),
            recentSkippedCount: Number(tc.skipped_count ?? 0),
            recentHoldCount: Number(tc.hold_count ?? 0),
            recentFailedJobsCount: totalFailedJobs,
          });

          return {
            userId: uid,
            email: String(u.email),
            name: u.name ? String(u.name) : null,
            role: String(u.role ?? "user"),
            settings: {
              binanceMode: String(u.binance_mode ?? "SPOT"),
              testnet: Boolean(u.testnet),
              paused: Boolean(u.paused),
              autoPickEnabled: Boolean(u.auto_pick_enabled),
              autoPickIntervalMins: Number(u.auto_pick_interval_mins ?? 10),
              autoPickLastRunAt: u.auto_pick_last_run_at ?? null,
              maxOpenPositions,
              drawdownKillPct: Number(u.risk_daily_drawdown_kill_pct ?? 5),
              eventGuardEnabled: u.event_guard_enabled !== false,
              eventMonitorEnabled: Boolean(u.event_monitor_enabled),
              pnlBaselineAt: u.pnl_baseline_at ?? null,
              hasBinanceKey: Boolean(u.has_binance_key),
              hasFuturesKey: Boolean(u.has_futures_key),
              hasAiKey: Boolean(u.has_ai_key),
              aiModel: u.ai_model ?? null,
              aiFallbackModel: u.ai_fallback_model ?? null,
            },
            positions: {
              open: openCount,
              pending: pendingCount,
              closed: Number(pc.closed_count ?? 0),
            },
            traces: {
              total: Number(tc.total ?? 0),
              executed: Number(tc.executed_count ?? 0),
              hold: Number(tc.hold_count ?? 0),
              skipped: Number(tc.skipped_count ?? 0),
            },
            drawdown,
            activeGuardEvent: guardEvent
              ? { id: guardEvent.id, title: guardEvent.title, startAt: guardEvent.startAt }
              : null,
            recentAlerts: recentAlertsRows,
            verdict: diagnosis.verdict,
            blockers: diagnosis.blockers,
          };
        })
      );

      return reply.send({ ok: true, hours, totalFailedJobs, diagnoses: results });
    }
  );

  // List all users with safe settings summary & position counts
  app.get(
    `${prefix}/admin/users`,
    { preHandler: [authenticate, requireAdmin] },
    async (_request, reply) => {
      const rows = (await query(
        `SELECT u.id, u.email, u.name, u.role, u.created_at,
                us.binance_mode, us.testnet, us.paused, us.auto_pick_enabled,
                us.auto_pick_interval_mins, us.auto_pick_last_run_at,
                us.risk_max_open_positions, us.risk_daily_drawdown_kill_pct,
                (us.binance_api_key_enc IS NOT NULL AND LENGTH(us.binance_api_key_enc) > 0) AS has_binance_key,
                (us.ai_api_key_enc IS NOT NULL AND LENGTH(us.ai_api_key_enc) > 0) AS has_ai_key,
                (SELECT COUNT(*)::int FROM positions p WHERE p.user_id = u.id AND p.status IN ('open', 'pending')) AS active_positions,
                (SELECT COUNT(*)::int FROM positions p WHERE p.user_id = u.id AND p.status IN ('closed', 'canceled')) AS history_positions
         FROM users u
         LEFT JOIN user_settings us ON us.user_id = u.id
         ORDER BY u.created_at ASC`
      )) as any[];

      return reply.send({
        ok: true,
        users: rows.map((r) => ({
          id: String(r.id),
          email: String(r.email),
          name: r.name ? String(r.name) : null,
          role: String(r.role ?? "user"),
          createdAt: r.created_at,
          binanceMode: r.binance_mode ?? null,
          testnet: r.testnet ?? null,
          paused: Boolean(r.paused),
          autoPickEnabled: Boolean(r.auto_pick_enabled),
          autoPickIntervalMins: r.auto_pick_interval_mins !== null ? Number(r.auto_pick_interval_mins) : null,
          autoPickLastRunAt: r.auto_pick_last_run_at ?? null,
          maxOpenPositions: r.risk_max_open_positions !== null ? Number(r.risk_max_open_positions) : null,
          drawdownKillPct: r.risk_daily_drawdown_kill_pct !== null ? Number(r.risk_daily_drawdown_kill_pct) : null,
          hasBinanceKey: Boolean(r.has_binance_key),
          hasAiKey: Boolean(r.has_ai_key),
          activePositions: Number(r.active_positions ?? 0),
          historyPositions: Number(r.history_positions ?? 0),
        })),
      });
    }
  );

  // Grant or revoke admin role for a specific user (self-demotion prevented)
  app.patch(
    `${prefix}/admin/users/:id/role`,
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const actorId = (request.user as { sub: string }).sub;
      const { id } = request.params as { id: string };
      const parsed = RolePatchSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ ok: false, error: "Invalid role (must be user or admin)" });
      }
      if (id === actorId && parsed.data.role !== "admin") {
        return reply.status(400).send({ ok: false, error: "You cannot remove your own admin access" });
      }
      const updated = (await query(
        "UPDATE users SET role = $2, updated_at = NOW() WHERE id = $1 RETURNING id, email, role",
        [id, parsed.data.role]
      )) as any[];
      if (updated.length === 0) {
        return reply.status(404).send({ ok: false, error: "User not found" });
      }
      return reply.send({ ok: true, user: updated[0] });
    }
  );

  // Pause or unpause any user's trading kill-switch from Admin panel
  app.post(
    `${prefix}/admin/users/:id/pause`,
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = PausePatchSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ ok: false, error: "Invalid pause payload" });
      }
      const updated = (await query(
        "UPDATE user_settings SET paused = $2, updated_at = NOW() WHERE user_id = $1 RETURNING user_id, paused",
        [id, parsed.data.paused]
      )) as any[];
      if (updated.length === 0) {
        return reply.status(404).send({ ok: false, error: "User settings not found" });
      }
      return reply.send({ ok: true, userId: id, paused: Boolean(updated[0].paused) });
    }
  );

  // Cross-user decision trace debug log
  app.get(
    `${prefix}/admin/traces`,
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const q = request.query as {
        hours?: string;
        agent?: string;
        symbol?: string;
        filter?: string;
        limit?: string;
      } | undefined;
      const hours = Math.min(Math.max(Number(q?.hours) || 24, 1), 168);
      const limit = Math.min(Math.max(Number(q?.limit) || 100, 10), 250);
      const where = [`dt.created_at >= NOW() - ($1::int * INTERVAL '1 hour')`];
      const params: any[] = [hours];

      if (q?.agent && q.agent !== "ALL") {
        params.push(q.agent);
        where.push(`dt.agent = $${params.length}`);
      }
      if (q?.symbol && q.symbol.trim()) {
        params.push(q.symbol.trim().toUpperCase());
        where.push(`dt.symbol = $${params.length}`);
      }
      if (q?.filter === "executed") {
        where.push(`dt.executed = true`);
      } else if (q?.filter === "skipped") {
        where.push(`dt.reasoning ILIKE 'SKIPPED%'`);
      } else if (q?.filter === "error") {
        where.push(`(dt.reasoning ILIKE '%error%' OR dt.reasoning ILIKE '%timeout%' OR dt.reasoning ILIKE '%failed%')`);
      }
      params.push(limit);

      const rows = (await query(
        `SELECT dt.id, dt.run_id, dt.user_id, u.email, dt.symbol, dt.side, dt.agent,
                dt.confidence, dt.reasoning, dt.model, dt.total_tokens, dt.cost_usd,
                dt.latency_ms, dt.executed, dt.created_at
         FROM decision_traces dt
         LEFT JOIN users u ON u.id = dt.user_id
         WHERE ${where.join(" AND ")}
         ORDER BY dt.created_at DESC
         LIMIT $${params.length}`,
        params
      )) as any[];

      return reply.send({
        ok: true,
        traces: rows.map((r) => ({
          id: String(r.id),
          runId: r.run_id ?? null,
          userId: String(r.user_id),
          email: r.email ? String(r.email) : "",
          symbol: String(r.symbol),
          side: String(r.side),
          agent: String(r.agent),
          confidence: Number(r.confidence ?? 0),
          reasoning: String(r.reasoning ?? ""),
          model: r.model ?? null,
          totalTokens: r.total_tokens !== null ? Number(r.total_tokens) : null,
          costUsd: r.cost_usd !== null ? Number(r.cost_usd) : null,
          latencyMs: r.latency_ms !== null ? Number(r.latency_ms) : null,
          executed: Boolean(r.executed),
          createdAt: r.created_at,
        })),
      });
    }
  );

  // Recent notifications across all users
  app.get(
    `${prefix}/admin/notifications`,
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const q = request.query as { hours?: string; limit?: string } | undefined;
      const hours = Math.min(Math.max(Number(q?.hours) || 24, 1), 168);
      const limit = Math.min(Math.max(Number(q?.limit) || 50, 10), 150);
      const rows = (await query(
        `SELECT n.id, n.user_id, u.email, n.event_type, n.title, n.body, n.created_at
         FROM notifications n
         LEFT JOIN users u ON u.id = n.user_id
         WHERE n.created_at >= NOW() - ($1::int * INTERVAL '1 hour')
         ORDER BY n.created_at DESC
         LIMIT $2`,
        [hours, limit]
      )) as any[];

      return reply.send({ ok: true, notifications: rows });
    }
  );

  // BullMQ queue inspector (counts + recent failed/active/waiting jobs)
  app.get(
    `${prefix}/admin/queues`,
    { preHandler: [authenticate, requireAdmin] },
    async (_request, reply) => {
      const details = await Promise.all(
        ALLOWED_QUEUE_NAMES.map(async (name) => {
          try {
            const q = getQueueByName(name);
            const [counts, failed, active, waiting] = await Promise.all([
              q.getJobCounts("waiting", "active", "delayed", "completed", "failed"),
              q.getFailed(0, 10),
              q.getActive(0, 5),
              q.getWaiting(0, 5),
            ]);
            return {
              name,
              ok: true,
              counts,
              failedJobs: failed.map((j) => ({
                id: String(j.id),
                name: j.name,
                failedReason: j.failedReason ?? "Unknown error",
                attemptsMade: j.attemptsMade,
                timestamp: j.timestamp,
                finishedOn: j.finishedOn ?? null,
              })),
              activeJobs: active.map((j) => ({
                id: String(j.id),
                name: j.name,
                timestamp: j.timestamp,
              })),
              waitingJobs: waiting.map((j) => ({
                id: String(j.id),
                name: j.name,
                timestamp: j.timestamp,
              })),
            };
          } catch (err: any) {
            return {
              name,
              ok: false,
              error: String(err?.message ?? "unavailable").slice(0, 120),
              counts: { waiting: 0, active: 0, delayed: 0, completed: 0, failed: 0 },
              failedJobs: [],
              activeJobs: [],
              waitingJobs: [],
            };
          }
        })
      );
      return reply.send({ ok: true, queues: details });
    }
  );

  // Clear failed jobs from a specific BullMQ queue
  app.post(
    `${prefix}/admin/queues/:name/clean-failed`,
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { name } = request.params as { name: string };
      if (!ALLOWED_QUEUE_NAMES.includes(name as QueueName)) {
        return reply.status(400).send({ ok: false, error: "Invalid queue name" });
      }
      const q = getQueueByName(name as QueueName);
      const removed = await q.clean(0, 500, "failed");
      return reply.send({ ok: true, queue: name, removedCount: removed.length });
    }
  );
}
