.PHONY: help build build-backend build-frontend build-wasm clean run test test-integration lint lint-fix fmt vet keygen docker-build docker-run

BINARY_NAME=passgen
BUILD_DIR=build
CMD_MAIN=./cmd/main
CMD_OPAQUE_KEYGEN=./cmd/opaque-keygen
CMD_OPAQUE_WASM=./cmd/opaque-wasm
WEB_DIR=web
WASM_OUTPUT=$(WEB_DIR)/public/opaque.wasm
WASM_EXEC=$(WEB_DIR)/public/wasm_exec.js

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
	@cd $(WEB_DIR) && npm ci && npm run build
	@echo "$(COLOR_GREEN)✓ Frontend собран: $(WEB_DIR)/dist$(COLOR_RESET)"

build-wasm:
	@echo "$(COLOR_YELLOW)Сборка WASM...$(COLOR_RESET)"
	@GOOS=js GOARCH=wasm go build -o $(WASM_OUTPUT) $(CMD_OPAQUE_WASM)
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
	@echo "$(COLOR_YELLOW)Запуск unit тестов...$(COLOR_RESET)"
	@go test -race -short ./...

test-integration:
	@echo "$(COLOR_YELLOW)Запуск интеграционных тестов...$(COLOR_RESET)"
	@go test -race -tags=integration ./...

test-coverage:
	@echo "$(COLOR_YELLOW)Запуск тестов с coverage...$(COLOR_RESET)"
	@go test -race -short -coverprofile=coverage.out ./...
	@go tool cover -html=coverage.out -o coverage.html
	@echo "$(COLOR_GREEN)✓ Coverage отчёт: coverage.html$(COLOR_RESET)"

lint:
	@echo "$(COLOR_YELLOW)Запуск линтера...$(COLOR_RESET)"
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

check: lint test
	@echo "$(COLOR_GREEN)✓ Все проверки пройдены$(COLOR_RESET)"

keygen:
	@echo "$(COLOR_YELLOW)Генерация OPAQUE server material...$(COLOR_RESET)"
	@go run $(CMD_OPAQUE_KEYGEN)

docker-build:
	@echo "$(COLOR_YELLOW)Сборка Docker образа...$(COLOR_RESET)"
	@docker build -t $(BINARY_NAME):local .
	@echo "$(COLOR_GREEN)✓ Docker образ собран: $(BINARY_NAME):local$(COLOR_RESET)"

docker-run:
	@echo "$(COLOR_YELLOW)Запуск Docker контейнера...$(COLOR_RESET)"
	@docker run --rm -p 8080:8080 -p 8090:8090 --env-file .env $(BINARY_NAME):local
