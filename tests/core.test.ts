import { describe, expect, it, vi } from "vitest";
import { buildScript, scrape, ScrapeError } from "../src/shared/scraper";
import type { Env } from "../src/shared/types";
import { normalizeUrl } from "../src/shared/validate";

describe("normalizeUrl", () => {
  it("принимает публичный https", () => {
    expect(normalizeUrl("https://quotes.toscrape.com/scroll")).toContain("quotes.toscrape.com");
  });
  it.each(["ftp://x.ru", "не адрес", "http://localhost:8000", "http://127.0.0.1"])("отклоняет %s", (value) => {
    expect(() => normalizeUrl(value)).toThrow();
  });
});

describe("buildScript", () => {
  it("подставляет адрес и лимит прокруток", () => {
    const code = buildScript("https://x.test/scroll", 12);
    expect(code).toContain('"https://x.test/scroll"');
    expect(code).toContain("scrolls < 12");
    expect(code).toContain(".quote");
  });
});

function envWith(response: Response): { env: Env; closeSession: ReturnType<typeof vi.fn> } {
  const closeSession = vi.fn(async () => {});
  const env = {
    DATABASE_URL: "",
    JOBS: {} as never,
    BROWSER: { script: vi.fn(async () => response), closeSession },
  } as unknown as Env;
  return { env, closeSession };
}

const ok = () =>
  new Response(
    JSON.stringify({ success: true, result: { url: "https://x.test", scrolls: 3, quotes: [{ text: "t", author: "a", tags: [] }] } }),
    { status: 200, headers: { "cf-browser-session-id": "sess-1" } },
  );

describe("scrape", () => {
  it("возвращает цитаты и закрывает сессию", async () => {
    const { env, closeSession } = envWith(ok());
    const result = await scrape(env, "https://x.test");
    expect(result.count).toBe(1);
    expect(closeSession).toHaveBeenCalledWith("sess-1");
  });

  it("429 → временная ошибка", async () => {
    const { env } = envWith(new Response("{}", { status: 429 }));
    await expect(scrape(env, "https://x.test")).rejects.toMatchObject({ code: "browser_quota", retryable: true });
  });

  it("отсутствие .quote → понятная постоянная ошибка", async () => {
    const { env } = envWith(
      new Response(JSON.stringify({ errors: [{ message: "waitForSelector timeout" }] }), { status: 422 }),
    );
    await expect(scrape(env, "https://x.test")).rejects.toBeInstanceOf(ScrapeError);
  });
});