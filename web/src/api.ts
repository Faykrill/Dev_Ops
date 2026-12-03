export interface Quote {
  text: string;
  author: string;
  tags: string[];
}

export interface JobState {
  job_id: string;
  url: string;
  status: "queued" | "running" | "done" | "failed";
  attempts: number;
  error: { code: string; message: string } | null;
}

export interface JobResult {
  job_id: string;
  url: string;
  count: number;
  engine: string;
  duration_ms: number;
  scraped_at: string;
  quotes: Quote[];
}

const BASE = (import.meta.env.VITE_API_URL ?? "/api").replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiError("network", "Не удалось связаться с API. Проверь соединение.");
  }

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError("bad_response", `API вернул не JSON (HTTP ${response.status})`, response.status);
  }

  if (!response.ok) {
    throw new ApiError(
      data?.error?.code ?? `http_${response.status}`,
      data?.error?.message ?? `API вернул HTTP ${response.status}`,
      response.status,
    );
  }
  return data as T;
}

export const createJob = (url: string) =>
  call<{ job_id: string; status: string }>("/jobs", { method: "POST", body: JSON.stringify({ url }) });

export const getStatus = (id: string) => call<JobState>(`/jobs/${id}`);

export const getResult = (id: string) => call<JobResult>(`/jobs/${id}/result`);