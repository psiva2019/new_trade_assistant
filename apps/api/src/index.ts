import Fastify from "fastify";
import fastifyCors from "@fastify/cors";
import fastifyWebsocket from "@fastify/websocket";
import { env } from "./config/env";
import { authRoutes } from "./modules/auth/routes";
import { settingsRoutes } from "./modules/settings/routes";
import { binanceRoutes } from "./modules/binance/routes";
import { agentRoutes } from "./modules/agents/routes";
import { marketRoutes } from "./modules/market/routes";
import { eventsRoutes } from "./modules/events/routes";
import { adminRoutes } from "./modules/admin/routes";
import { chatRoutes } from "./modules/chat/routes";
import { redisHealth } from "./bull/queues";
import { dbHealth } from "./db/client";

const app = Fastify({ logger: true });

// Accept empty bodies on requests that send Content-Type: application/json (e.g. mobile POST without payload)
app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
  const raw = typeof body === "string" ? body.trim() : "";
  if (!raw) {
    done(null, {});
    return;
  }
  try {
    done(null, JSON.parse(raw));
  } catch (err: any) {
    err.statusCode = 400;
    done(err, undefined);
  }
});

app.get("/health", async () => {
  const [db, redis] = await Promise.all([dbHealth(), redisHealth()]);
  return { status: db.ok && redis.ok ? "ok" : "degraded", db, redis };
});

let stopWorkersFn: (() => Promise<void>) | null = null;

const start = async () => {
  const defaultOrigins = [
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "https://h7nda-3001.aiccloud.online",
  ];
  const extraOrigins = (env.CORS_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  await app.register(fastifyCors, {
    origin: Array.from(new Set([...defaultOrigins, ...extraOrigins])),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type"],
  });
  console.log("[boot] registering websocket...");
  await app.register(fastifyWebsocket);
  console.log("[boot] registering auth routes...");
  authRoutes(app, "/api");
  console.log("[boot] registering settings routes...");
  settingsRoutes(app, "/api");
  console.log("[boot] registering binance routes...");
  binanceRoutes(app, "/api");
  console.log("[boot] registering agent routes...");
  agentRoutes(app, "/api");
  console.log("[boot] registering market routes...");
  marketRoutes(app, "/api");
  console.log("[boot] registering events routes...");
  eventsRoutes(app, "/api");
  console.log("[boot] registering admin routes...");
  adminRoutes(app, "/api");
  console.log("[boot] registering chat routes...");
  chatRoutes(app, "/api");
  console.log("[boot] listening on port", env.PORT);
  await app.listen({ port: parseInt(env.PORT), host: "0.0.0.0" });
  app.log.info(`API listening on port ${env.PORT}`);

  // Start BullMQ workers after HTTP is up; failure here must not kill the API.
  try {
    const agents = await import("./agents/index.js");
    stopWorkersFn = agents.stopWorkers;
    await agents.startWorkers();
  } catch (err) {
    app.log.error({ err }, "Failed to start agent workers (Redis down?)");
  }
};

const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}, shutting down...`);
  try {
    await app.close();
    if (stopWorkersFn) await stopWorkersFn();
  } catch (err) {
    app.log.error({ err }, "Shutdown error");
  }
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

void start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
