.PHONY: help build build-backend build-frontend build-wasm clean run test test-integration test-web test-deploy check check-code check-image ci-tool-versions lint lint-fix fmt vet keygen docker-build docker-run

BINARY_NAME=passgen
BUILD_DIR=build
CMD_MAIN=./cmd/main
CMD_OPAQUE_KEYGEN=./cmd/opaque-keygen
CMD_OPAQUE_WASM=./cmd/opaque-wasm
WEB_DIR=web
WASM_OUTPUT=$(WEB_DIR)/public/opaque.wasm
WASM_EXEC=$(WEB_DIR)/public/wasm_exec.js
REVISION?=$(shell git rev-parse HEAD 2>/dev/null || printf unknown)

CI_GO_VERSION := $(shell awk '$$1 == "go" { print $$2; exit }' go.mod)
CI_NODE_VERSION := 22.22.2
CI_LINT_VERSION := v2.14.0
EVIDENCE_PLATFORM ?= linux/amd64

GOBASE=$(shell pwd)
GOBIN=$(GOBASE)/$(BUILD_DIR)
GOOS?=$(shell go env GOOS)
GOARCH?=$(shell go env GOARCH)

COLOR_RESET=\033[0m
COLOR_BOLD=\033[1m
COLOR_GREEN=\033[32m
COLOR_YELLOW=\033[33m
COLOR_BLUE=\033[34m

help:
	@echo "$(COLOR_BOLD)Passgen Makefile$(COLOR_RESET)"
	@echo ""
	@awk 'BEGIN {FS = ":.*##"; printf "Использование:\n  make $(COLOR_BLUE)<target>$(COLOR_RESET)\n"} /^[a-zA-Z_-]+:.*?##/ { printf "  $(COLOR_BLUE)%-20s$(COLOR_RESET) %s\n", $$1, $$2 } /^##@/ { printf "\n$(COLOR_BOLD)%s$(COLOR_RESET)\n", substr($$0, 5) } ' $(MAKEFILE_LIST)

build: build-frontend build-backend
	@echo "$(COLOR_GREEN)✓ Сборка завершена$(COLOR_RESET)"

build-backend:
	@echo "$(COLOR_YELLOW)Сборка backend...$(COLOR_RESET)"
	@mkdir -p $(BUILD_DIR)
	@CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -tags netgo,osusergo -o $(BUILD_DIR)/$(BINARY_NAME) $(CMD_MAIN)
	@echo "$(COLOR_GREEN)✓ Backend собран: $(BUILD_DIR)/$(BINARY_NAME)$(COLOR_RESET)"

build-frontend:
	@echo "$(COLOR_YELLOW)Сборка frontend...$(COLOR_RESET)"
	@cd $(WEB_DIR) && npm ci && PASSGEN_REQUIRE_WASM_SOURCE=1 npm run build
	@echo "$(COLOR_GREEN)✓ Frontend собран: $(WEB_DIR)/dist$(COLOR_RESET)"

build-wasm:
	@echo "$(COLOR_YELLOW)Сборка WASM...$(COLOR_RESET)"
	@CGO_ENABLED=0 GOOS=js GOARCH=wasm go build -trimpath -o $(WASM_OUTPUT) $(CMD_OPAQUE_WASM)
	@cp "$$(go env GOROOT)/lib/wasm/wasm_exec.js" $(WASM_EXEC)
	@echo "$(COLOR_GREEN)✓ WASM собран: $(WASM_OUTPUT)$(COLOR_RESET)"

clean:
	@echo "$(COLOR_YELLOW)Очистка...$(COLOR_RESET)"
	@rm -rf $(BUILD_DIR)
	@rm -rf $(WEB_DIR)/dist
	@rm -rf $(WEB_DIR)/node_modules
	@echo "$(COLOR_GREEN)✓ Очистка завершена$(COLOR_RESET)"

run:
	@echo "$(COLOR_YELLOW)Запуск в dev режиме...$(COLOR_RESET)"
	@go run $(CMD_MAIN)

test:
	@echo "$(COLOR_YELLOW)Проверки Go без дополнительных build tags...$(COLOR_RESET)"
	@go test -race ./...

test-integration:
	@echo "$(COLOR_YELLOW)Полный набор Go с тегом integration...$(COLOR_RESET)"
	@go test -race -tags=integration ./...

test-web:
	@cd $(WEB_DIR) && npm test && npm run typecheck && PASSGEN_REQUIRE_WASM_SOURCE=1 npm run build

test-deploy:
	@python3 -B -m unittest discover -s deploy/tests

test-coverage:
	@echo "$(COLOR_YELLOW)Запуск тестов с coverage...$(COLOR_RESET)"
	@go test -race -short -coverprofile=coverage.out ./...
	@go tool cover -html=coverage.out -o coverage.html
	@echo "$(COLOR_GREEN)✓ Coverage отчёт: coverage.html$(COLOR_RESET)"

lint:
	@echo "$(COLOR_YELLOW)Запуск линтера...$(COLOR_RESET)"
	@golangci-lint config verify
	@golangci-lint run

lint-fix:
	@echo "$(COLOR_YELLOW)Запуск линтера с автофиксом...$(COLOR_RESET)"
	@golangci-lint run --fix

fmt:
	@echo "$(COLOR_YELLOW)Форматирование кода...$(COLOR_RESET)"
	@gofmt -s -w .
	@echo "$(COLOR_GREEN)✓ Код отформатирован$(COLOR_RESET)"

vet:
	@echo "$(COLOR_YELLOW)Запуск go vet...$(COLOR_RESET)"
	@go vet ./...

check: ## Все проверки CI, включая smoke точного образа для / и /passgen
	@$(MAKE) check-code
	@$(MAKE) check-image
	@echo "$(COLOR_GREEN)✓ Все проверки пройдены$(COLOR_RESET)"

ci-tool-versions: ## Точные версии инструментов для check-code
	@printf 'go=%s\nnode=%s\ngolangci-lint=%s\n' '$(CI_GO_VERSION)' '$(CI_NODE_VERSION)' '$(CI_LINT_VERSION)'

check-code: ## Go lint/race/integration/vet, npm ci, веб и deployment-тесты
	@set -eu; \
	go_version=$$(GOTOOLCHAIN=local go env GOVERSION); \
	node_version=$$(node --version); \
	lint_version=$$(golangci-lint version --short); \
	if [ "$$go_version" != 'go$(CI_GO_VERSION)' ] || [ "$$node_version" != 'v$(CI_NODE_VERSION)' ] || \
	   [ "v$$lint_version" != '$(CI_LINT_VERSION)' ]; then \
		printf 'CI requires Go %s, Node %s, golangci-lint %s; found %s, %s, %s\n' \
			'$(CI_GO_VERSION)' '$(CI_NODE_VERSION)' '$(CI_LINT_VERSION)' "$$go_version" "$$node_version" "$$lint_version" >&2; \
		exit 1; \
	fi
	@cd $(WEB_DIR) && npm ci --ignore-scripts --no-audit && npm audit --audit-level=high
	@GOTOOLCHAIN=local $(MAKE) lint test test-integration test-web test-deploy vet

check-image: export EVIDENCE_PLATFORM := $(EVIDENCE_PLATFORM)
check-image: ## Локальный OCI smoke для обеих точек монтирования; без публикации
	@set -eu; \
	if [ -n "$${EVIDENCE_CONTEXT:-}" ]; then \
		set -- --worktree-context "$$EVIDENCE_CONTEXT"; \
	else \
		status=$$(git status --porcelain --untracked-files=normal); \
		if [ -n "$$status" ]; then \
			printf '%s\n' 'Image check requires a clean checkout or EVIDENCE_CONTEXT=/path/to/reviewed-context.tar' >&2; \
			exit 1; \
		fi; \
		revision=$$(git rev-parse --verify HEAD); \
		set -- --revision "$$revision"; \
	fi; \
	dir=$${EVIDENCE_DIR:-}; \
	if [ -z "$$dir" ]; then dir=$$(mktemp -d "$${TMPDIR:-/tmp}/passgen-evidence.XXXXXXXX"); fi; \
	printf 'OCI evidence: %s\n' "$$dir"; \
	python3 -B deploy/tools/image_evidence.py build "$$dir/root" --platform "$$EVIDENCE_PLATFORM" --prefix '' "$$@"; \
	python3 -B deploy/tools/image_evidence.py build "$$dir/subpath" --platform "$$EVIDENCE_PLATFORM" --prefix /passgen "$$@"

keygen:
	@echo "$(COLOR_YELLOW)Генерация OPAQUE server material...$(COLOR_RESET)"
	@go run $(CMD_OPAQUE_KEYGEN)

docker-build:
	@echo "$(COLOR_YELLOW)Сборка Docker образа...$(COLOR_RESET)"
	@docker build --build-arg PASSGEN_REVISION="$(REVISION)" -t $(BINARY_NAME):local .
	@echo "$(COLOR_GREEN)✓ Docker образ собран: $(BINARY_NAME):local$(COLOR_RESET)"

docker-run:
	@echo "$(COLOR_YELLOW)Запуск Docker контейнера...$(COLOR_RESET)"
	@docker run --rm -p 127.0.0.1:8080:8080 --env-file .env \
		-e PASSGEN_FRONTEND_ADDR=0.0.0.0:8080 -e PASSGEN_BACKEND_ADDR=127.0.0.1:8090 \
		-e PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090 \
		-e PASSGEN_DATABASE_PATH=/var/lib/passgen/passgen.db \
		--mount type=volume,source=passgen_standalone_data,target=/var/lib/passgen $(BINARY_NAME):local
