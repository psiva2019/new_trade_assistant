import { Worker } from "bullmq";
import { worker as taWorker } from "./ta/worker";
import { worker as sentimentWorker } from "./sentiment/worker";
import { worker as superWorker } from "./super/worker";
import { worker as executionWorker } from "./execution/worker";
import { worker as reporterWorker } from "./reporter/worker";
import { getQueues, closeBullMQ } from "../bull/queues";

const workers: Worker[] = [taWorker, sentimentWorker, superWorker, executionWorker, reporterWorker];

let started = false;

export async function startWorkers() {
  if (started) return;
  started = true;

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

  console.log("[workers] started: ta, sentiment, super, execution, reporter (4h cron 0 */4 * * *)");
}

export async function stopWorkers() {
  await Promise.allSettled(workers.map((w) => w.close()));
  await closeBullMQ();
  started = false;
}
