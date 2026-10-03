FROM node:22-alpine AS web-build

WORKDIR /web

ARG VITE_BASE_PATH
ARG PASSGEN_BASE_PATH

COPY web/package.json web/package-lock.json ./
RUN npm ci --omit=dev --prefer-offline --no-audit

COPY web ./
RUN VITE_BASE_PATH="${VITE_BASE_PATH:-$PASSGEN_BASE_PATH}" npm run build


FROM golang:1.27-alpine AS go-build

WORKDIR /build

ARG CGO_ENABLED=0

ENV CGO_ENABLED=${CGO_ENABLED} \
    GOCACHE=/root/.cache/go-build \
    GOMODCACHE=/go/pkg/mod

RUN apk add --no-cache ca-certificates tzdata

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY . .
COPY --from=web-build /web/dist ./web/dist

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go build \
    -trimpath \
    -ldflags="-s -w -extldflags '-static'" \
    -tags netgo,osusergo \
    -o /main \
    ./cmd/main


FROM gcr.io/distroless/static-debian12:nonroot AS release

WORKDIR /app

COPY --from=go-build /main /main
COPY --from=go-build /build/web/dist /app/web/dist

COPY --from=go-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=go-build /usr/share/zoneinfo /usr/share/zoneinfo

USER 65532:65532
ENV TZ=Europe/Moscow

ENTRYPOINT ["/main"]
