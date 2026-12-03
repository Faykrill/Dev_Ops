import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { type ApiError, createJob, getResult, getStatus, type JobResult, type JobState } from "./api";

type Phase = "idle" | "submitting" | "queued" | "running" | "done" | "failed" | "error";

const POLL_MS = 2000;
const DEADLINE_MS = 180_000;

const LABELS: Record<Phase, string> = {
  idle: "готов к запуску",
  submitting: "отправляем задачу",
  queued: "в очереди",
  running: "скрапер работает",
  done: "готово",
  failed: "задача провалилась",
  error: "ошибка",
};

export default function App() {
  const [url, setUrl] = useState("https://quotes.toscrape.com/scroll");
  const [phase, setPhase] = useState<Phase>("idle");
  const [job, setJob] = useState<JobState | null>(null);
  const [result, setResult] = useState<JobResult | null>(null);
  const [problem, setProblem] = useState<{ code: string; message: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [showRaw, setShowRaw] = useState(false);

  const timer = useRef<number | null>(null);
  const startedAt = useRef(0);

  const busy = phase === "submitting" || phase === "queued" || phase === "running";

  const stopPolling = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => setElapsed(Math.round((Date.now() - startedAt.current) / 1000)), 500);
    return () => clearInterval(id);
  }, [busy]);

  async function poll(id: string): Promise<void> {
    if (Date.now() - startedAt.current > DEADLINE_MS) {
      setPhase("error");
      setProblem({ code: "timeout", message: "Общий таймаут ожидания истёк (3 минуты). Задача могла остаться в очереди." });
      return;
    }
    try {
      const state = await getStatus(id);
      setJob(state);
      if (state.status === "done") {
        setResult(await getResult(id));
        setPhase("done");
        return;
      }
      if (state.status === "failed") {
        setPhase("failed");
        setProblem(state.error ?? { code: "failed", message: "Задача завершилась ошибкой" });
        return;
      }
      setPhase(state.status);
      timer.current = window.setTimeout(() => void poll(id), POLL_MS);
    } catch (err) {
      const e = err as ApiError;
      setPhase("error");
      setProblem({ code: e.code, message: e.message });
    }
  }

  async function start(event?: FormEvent) {
    event?.preventDefault();
    stopPolling();
    setResult(null);
    setProblem(null);
    setJob(null);
    setElapsed(0);
    setPhase("submitting");
    startedAt.current = Date.now();
    try {
      const created = await createJob(url);
      setPhase("queued");
      await poll(created.job_id);
    } catch (err) {
      const e = err as ApiError;
      setPhase("error");
      setProblem({ code: e.code, message: e.message });
    }
  }

  return (
    <main className="page">
      <h1>Асинхронный скрапер</h1>
      <p className="hint">
        Задача уходит в очередь, воркер открывает страницу в облачном браузере, результат появляется сам —
        перезагружать страницу не нужно.
      </p>

      <form className="form" onSubmit={start}>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://quotes.toscrape.com/scroll"
          disabled={busy}
          aria-label="Адрес страницы"
        />
        <button type="submit" disabled={busy || url.trim().length === 0}>
          {busy ? "Работаем…" : "Запустить"}
        </button>
      </form>

      <section className={`status status--${phase}`}>
        <span className="badge">{LABELS[phase]}</span>
        {job && <span className="meta">job {job.job_id.slice(0, 8)} · попытка {job.attempts}</span>}
        {busy && <span className="meta">{elapsed} с</span>}
      </section>

      {problem && (
        <section className="panel panel--error">
          <strong>{problem.code}</strong>
          <p>{problem.message}</p>
          <button type="button" onClick={() => void start()}>Повторить запрос</button>
        </section>
      )}

      {result && (
        <section className="panel">
          <header className="result-head">
            <div>
              <strong>{result.count}</strong> цитат · {result.engine} · {(result.duration_ms / 1000).toFixed(1)} с
            </div>
            <button type="button" onClick={() => setShowRaw((v) => !v)}>
              {showRaw ? "Показать список" : "Показать JSON"}
            </button>
          </header>

          {showRaw ? (
            <pre className="raw">{JSON.stringify(result, null, 2)}</pre>
          ) : (
            <ol className="quotes">
              {result.quotes.map((q) => (
                <li key={`${q.author}-${q.text.slice(0, 50)}`}>
                  <p className="quote-text">{q.text}</p>
                  <p className="quote-author">{q.author}</p>
                  <div className="tags">
                    {q.tags.map((t) => (
                      <span key={t} className="tag">{t}</span>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </main>
  );
}