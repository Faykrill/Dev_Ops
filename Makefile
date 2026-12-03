API_CONFIG = wrangler.api.jsonc
WORKER_CONFIG = wrangler.consumer.jsonc
WEB_CONFIG = wrangler.web.jsonc

.PHONY: help install dev lint test deploy smoke logs clean migrate queues secrets

help:
	@echo "install dev lint test deploy smoke logs clean migrate queues secrets"

install:
	npm install

dev:
	node scripts/dev.mjs

lint:
	npm run lint
	npm run typecheck

test:
	npm test

migrate:
	node scripts/migrate.mjs

queues:
	node scripts/queues.mjs

secrets:
	npx wrangler secret put DATABASE_URL -c $(API_CONFIG)
	npx wrangler secret put INTERNAL_TOKEN -c $(API_CONFIG)
	npx wrangler secret put DATABASE_URL -c $(WORKER_CONFIG)
	npx wrangler secret put INTERNAL_TOKEN -c $(WORKER_CONFIG)

deploy: queues
	npx wrangler deploy -c $(API_CONFIG)
	npx wrangler deploy -c $(WORKER_CONFIG)
	npx vite build web
	npx wrangler deploy -c $(WEB_CONFIG)

smoke:
	node scripts/smoke.mjs

logs:
	node scripts/logs.mjs

clean:
	rm -rf node_modules web/dist .wrangler coverage

reap:
	node scripts/reap.mjs

chaos:
	node scripts/chaos.mjs