# ЛР4 · Асинхронный облачный скрапер

Пользователь отправляет URL через веб-интерфейс, API ставит задачу в очередь, отдельный
воркер открывает страницу в облачном headless-браузере и складывает результат в Postgres.
Фронтенд опрашивает API и показывает результат без перезагрузки страницы.

**Публичные адреса**

| Сервис | URL |
|---|---|
| Frontend | https://l4-web.faykrill.workers.dev |
| API | https://l4-api.faykrill.workers.dev |
| Worker (health) | https://l4-worker.faykrill.workers.dev/health |

Ветка: `feat/cloud-async-service`. Выбор платформ и сравнение тарифов — [ADR 0001](docs/adr/0001-cloud-platform.md).
Сценарий демонстрации — [docs/defense.md](docs/defense.md).

## Архитектура

```mermaid
flowchart LR
  U[Браузер] -->|HTTPS| W[l4-web<br/>Worker + Static Assets<br/>React]
  W -->|POST /jobs| A[l4-api<br/>Worker]
  W -->|GET /jobs/id каждые 2 с| A
  W -->|GET /jobs/id/result| A
  A -->|send| Q[(Queues<br/>scrape-jobs)]
  Q -->|push| C[l4-worker<br/>queue consumer]
  Q -.->|после 3 неудач| D[(scrape-jobs-dlq)]
  C -->|env.BROWSER.script| B[Browser Run<br/>headless Chromium]
  A --> N[(Neon Postgres<br/>jobs, results)]
  C --> N
  R[cron */15 min] --> C
  C -->|истёкший lease → requeue| Q
```

| Компонент | Роль | Чего не делает |
|---|---|---|
| `l4-web` | раздаёт собранный React | не знает про базу и очередь |
| `l4-api` | валидация, создание задачи, постановка в очередь, статусы | не запускает скрапер |
| `l4-worker` | обработка очереди, браузер, запись результата | не отдаёт публичное API |
| Cloudflare Queues | доставка, ретраи, DLQ | — |
| Neon Postgres | статусы и результаты | — |
| Browser Run | headless Chromium по вызову | — |

API и воркер — два независимых деплоя со своими URL, версиями и логами.

## Требования

* Node.js ≥ 22.12
* `make` (Windows: WSL, Git Bash или `winget install GnuWin32.Make`)
* Аккаунты Cloudflare, Neon. Все тарифы бесплатные, карта не требуется.
* Из РФ доступ к Cloudflare может требовать VPN — см. раздел «Доступность из РФ».

## Быстрый старт

```bash
cp .env.example .env        # заполнить DATABASE_URL, INTERNAL_TOKEN, адреса, токен CF
make install
make migrate                # таблицы jobs и results в Neon
make test && make lint
make deploy                 # очереди → api → воркер → сборка фронта → фронт
make secrets                # DATABASE_URL и INTERNAL_TOKEN в оба воркера
make smoke                  # сквозная проверка
```

## Цели Makefile

| Цель | Что делает |
|---|---|
| `install` | ставит зависимости |
| `dev` | локально оба воркера (`wrangler dev`) + Vite |
| `lint` | Biome + проверка типов бэка и фронта |
| `test` | юнит-тесты (vitest), сеть не нужна |
| `deploy` | очереди → API → воркер → сборка и выкатка фронта |
| `smoke` | сквозной прогон + негативный сценарий, exit ≠ 0 при ошибке |
| `logs` | живой tail логов обоих воркеров |
| `clean` | удаляет `node_modules`, `web/dist`, `.wrangler` |
| `migrate` | применяет SQL из `migrations/` |
| `queues` | создаёт очереди, если их нет (идемпотентно) |
| `secrets` | интерактивно кладёт секреты в оба воркера |
| `reap` | вручную запускает уборщик зависших задач |
| `chaos` | перезапуск воркера посреди задачи и проверка восстановления |
| `help` | список целей |

## API

