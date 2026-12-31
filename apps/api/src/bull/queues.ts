import { Queue, FlowProducer } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../config/env";

let healthConn: Redis | null = null;
let workerConn: Redis | null = null;
let flowProducer: FlowProducer | null = null;

let superQueue: Queue | null = null;
let taQueue: Queue | null = null;
let sentimentQueue: Queue | null = null;
let executionQueue: Queue | null = null;
let reporterQueue: Queue | null = null;

function getHealthConnection() {
  if (!healthConn) {
    healthConn = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    healthConn.on("error", () => {});
    void healthConn.connect().catch(() => {});
  }
  return healthConn;
}

/** Connection for BullMQ queues, workers and flow producer (requires maxRetriesPerRequest: null). */
export function getWorkerConnection(): Redis {
  if (!workerConn) {
    workerConn = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      retryStrategy: (times) => Math.min(times * 300, 3000),
    });
    workerConn.on("error", () => {});
  }
  return workerConn;
}

export function getQueues() {
  if (!superQueue) {
    const connection = getWorkerConnection();
    superQueue = new Queue("super-agent", { connection });
    taQueue = new Queue("ta-agent", { connection });
    sentimentQueue = new Queue("sentiment-agent", { connection });
    executionQueue = new Queue("execution-agent", { connection });
    reporterQueue = new Queue("reporter-agent", { connection });
  }
  return {
    superQueue: superQueue!,
    taQueue: taQueue!,
    sentimentQueue: sentimentQueue!,
    executionQueue: executionQueue!,
    reporterQueue: reporterQueue!,
  };
}

const DEFAULT_JOB_OPTS = {
  removeOnComplete: { age: 3600, count: 500 },
  removeOnFail: { age: 86400, count: 500 },
};

/**
 * Enqueue a full analysis flow:
 *   super-agent (parent) waits for ta-agent + sentiment-agent (children),
 *   then decides and may enqueue execution-agent.
 *
 * Sentiment is delayed by 3s to stagger LLM calls and reduce 429 provider overload.
 */
export async function enqueueAnalysis(userId: string, symbol: string, interval = "1h") {
  if (!flowProducer) {
    flowProducer = new FlowProducer({ connection: getWorkerConnection() });
  }
  return flowProducer.add({
    name: "analyze",
    queueName: "super-agent",
    data: { userId, symbol, interval },
    opts: DEFAULT_JOB_OPTS,
    children: [
      {
        name: "ta",
        queueName: "ta-agent",
        data: { userId, symbol, interval },
        opts: DEFAULT_JOB_OPTS,
      },
      {
        name: "sentiment",
        queueName: "sentiment-agent",
        data: { userId, symbol, interval },
        opts: { ...DEFAULT_JOB_OPTS, delay: 3000 },
      },
    ],
  });
}

export async function closeBullMQ() {
  try {
    await flowProducer?.close();
  } catch {
    // ignore
  }
  flowProducer = null;
  for (const q of [superQueue, taQueue, sentimentQueue, executionQueue, reporterQueue]) {
    try {
      await q?.close();
    } catch {
      // ignore
    }
  }
  superQueue = taQueue = sentimentQueue = executionQueue = reporterQueue = null;
  try {
    if (healthConn) {
      await healthConn.quit();
    }
  } catch {
    // ignore
  }
  healthConn = null;
  try {
    if (workerConn) {
      await workerConn.quit();
    }
  } catch {
    // ignore
  }
  workerConn = null;
}

export async function redisHealth() {
  try {
    await getHealthConnection().ping();
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
