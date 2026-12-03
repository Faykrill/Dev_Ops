create table if not exists jobs (
    id               uuid primary key,
    url              text        not null,
    status           text        not null default 'queued'
                     check (status in ('queued', 'running', 'done', 'failed')),
    attempts         integer     not null default 0,
    max_attempts     integer     not null default 4,
    lease_expires_at timestamptz,
    error            jsonb,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now(),
    started_at       timestamptz,
    finished_at      timestamptz
);

create index if not exists jobs_lease_idx on jobs (status, lease_expires_at);

create table if not exists results (
    job_id       uuid primary key references jobs (id) on delete cascade,
    url          text        not null,
    quotes       jsonb       not null,
    quotes_count integer     not null,
    engine       text        not null,
    duration_ms  integer     not null,
    scraped_at   timestamptz not null default now()
);