import type { Env, Quote } from "./types";

export class ScrapeError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryable = false,
  ) {
    super(message);
  }
}

export interface ScrapeResult {
  url: string;
  quotes: Quote[];
  count: number;
  scrolls: number;
  engine: string;
  durationMs: number;
}

/** Порт твоего Python-скрапера: тот же скролл, те же селекторы. */
export function buildScript(url: string, maxScrolls: number): string {
  return `async ({ page }) => {
  const target = ${JSON.stringify(url)};
  await page.goto(target, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForSelector(".quote", { timeout: 20000 });

  let previous = -1, stable = 0, scrolls = 0;
  while (scrolls < ${maxScrolls}) {
    const current = await page.locator(".quote").count();
    if (current === previous) { stable += 1; if (stable >= 2) break; } else { stable = 0; }
    previous = current;
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    scrolls += 1;
    await page.waitForTimeout(700);
  }

  const quotes = await page.$$eval(".quote", els => els.map(el => ({
    text: el.querySelector(".text")?.innerText ?? "",
    author: el.querySelector(".author")?.innerText ?? "",
    tags: Array.from(el.querySelectorAll(".tag")).map(t => t.innerText)
  })));

  return { url: page.url(), scrolls, quotes };
}`;
}

function classify(message: string): ScrapeError {
  const low = message.toLowerCase();
  if (low.includes("err_name_not_resolved") || low.includes("err_connection") || low.includes("err_address")) {
    return new ScrapeError("unreachable", `Адрес недоступен: ${message}`);
  }
  if (low.includes("waitforselector")) {
    return new ScrapeError("no_quotes", "На странице нет элементов .quote — это не лента цитат");
  }
  if (low.includes("timeout")) {
    return new ScrapeError("timeout", "Страница не успела загрузиться", true);
  }
  return new ScrapeError("scrape_failed", message || "Скрапер завершился с ошибкой");
}

function cfMessage(payload: unknown, fallback: string): string {
  const errors = (payload as { errors?: Array<{ message?: string }> })?.errors;
  return errors?.map((e) => e.message).join("; ") || fallback.slice(0, 300);
}

export async function scrape(env: Env, url: string): Promise<ScrapeResult> {
  const started = Date.now();
  const code = buildScript(url, Number(env.MAX_SCROLLS ?? 40));
  const timeout = Number(env.SCRIPT_TIMEOUT_MS ?? 120000);
  const useBinding = env.BROWSER && env.BROWSER_MODE !== "rest";

  let response: Response;
  let sessionId: string | null = null;
  let payload: { success?: boolean; result?: { url?: string; scrolls?: number; quotes?: Quote[] } };

  try {
    if (useBinding) {
      response = await env.BROWSER!.script(code, { library: "playwright", timeout, keepAlive: 60000 });
    } else {
      if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) {
        throw new ScrapeError("misconfigured", "Не заданы CF_ACCOUNT_ID / CF_API_TOKEN");
      }
      response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/browser-run/script?keep_alive=60000`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ code, library: "playwright", timeout }),
        },
      );
    }

    sessionId = response.headers.get("cf-browser-session-id");

    if (response.status === 429) {
      throw new ScrapeError("browser_quota", "Cloudflare ограничил браузерные сессии, повторим автоматически", true);
    }
    if ([500, 502, 503].includes(response.status)) {
      throw new ScrapeError("browser_unavailable", "Браузерный сервис временно недоступен", true);
    }
    if (response.status === 408) {
      throw new ScrapeError("timeout", "Скрапер не уложился в лимит времени", true);
    }

    const text = await response.text();
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ScrapeError("browser_error", text.slice(0, 300), true);
    }

    if (!response.ok || payload.success === false) {
      throw classify(cfMessage(payload, text));
    }
  } finally {
    // Сессию закрываем всегда: иначе она ест дневную квоту браузера.
    if (sessionId) {
      try {
        if (useBinding) {
          await env.BROWSER!.closeSession(sessionId);
        } else {
          await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/browser-run/devtools/browser/${sessionId}`,
            { method: "DELETE", headers: { Authorization: `Bearer ${env.CF_API_TOKEN}` } },
          );
        }
      } catch {
        /* закрытие не должно ронять задачу */
      }
    }
  }

  const result = payload!.result ?? {};
  const quotes = result.quotes ?? [];
  if (quotes.length === 0) {
    throw new ScrapeError("no_quotes", "На странице не найдено ни одной цитаты (.quote)");
  }

  return {
    url: result.url ?? url,
    quotes,
    count: quotes.length,
    scrolls: result.scrolls ?? 0,
    engine: useBinding ? "browser-run-binding" : "browser-run-rest",
    durationMs: Date.now() - started,
  };
}