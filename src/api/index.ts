import { fail, json, corsHeaders } from "../shared/http";
import { reapAndRequeue } from "../shared/job";
import * as store from "../shared/store";
import type { Env } from "../shared/types";
import { normalizeUrl } from "../shared/validate";

const JOB_PATH = /^\/jobs\/([0-9a-f-]{36})$/i;
const RESULT_PATH = /^\/jobs\/([0-9a-f-]{36})\/result$/i;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    if (pathname === "/health") {
      return json(env, request, 200, { ok: true, service: "api" });
    }

    const sql = store.makeSql(env.DATABASE_URL);

    if (pathname === "/jobs" && request.method === "POST") {
      let url: string;
      try {
        const body = (await request.json()) as { url?: unknown };
        url = normalizeUrl(body?.url);
      } catch (err) {
        return fail(env, request, 422, "invalid_url", (err as Error).message);
      }

      const id = crypto.randomUUID();
      await store.createJob(sql, id, url, Number(env.MAX_ATTEMPTS ?? 4));

      try {
        await env.JOBS.send({ job_id: id, url });
      } catch {
        await store.failJob(sql, id, { code: "queue_unavailable", message: "Очередь недоступна" });
        return fail(env, request, 503, "queue_unavailable", "Очередь недоступна, попробуйте ещё раз");
      }

      return json(env, request, 202, {
        job_id: id,
        status: "queued",
        status_url: `/jobs/${id}`,
        result_url: `/jobs/${id}/result`,
      });
    }

    const statusMatch = JOB_PATH.exec(pathname);
    if (statusMatch && request.method === "GET") {
      const job = await store.getJob(sql, statusMatch[1]);
      if (!job) return fail(env, request, 404, "not_found", "Задача с таким id не найдена");
      return json(env, request, 200, {
        job_id: job.id,
        url: job.url,
        status: job.status,
        attempts: job.attempts,
        created_at: job.created_at,
        updated_at: job.updated_at,
        error: job.error,
      });
    }

    const resultMatch = RESULT_PATH.exec(pathname);
    if (resultMatch && request.method === "GET") {
      const job = await store.getJob(sql, resultMatch[1]);
      if (!job) return fail(env, request, 404, "not_found", "Задача с таким id не найдена");
      if (job.status === "failed") {
        return fail(env, request, 409, "job_failed", job.error?.message ?? "Задача завершилась ошибкой", {
          status: "failed",
          detail: job.error,
        });
      }
      if (job.status !== "done") {
        return fail(env, request, 409, "not_ready", "Задача ещё выполняется", { status: job.status });
      }
      const result = await store.getResult(sql, job.id);
      return json(env, request, 200, {
        job_id: job.id,
        url: result?.url,
        count: result?.quotes_count,
        engine: result?.engine,
        duration_ms: result?.duration_ms,
        scraped_at: result?.scraped_at,
        quotes: result?.quotes ?? [],
      });
    }

    if (pathname === "/internal/reap" && request.method === "POST") {
      if (!env.INTERNAL_TOKEN || request.headers.get("x-internal-token") !== env.INTERNAL_TOKEN) {
        return fail(env, request, 401, "forbidden", "Неверный внутренний токен");
      }
      return json(env, request, 200, await reapAndRequeue(env));
    }

    return fail(env, request, 404, "not_found", "Нет такого маршрута");
  },
} satisfies ExportedHandler<Env>;