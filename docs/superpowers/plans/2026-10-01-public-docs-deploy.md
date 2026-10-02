# Public Documentation and Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish the open-source documentation and a production-ready Docker Compose/Nginx deployment layout for Passgen.

**Architecture:** Keep the existing two-listener Go runtime unchanged at the application boundary. Document the browser-owned cryptographic flow, owner-scoped encrypted vault API, and the Nginx-to-frontend-to-backend topology. Add only deployment files and the minimal image permission change needed for an unprivileged SQLite volume.

**Tech Stack:** Go 1.27.1, React/Vite, SQLite, Docker Compose, Nginx, Markdown.

**Spec:** `docs/superpowers/specs/2026-10-01-password-vault-design.md`

## Global Constraints

- Service passwords are generated in browser memory and are never persisted.
- SQLite stores opaque encrypted vault records and technical metadata only.
- OPAQUE and TOTP secrets are stable deployment secrets outside SQLite.
- Administrators cannot read or generate another user's vault.
- Production uses HTTPS, Secure cookies, exact public-origin CSRF checks, and no ephemeral secrets.
- `cmd/*` remains the composition root and business logic remains in vertical slices.

### Task 1: Documentation set

**Files:**
- Create: `README.md`
- Create: `README.ru.md`
- Create: `docs/README.md`
- Create: `docs/architecture.md`
- Create: `docs/security.md`
- Create: `docs/threat-model.md`
- Create: `docs/configuration.md`
- Create: `docs/api.md`
- Create: `docs/deployment.md`
- Create: `docs/development.md`
- Create: `docs/operations.md`

- [x] Write user-facing setup, security boundary, and no-recovery behavior.
- [x] Document architecture, API, configuration, threat model, operations, and development checks.
- [x] Cross-link the English and Russian entry points and deployment instructions.

### Task 2: Compose and Nginx deployment

**Files:**
- Create: `deploy/docker-compose.yml`
- Create: `deploy/.env.example`
- Create: `deploy/nginx.conf`
- Create: `deploy/nginx/certs/.gitkeep`
- Create: `deploy/README.md`
- Modify: `Dockerfile`

- [ ] Build the application image from the repository root.
- [ ] Persist SQLite in a named volume writable by UID/GID 65534.
- [ ] Publish only Nginx and keep both Go listeners on the private Compose network.
- [ ] Terminate TLS at Nginx and redirect HTTP to HTTPS.
- [ ] Describe first boot, certificates, secret generation, upgrades, and backups.

### Task 3: Verification and commit

**Files:**
- Modify: `.env.example`

- [ ] Validate Compose syntax and Nginx syntax where the local tools are available.
- [ ] Run `go test ./...`, `golangci-lint run --fix`, `golangci-lint run`, the frontend typecheck/build, and Docker build.
- [ ] Review `git diff` and `git status`.
- [ ] Commit all requested project changes with the configured Git author.
