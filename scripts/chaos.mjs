import { spawnSync } from "node:child_process";
import { neon } from "@neondatabase/serverless";
import { loadEnv } from "./env.mjs";

const env = loadEnv();
const API = (env.API_URL ?? "").replace(/\/+$/, "");
const sql = neon(env.DATABASE_URL);
const TARGET = "https://quotes.toscrape.com/scroll";

async function req(path, init) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  return { status: res.status, body: await res.json() };
}

async function waitFor(id, predicate, label, deadlineMs = 180_000) {
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > deadlineMs) throw new Error(`Таймаут: ${label}`);
    const { body } = await req(`/jobs/${id}`);
    if (predicate(body)) return body;
    console.log(`   ${body.status}, попытка ${body.attempts}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

try {
  console.log("[1/6] создаём задачу");
  const created = await req("/jobs", { method: "POST", body: JSON.stringify({ url: TARGET }) });
  const id = created.body.job_id;

  console.log("[2/6] ждём, пока воркер возьмёт её в работу");
  await waitFor(id, (j) => j.status === "running" || j.status === "done", "захват задачи", 60_000);

  console.log("[3/6] перезапускаем воркер прямо посреди задачи");
  const redeploy = spawnSync("npx", ["wrangler", "deploy", "-c", "wrangler.consumer.jsonc"], {
    shell: true,
    stdio: "inherit",
  });
  if (redeploy.status !== 0) throw new Error("редеплой воркера не удался");

  console.log("[4/6] эмулируем мёртвого держателя: lease истёк");
  await sql`update jobs set lease_expires_at = now() - interval '1 second' where id = ${id}`;

  console.log("[5/6] дёргаем reaper (в проде это cron раз в 15 минут)");
  const reaped = await req("/internal/reap", {
    method: "POST",
    headers: { "x-internal-token": env.INTERNAL_TOKEN ?? "" },
  });
  console.log("   ", JSON.stringify(reaped.body));

  console.log("[6/6] ждём завершения — задача должна доехать сама");
  const final = await waitFor(id, (j) => j.status === "done" || j.status === "failed", "восстановление");
  if (final.status !== "done") throw new Error(`задача не восстановилась: ${JSON.stringify(final.error)}`);

  const result = await req(`/jobs/${id}/result`);
  console.log(`\nCHAOS OK: ${result.body.count} цитат, попыток ${final.attempts}`);
} catch (err) {
  console.error(`\nCHAOS FAILED: ${err.message}`);
  process.exit(1);
}