| Метод | Ответ |
|---|---|
| `POST /jobs` `{"url":"https://…"}` | `202` + `job_id`, `status_url`, `result_url`; `422 invalid_url`; `503 queue_unavailable` |
| `GET /jobs/{id}` | `200`: `status`, `attempts`, `error`; `404 not_found` |
| `GET /jobs/{id}/result` | `200`: цитаты и метаданные; `409 not_ready`; `409 job_failed`; `404` |
| `GET /health` | живость сервиса |
| `POST /internal/reap` | уборщик, требует заголовок `x-internal-token` |

Скрапер внутри HTTP-запроса не запускается: API отвечает сразу после постановки в очередь.

## Модель данных и состояния

```sql
jobs(id uuid PK, url, status, attempts, max_attempts,
     lease_expires_at, error jsonb, created_at, updated_at, started_at, finished_at)

results(job_id uuid PK → jobs.id, url, quotes jsonb,
        quotes_count, engine, duration_ms, scraped_at)
```

```
queued ──claim──► running ──успех──► done
   ▲                 ├─ временная ошибка ──► queued (attempts + 1)
   │                 └─ постоянная ошибка / попытки кончились ──► failed
   └── reaper: lease истёк
```

## Надёжность

**Атомарный захват.** Один SQL-стейтмент переводит задачу в `running` и ставит lease на 240 с:

```sql
update jobs set status='running', attempts = attempts + 1,
       lease_expires_at = now() + make_interval(secs => 240)
 where id = $1 and status in ('queued','running')
   and (status = 'queued' or lease_expires_at < now())
returning *;
```

Строку получит ровно один исполнитель. Условие с истёкшим lease — это восстановление
после падения воркера.

**Идемпотентность, три рубежа:** воркер не трогает задачи в `done`/`failed`; захват не отдаёт
задачу с живым lease; `results.job_id` — PRIMARY KEY, вставка идёт через `on conflict do nothing`.
Повторная доставка одного `job_id` не создаёт разных результатов.

**Ошибки.** Временные (`browser_quota`, `browser_unavailable`, `timeout`, `internal`) возвращают
задачу в очередь, сообщение повторяется через 15 с. Постоянные (`unreachable`, `no_quotes`)
сразу дают `failed` с понятным кодом. Максимум 4 попытки. Провалившиеся сообщения уходят в DLQ
`scrape-jobs-dlq`.

**Уборщик.** Cron раз в 15 минут чинит `running` с истёкшим lease. Интервал не случайный:
Neon гасит compute через 5 минут простоя, и ежеминутный cron держал бы базу включённой
круглосуточно — 180 CU-часов в месяц против бесплатных 100. С интервалом 15 минут выходит ~60.

## Скрапер и браузер

Chromium не помещается в serverless-бандл, поэтому браузер живёт у Cloudflare. Воркер отправляет
JS-функцию в endpoint `/script`: перейти по адресу, дождаться `.quote`, скроллить, пока число
цитат растёт, собрать `text`, `author`, `tags`. Это дословный порт Python/Playwright-скрапера
из предыдущих работ.

Сессия браузера закрывается в `finally` всегда — иначе она расходует дневную квоту до idle-таймаута.
Таймаут скрипта 120 с, лимит новых сессий на Free — одна в 20 секунд (при превышении приходит 429,
и задача корректно повторяется).

## Конфигурация и секреты

| Где | Что лежит | В git |
|---|---|---|
| `vars` в `wrangler.*.jsonc` | origins, таймауты, лимиты, cron | да |
| Cloudflare Secrets | `DATABASE_URL`, `INTERNAL_TOKEN` | нет |
| `.env`, `.dev.vars` | локальные значения | нет |
| `.env.example` | шаблон без значений | да |

CORS настроен на точный allowlist origin (`ALLOWED_ORIGINS`), без `*`, с `Vary: Origin`.
URL валидируется: только http(s), запрет localhost и приватных диапазонов.

## Локальная разработка

```bash
make dev      # wrangler dev (api + воркер) и Vite
```

* Фронт: http://localhost:5173, запросы `/api/*` проксируются на `127.0.0.1:8787`.
* `.env.development` содержит `VITE_API_URL=/api`, чтобы dev смотрел в локальный API,
  а продакшен-сборка брала облачный адрес из `.env`.
* `.dev.vars` содержит секреты и `BROWSER_MODE=rest` — локальный browser-binding эмулятора
  не запускает настоящий Chromium, поэтому локально скрапер ходит в Cloudflare по REST.
