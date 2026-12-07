FROM golang:1.27.1-alpine@sha256:8a5910f31396cd4d89662f56c68b3ae31d374308270a1c3bd96672ee5ed43414 AS go-build

WORKDIR /build

ARG CGO_ENABLED=0

ENV CGO_ENABLED=${CGO_ENABLED} \
    GOCACHE=/root/.cache/go-build \
    GOMODCACHE=/go/pkg/mod

RUN apk add --no-cache ca-certificates tzdata

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY cmd ./cmd
COPY internal ./internal

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go build \
    -trimpath \
    -ldflags="-s -w -extldflags '-static'" \
    -tags netgo,osusergo \
    -o /main \
    ./cmd/main


RUN mkdir -p /volume/passgen && touch /volume/passgen/.keep

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    mkdir -p /opaque && \
    GOOS=js GOARCH=wasm go build -trimpath -o /opaque/opaque.wasm ./cmd/opaque-wasm && \
    cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" /opaque/wasm_exec.js

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS web-build

WORKDIR /web

ARG VITE_BASE_PATH
ARG PASSGEN_BASE_PATH
ARG PASSGEN_REVISION=unknown

COPY web/package.json web/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit

COPY web/index.html web/vite.config.ts web/tsconfig.json ./
COPY web/public ./public
COPY web/src ./src
COPY --from=go-build /opaque/ ./public/
RUN VITE_COMMIT_SHA="$PASSGEN_REVISION" VITE_BASE_PATH="${VITE_BASE_PATH:-$PASSGEN_BASE_PATH}" npm run build

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS release

WORKDIR /app

ARG PASSGEN_REVISION=unknown
LABEL org.opencontainers.image.revision=$PASSGEN_REVISION

COPY --from=go-build /main /main
COPY --from=web-build /web/dist /app/web/dist

COPY --from=go-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=go-build /usr/share/zoneinfo /usr/share/zoneinfo
# Seed new named volumes via Docker's default copy-up; existing data is not changed.
COPY --from=go-build --chown=65532:65532 /volume/passgen /var/lib/passgen/

USER 65532:65532
ENV TZ=Europe/Moscow

ENTRYPOINT ["/main"]
