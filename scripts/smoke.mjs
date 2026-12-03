import { loadEnv } from "./env.mjs";

const env = loadEnv();
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);

const API = (args.api ?? env.API_URL ?? "").replace(/\/+$/, "");
const TARGET = args.url ?? "https://quotes.toscrape.com/scroll";
const BAD = args["bad-url"] ?? "https://no-such-host-lab4.invalid/";
const DEADLINE = Number(args.timeout ?? 180_000);

if (!API) {
  console.error("Не задан API_URL (в .env или через --api=...)");
  process.exit(1);
}

async function req(path, init) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Не-JSON ответ на ${path}: ${text.slice(0, 120)}`);
  }
  return { status: res.status, body };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFinal(jobId) {
  const started = Date.now();
  for (;;) {
    assert(Date.now() - started < DEADLINE, `Таймаут ожидания job ${jobId}`);
    const { status, body } = await req(`/jobs/${jobId}`);
    assert(status === 200, `GET /jobs/${jobId} вернул ${status}`);
    if (body.status === "done" || body.status === "failed") return body;
    process.stdout.write(`   статус ${body.status}, попытка ${body.attempts}\n`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

try {
  console.log(`[1/5] POST /jobs → ${TARGET}`);
  const created = await req("/jobs", { method: "POST", body: JSON.stringify({ url: TARGET }) });
  assert(created.status === 202, `ожидали 202, получили ${created.status}`);
  const jobId = created.body.job_id;
  assert(jobId, "нет job_id в ответе");

  console.log(`[2/5] job_id = ${jobId}, ждём финальный статус`);
  const final = await waitFinal(jobId);
  assert(final.status === "done", `задача завершилась статусом ${final.status}: ${JSON.stringify(final.error)}`);

  console.log("[3/5] GET /result");
  const result = await req(`/jobs/${jobId}/result`);
  assert(result.status === 200, `результат вернул ${result.status}`);
  assert(result.body.count > 0, "в результате нет цитат");
  assert(typeof result.body.quotes[0].text === "string", "неверная структура цитаты");
  console.log(`   получено ${result.body.count} цитат за ${result.body.duration_ms} мс`);

  console.log("[4/5] повторный GET /result (идемпотентность)");
  const again = await req(`/jobs/${jobId}/result`);
  assert(again.body.count === result.body.count, "повторный запрос дал другой результат");

  if (args["skip-failure"]) {
    console.log("[5/5] негативный сценарий пропущен");
  } else {
    console.log(`[5/5] негативный сценарий → ${BAD}`);
    const bad = await req("/jobs", { method: "POST", body: JSON.stringify({ url: BAD }) });
    assert(bad.status === 202, `ожидали 202, получили ${bad.status}`);
    const badFinal = await waitFinal(bad.body.job_id);
    assert(badFinal.status === "failed", `ожидали failed, получили ${badFinal.status}`);
    assert(badFinal.error?.code, "у failed-задачи нет кода ошибки");
    console.log(`   корректный failed: ${badFinal.error.code}`);
  }

  console.log("\nSMOKE OK");
} catch (err) {
  console.error(`\nSMOKE FAILED: ${err.message}`);
  process.exit(1);
}