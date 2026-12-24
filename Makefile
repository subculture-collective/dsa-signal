SHELL := /usr/bin/env bash
PNPM := npm exec --yes --package=pnpm@10.33.0 -- pnpm
.DEFAULT_GOAL := help
SUITE_DIR := secrets/suite
# A folder with chat.env and policy.jws from a membership service; see docs/runbooks/matrix-local.md.
SUITE_ISSUER ?=
FOUNDATION_CA ?= $(or $(XDG_STATE_HOME),$(HOME)/.local/state)/dsa-slate/local-ca.crt
SUITE := SUITE_FOUNDATION_CA='$(CURDIR)/$(SUITE_DIR)/foundation-ca.crt' docker compose -p dsa-signal-suite --env-file deploy/locks/images.env --env-file $(SUITE_DIR)/suite.env $(if $(SUITE_ISSUER),--env-file '$(SUITE_ISSUER)/chat.env') -f deploy/local/compose.yaml -f deploy/local/suite.compose.yaml --profile full

.PHONY: help deps verify fmt lint test security-contract matrix-policy matrix-negative matrix-oauth-browser task9-local g2-encrypted-direct-chat build api-image web-image compose-config suite-up suite-test suite-down staging-up open-pilot-check

help:
	@awk 'BEGIN {FS = ":.*##"; printf "Commands:\n"} /^[a-zA-Z0-9_-]+:.*##/ {printf "  %-18s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

deps:
	$(PNPM) install --frozen-lockfile

verify: deps fmt lint test task9-local build api-image web-image compose-config matrix-policy open-pilot-check ## Run all checks

fmt:
	$(PNPM) run format

lint:
	$(PNPM) run lint

test:
	$(PNPM) run test

security-contract:
	$(PNPM) run security-contract

matrix-policy:
	$(PNPM) run matrix-policy

matrix-negative: ## Run the expensive live Matrix negative topology rehearsal
	$(PNPM) run matrix-negative

matrix-oauth-browser: ## Run the fixture-backed Task 8 browser gate
	$(PNPM) run matrix-oauth-browser

task9-local: ## Run local Task 9 evidence contract checks
	@node scripts/test-task9-local.mjs

g2-encrypted-direct-chat: ## Run external G2 prerequisite gate
	@node scripts/test-g2-encrypted-direct-chat.mjs

build: security-contract
	$(PNPM) run build

api-image: build
	docker build --build-arg "NODE_IMAGE=$$(node scripts/read-image-lock.mjs NODE_IMAGE)" --build-arg BUILD_MARKER=local-verify --tag dsa-signal-api-verify:local --file backend/Dockerfile .
	docker run --rm --entrypoint node dsa-signal-api-verify:local -e "if (process.getuid() !== 1000 || process.getgid() !== 1000) process.exit(1)"
	test "$$(docker image inspect --format '{{ index .Config.Labels "org.dsa-signal.build-marker" }}' dsa-signal-api-verify:local)" = local-verify
	docker image rm dsa-signal-api-verify:local

web-image: build ## Build and smoke-check the locked web image
	docker build --build-arg "NODE_IMAGE=$$(node scripts/read-image-lock.mjs NODE_IMAGE)" --build-arg "NGINX_IMAGE=$$(node scripts/read-image-lock.mjs NGINX_IMAGE)" --build-arg BUILD_MARKER=local-verify --build-arg VITE_BUILD_MARKER=local-verify --tag dsa-signal-web-verify:local --file web/Dockerfile .
	test "$$(docker image inspect --format '{{ index .Config.Labels "org.dsa-signal.build-marker" }}' dsa-signal-web-verify:local)" = local-verify
	docker run --rm --network none --entrypoint nginx dsa-signal-web-verify:local -t
	bash scripts/check-web-log.sh dsa-signal-web-verify:local
	docker image rm dsa-signal-web-verify:local

compose-config:
	docker compose --env-file deploy/locks/images.env --env-file .env.example config --quiet
	SUITE_FOUNDATION_CA=/dev/null docker compose --env-file deploy/locks/images.env --env-file deploy/local/policy.env -f deploy/local/compose.yaml -f deploy/local/suite.compose.yaml --profile full config --quiet
	docker compose --env-file deploy/locks/images.env --env-file deploy/local/policy.env --env-file deploy/staging/.env.example -f deploy/local/compose.yaml -f deploy/staging/compose.yaml --profile full config --quiet

$(SUITE_DIR)/suite.env:
	@node scripts/generate-suite-environment.mjs $(SUITE_DIR)

suite-up: ## Serve sign-in at https://chat.localhost:8443 against the local Foundation
	@test -f '$(FOUNDATION_CA)' || { echo "Missing $(FOUNDATION_CA): run make suite-up in dsa-proto first" >&2; exit 1; }
	@docker network inspect slate-suite >/dev/null 2>&1 || { echo "Missing Docker network slate-suite: run make suite-up in dsa-proto first" >&2; exit 1; }
	@$(MAKE) --no-print-directory $(SUITE_DIR)/suite.env
	@install -m 0444 '$(FOUNDATION_CA)' $(SUITE_DIR)/foundation-ca.crt
	$(SUITE) up -d --build --wait --force-recreate api web gateway
	@test -z '$(SUITE_ISSUER)' || $(SUITE) run --rm -T --no-deps -v '$(SUITE_ISSUER)/policy.jws:/run/policy.jws:ro' api sh /usr/local/bin/local-api-entrypoint.sh refresh-policy /run/policy.jws
	@echo "Sign in at https://chat.localhost:8443 as registry.test"

suite-test: ## Sign in through a browser against the running suite stack
	$(PNPM) --filter '*web' run test:suite

suite-down: ## Remove the suite containers, data and throwaway values
	@test ! -f $(SUITE_DIR)/suite.env || $(SUITE) down --volumes --remove-orphans
	rm -rf $(SUITE_DIR)

staging-up: ## Build and start staging from deploy/staging/.env; see docs/runbooks/staging.md
	@test -f secrets/staging/suite.env || node scripts/generate-suite-environment.mjs secrets/staging
	deploy/staging/compose.sh up -d --build --wait
	deploy/staging/compose.sh ps --format 'table {{.Service}}\t{{.Status}}'

open-pilot-check:
	@test -f .gitea/ISSUE_TEMPLATE/open-pilot-task.yaml
	@grep -q 'Test Command' .gitea/ISSUE_TEMPLATE/open-pilot-task.yaml
