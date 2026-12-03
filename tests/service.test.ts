import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/store", () => ({
  makeSql: vi.fn(() => ({})),
  createJob: vi.fn(),
  getJob: vi.fn(),
  claimJob: vi.fn(),
  finishJob: vi.fn(),
  failJob: vi.fn(),
  releaseJob: vi.fn(),
  getResult: vi.fn(),
  reapStale: vi.fn(),
}));
vi.mock("../src/shared/scraper", async () => {
  const actual = await vi.importActual<typeof import("../src/shared/scraper")>("../src/shared/scraper");
  return { ...actual, scrape: vi.fn() };
});

import api from "../src/api/index";
import { processJob } from "../src/shared/job";
import { scrape, ScrapeError } from "../src/shared/scraper";
import * as store from "../src/shared/store";
import type { Env, JobRow } from "../src/shared/types";

const baseJob = (over: Partial<JobRow> = {}): JobRow =>
  ({ id: "id-1", url: "https://x.test", status: "queued", attempts: 1, max_attempts: 4, error: null, ...over }) as JobRow;

const env = { DATABASE_URL: "", MAX_ATTEMPTS: "4", LEASE_SECONDS: "240" } as Env;

beforeEach(() => vi.clearAllMocks());

describe("processJob", () => {
  it("повторная доставка готовой задачи не перескрапливает", async () => {
    vi.mocked(store.getJob).mockResolvedValue(baseJob({ status: "done" }));
    const outcome = await processJob(env, { job_id: "id-1", url: "https://x.test" });
    expect(outcome).toMatchObject({ retry: false, code: "deduplicated" });
    expect(scrape).not.toHaveBeenCalled();
  });

  it("чужой lease → пропуск без работы", async () => {
    vi.mocked(store.getJob).mockResolvedValue(baseJob({ status: "running" }));
    vi.mocked(store.claimJob).mockResolvedValue(null);
    expect(await processJob(env, { job_id: "id-1", url: "u" })).toMatchObject({ code: "lease_held" });
    expect(scrape).not.toHaveBeenCalled();
  });

  it("успех записывает результат", async () => {
    vi.mocked(store.getJob).mockResolvedValue(baseJob());
    vi.mocked(store.claimJob).mockResolvedValue(baseJob({ status: "running" }));
    vi.mocked(scrape).mockResolvedValue({ url: "u", quotes: [], count: 3, scrolls: 1, engine: "e", durationMs: 10 });
    expect(await processJob(env, { job_id: "id-1", url: "u" })).toMatchObject({ status: "done" });
    expect(store.finishJob).toHaveBeenCalled();
  });

  it("постоянная ошибка → failed без ретрая", async () => {
    vi.mocked(store.getJob).mockResolvedValue(baseJob());
    vi.mocked(store.claimJob).mockResolvedValue(baseJob({ status: "running" }));
    vi.mocked(scrape).mockRejectedValue(new ScrapeError("no_quotes", "нет цитат"));
    expect(await processJob(env, { job_id: "id-1", url: "u" })).toMatchObject({ retry: false, status: "failed" });
    expect(store.failJob).toHaveBeenCalled();
  });

  it("временная ошибка → возврат в очередь и ретрай", async () => {
    vi.mocked(store.getJob).mockResolvedValue(baseJob());
    vi.mocked(store.claimJob).mockResolvedValue(baseJob({ status: "running" }));
    vi.mocked(scrape).mockRejectedValue(new ScrapeError("browser_quota", "лимит", true));
    vi.mocked(store.releaseJob).mockResolvedValue(baseJob({ status: "queued" }));
    expect(await processJob(env, { job_id: "id-1", url: "u" })).toMatchObject({ retry: true });
  });
});

describe("API", () => {
  const send = vi.fn();
  const apiEnv = { ...env, JOBS: { send }, ALLOWED_ORIGINS: "https://web.test" } as unknown as Env;

  const post = (body: unknown, origin = "https://web.test") =>
    new Request("https://api.test/jobs", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", Origin: origin },
    });

  it("POST /jobs → 202 и задача в очереди", async () => {
    vi.mocked(store.createJob).mockResolvedValue(baseJob());
    const res = await api.fetch!(post({ url: "https://x.test" }), apiEnv);
    expect(res.status).toBe(202);
    expect(send).toHaveBeenCalled();
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://web.test");
  });

  it("чужой origin не получает CORS-заголовок", async () => {
    vi.mocked(store.createJob).mockResolvedValue(baseJob());
    const res = await api.fetch!(post({ url: "https://x.test" }, "https://evil.test"), apiEnv);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("невалидный url → 422", async () => {
    const res = await api.fetch!(post({ url: "ftp://x" }), apiEnv);
    expect(res.status).toBe(422);
  });

  it("результат не готов → 409", async () => {
    vi.mocked(store.getJob).mockResolvedValue(baseJob({ status: "running" }));
    const res = await api.fetch!(
      new Request("https://api.test/jobs/00000000-0000-0000-0000-000000000001/result"),
      apiEnv,
    );
    expect(res.status).toBe(409);
  });
});