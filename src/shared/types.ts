export type JobStatus = "queued" | "running" | "done" | "failed";

export interface JobError {
  code: string;
  message: string;
}

export interface Quote {
  text: string;
  author: string;
  tags: string[];
}

export interface JobRow {
  id: string;
  url: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  lease_expires_at: string | null;
  error: JobError | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface ResultRow {
  job_id: string;
  url: string;
  quotes: Quote[];
  quotes_count: number;
  engine: string;
  duration_ms: number;
  scraped_at: string;
}

export interface JobMessage {
  job_id: string;
  url: string;
}

/** Минимальный тип binding'а Browser Run: методы из официальной документации. */
export interface BrowserBinding {
  script(
    code: string,
    options?: { library?: string; timeout?: number; keepAlive?: number },
  ): Promise<Response>;
  closeSession(sessionId: string): Promise<void>;
}

export interface Env {
  DATABASE_URL: string;
  ALLOWED_ORIGINS?: string;
  INTERNAL_TOKEN?: string;
  MAX_ATTEMPTS?: string;
  LEASE_SECONDS?: string;
  SCRIPT_TIMEOUT_MS?: string;
  MAX_SCROLLS?: string;
  BROWSER_MODE?: string;
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
  JOBS: Queue<JobMessage>;
  BROWSER?: BrowserBinding;
}