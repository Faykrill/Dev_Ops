import { scrape, ScrapeError } from "./scraper";
import * as store from "./store";
import type { Env, JobMessage } from "./types";

export interface JobOutcome {
  retry: boolean;
  status: string;
  code?: string;
}

export async function processJob(env: Env, msg: JobMessage): Promise<JobOutcome> {
  const sql = store.makeSql(env.DATABASE_URL);
  const lease = Number(env.LEASE_SECONDS ?? 240);

  const job = await store.getJob(sql, msg.job_id);
  if (!job) return { retry: false, status: "missing", code: "unknown_job" };

  // Повторная доставка финализированной задачи — безопасный no-op.
  if (job.status === "done" || job.status === "failed") {
    return { retry: false, status: job.status, code: "deduplicated" };
  }

  const claimed = await store.claimJob(sql, job.id, lease);
  if (!claimed) return { retry: false, status: job.status, code: "lease_held" };

  try {
    const result = await scrape(env, claimed.url);
    await store.finishJob(sql, claimed.id, result);
    return { retry: false, status: "done" };
  } catch (err) {
    const e = err instanceof ScrapeError ? err : new ScrapeError("internal", String(err).slice(0, 300), true);
    const error = { code: e.code, message: e.message };

    if (e.retryable && claimed.attempts < claimed.max_attempts) {
      const updated = await store.releaseJob(sql, claimed.id, error);
      return { retry: updated?.status === "queued", status: updated?.status ?? "queued", code: e.code };
    }
    await store.failJob(sql, claimed.id, error);
    return { retry: false, status: "failed", code: e.code };
  }
}

export async function reapAndRequeue(env: Env) {
  const sql = store.makeSql(env.DATABASE_URL);
  const reaped = await store.reapStale(sql);
  let requeued = 0;
  for (const job of reaped) {
    if (job.status === "queued") {
      await env.JOBS.send({ job_id: job.id, url: job.url }, { delaySeconds: 1 });
      requeued += 1;
    }
  }
  return { reaped: reaped.length, requeued };
}