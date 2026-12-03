import { fail, json } from "../shared/http";
import { processJob, reapAndRequeue } from "../shared/job";
import type { Env, JobMessage } from "../shared/types";

export default {
  async queue(batch: MessageBatch<JobMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      try {
        const outcome = await processJob(env, message.body);
        console.log(JSON.stringify({ job_id: message.body.job_id, attempt: message.attempts, ...outcome }));
        if (outcome.retry) message.retry({ delaySeconds: 15 });
        else message.ack();
      } catch (err) {
        console.error("consumer failure", String(err));
        message.retry({ delaySeconds: 15 });
      }
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      reapAndRequeue(env).then((r) => {
        if (r.reaped > 0) console.log("reaper", JSON.stringify(r));
      }),
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") {
      return json(env, request, 200, { ok: true, service: "worker", browser: env.BROWSER_MODE ?? "binding" });
    }
    if (pathname === "/internal/reap" && request.method === "POST") {
      if (!env.INTERNAL_TOKEN || request.headers.get("x-internal-token") !== env.INTERNAL_TOKEN) {
        return fail(env, request, 401, "forbidden", "Неверный внутренний токен");
      }
      return json(env, request, 200, await reapAndRequeue(env));
    }
    return fail(env, request, 404, "not_found", "Воркер не отдаёт публичное API");
  },
} satisfies ExportedHandler<Env, JobMessage>;