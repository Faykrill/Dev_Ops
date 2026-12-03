import { neon } from "@neondatabase/serverless";
import type { JobError, JobRow, Quote, ResultRow } from "./types";

export type Sql = ReturnType<typeof neon>;

export const makeSql = (url: string): Sql => neon(url);

/** Драйвер отдаёт объединение форматов результата; нам нужен режим «массив объектов». */
const asRows = async <T>(query: PromiseLike<unknown>): Promise<T[]> => (await query) as T[];

export async function createJob(sql: Sql, id: string, url: string, maxAttempts: number): Promise<JobRow> {
  const rows = await asRows<JobRow>(sql`
    insert into jobs (id, url, max_attempts) values (${id}, ${url}, ${maxAttempts})
    returning *`);
  return rows[0];
}

export async function getJob(sql: Sql, id: string): Promise<JobRow | null> {
  const rows = await asRows<JobRow>(sql`select * from jobs where id = ${id}`);
  return rows[0] ?? null;
}

/** Атомарный захват: возьмёт либо queued, либо running с истёкшим lease. */
export async function claimJob(sql: Sql, id: string, leaseSeconds: number): Promise<JobRow | null> {
  const rows = await asRows<JobRow>(sql`
    update jobs
       set status = 'running',
           attempts = attempts + 1,
           lease_expires_at = now() + make_interval(secs => ${leaseSeconds}),
           started_at = coalesce(started_at, now()),
           updated_at = now()
     where id = ${id}
       and status in ('queued', 'running')
       and (status = 'queued' or lease_expires_at < now())
    returning *`);
  return rows[0] ?? null;
}

/** Результат пишется один раз: PRIMARY KEY + ON CONFLICT DO NOTHING. */
export async function finishJob(
  sql: Sql,
  id: string,
  result: { url: string; quotes: Quote[]; count: number; engine: string; durationMs: number },
): Promise<void> {
  await sql.transaction([
    sql`
      insert into results (job_id, url, quotes, quotes_count, engine, duration_ms)
      values (${id}, ${result.url}, ${JSON.stringify(result.quotes)}, ${result.count},
              ${result.engine}, ${result.durationMs})
      on conflict (job_id) do nothing`,
    sql`
      update jobs
         set status = 'done', error = null, lease_expires_at = null,
             finished_at = now(), updated_at = now()
       where id = ${id} and status = 'running'`,
  ]);
}

export async function failJob(sql: Sql, id: string, error: JobError): Promise<void> {
  await sql`
    update jobs
       set status = 'failed', error = ${JSON.stringify(error)}, lease_expires_at = null,
           finished_at = now(), updated_at = now()
     where id = ${id}`;
}

/** Временная ошибка → обратно в очередь, пока не кончились попытки. */
export async function releaseJob(sql: Sql, id: string, error: JobError): Promise<JobRow | null> {
  const rows = await asRows<JobRow>(sql`
    update jobs
       set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
           error = ${JSON.stringify(error)},
           lease_expires_at = null,
           finished_at = case when attempts >= max_attempts then now() else null end,
           updated_at = now()
     where id = ${id} and status = 'running'
    returning *`);
  return rows[0] ?? null;
}

export async function getResult(sql: Sql, id: string): Promise<ResultRow | null> {
  const rows = await asRows<ResultRow>(sql`select * from results where job_id = ${id}`);
  return rows[0] ?? null;
}

export type ReapedJob = Pick<JobRow, "id" | "url" | "status" | "attempts">;

/** Подметальщик: истёкший lease → queued, попытки кончились → failed. */
export async function reapStale(sql: Sql): Promise<ReapedJob[]> {
  return asRows<ReapedJob>(sql`
    update jobs
       set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
           error = case when attempts >= max_attempts
                        then jsonb_build_object(
                          'code', 'attempts_exhausted',
                          'message', 'Воркер не обработал задачу за отведённые попытки')
                        else error end,
           lease_expires_at = null,
           finished_at = case when attempts >= max_attempts then now() else finished_at end,
           updated_at = now()
     where status = 'running' and lease_expires_at is not null and lease_expires_at < now()
    returning id, url, status, attempts`);
}