* Ждать строку `Ready on http://127.0.0.1:8787` перед нажатием кнопки.
* Cron локально не срабатывает автоматически: `curl "http://127.0.0.1:8787/cdn-cgi/local/scheduled"`.

## Тесты и проверки

```bash
make test     # юнит-тесты: валидация URL, построение скрипта, классификация ошибок,
              # машина состояний, идемпотентность, контракт API и CORS
make lint     # Biome + tsc для бэкенда и фронтенда
make smoke    # живой сквозной прогон и негативный сценарий
make chaos    # отказ воркера и восстановление
```

## Бесплатные тарифы: бюджет

| Компонент | Квота | Расход на задачу |
|---|---|---|
| Browser Run | 10 мин/сутки, 3 сессии, 1 новая в 20 с | ~7 с → **узкое место, ~80 задач/день** |
| Queues | 10 000 операций/сутки, retention 24 ч | 3 операции |
| Workers | 100 000 запросов/сутки, 10 мс CPU | ~12 запросов |
| Neon | 100 CU-ч/мес, 1 ГБ на проект | ~10 запросов |
| Статика | запросы бесплатны и не лимитированы | — |

Что сломается первым: дневная квота браузера. Новые задачи получат `failed` с кодом
`browser_quota`, уже готовые результаты продолжат отдаваться. При исчерпании очереди
`POST /jobs` вернёт `503 queue_unavailable`. Денег не спишут: карты нет, тариф бесплатный.

## Диагностика

| Симптом | Причина и решение |
|---|---|
| `fetch failed`, `UND_ERR_CONNECT_TIMEOUT`, curl `connection reset` | доступ к Cloudflare из РФ режется провайдером. Проверить снаружи через check-host.net, работать через VPN |
| `500` на `POST /jobs` | не заданы секреты: `npx wrangler secret list -c wrangler.api.jsonc`, затем `make secrets` |
| `401` на `/internal/reap` | `INTERNAL_TOKEN` в `.env` и в секретах воркера не совпадают либо содержит не-ASCII символы |
| `429` от браузера | лимит сессий, задача повторится сама через 15 с |
| npm `ERESOLVE` | версии зафиксированы в `package.json`, не использовать `--force` |
| `esbuild`/`workerd` не работают | `npm install-scripts approve esbuild workerd` |
| Фронт в dev ходит в облако | нет `.env.development` либо Vite не перезапущен |

`npm audit` показывает high в `ws` через `miniflare → wrangler`. Это dev-эмулятор, в задеплоенный
воркер не попадает; `audit fix --force` откатил бы wrangler на 3.x и сломал конфигурацию.

Утилита проверки доступности платформ: `node scripts/netcheck.mjs`.

## Доступность из РФ

3 декабря 2026 `*.workers.dev` открывался из РФ напрямую. 18 декабря соединения к Cloudflare
стали обрываться на TLS и с домашнего интернета, и с мобильного, при корректном DNS.
Проверка через check-host.net подтвердила, что сервис отвечает из других стран: отказ был
на стороне провайдеров, а не в приложении. Данные и деплои не пострадали, доступ для
демонстрации — через VPN.

Запасной маршрут переезда (описан в ADR): фронт на GitHub Pages, API и воркер на
Supabase Edge Functions, очередь QStash, браузер Cloudflare по REST вызывается сервером
из-за границы. Перенос затрачивает только транспорт — `store.ts`, `scraper.ts`, `job.ts`
и SQL остаются без изменений.

## Структура репозитория

```
├── Makefile
├── .env.example
├── wrangler.api.jsonc / wrangler.consumer.jsonc / wrangler.web.jsonc
├── migrations/001_init.sql
├── src/
│   ├── api/index.ts            # три эндпоинта, CORS, постановка в очередь
│   ├── consumer/index.ts       # обработчик очереди, cron-уборщик
│   └── shared/                 # store (SQL), job (состояния), scraper, validate, http, types
├── web/                        # React + Vite
├── scripts/                    # migrate, smoke, chaos, reap, dev, logs, queues, netcheck
├── tests/                      # vitest
└── docs/                       # ADR 0001, defense.md
```