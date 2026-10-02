# Project documentation

Passgen is a security-sensitive self-hosted application. Read the threat model and deployment guide before putting an instance on the public Internet.

## Documents

- [Architecture](architecture.md) — process layout, vertical slices, data ownership, and client-side cryptography.
- [Security model](security.md) — cryptographic boundaries, authentication, HTTP controls, and security assumptions.
- [Threat model](threat-model.md) — protected assets, actors, attack paths, and accepted residual risk.
- [Configuration](configuration.md) — every environment variable, default, and production recommendation.
- [API](api.md) — HTTP endpoints, request contracts, authentication, and CSRF requirements.
- [Deployment](deployment.md) — Docker image, Compose, Nginx, TLS, upgrades, and first boot.
- [Development](development.md) — local setup, WebAssembly client build, tests, linting, and repository conventions.
- [Operations](operations.md) — logging, monitoring, backups, rotation, incident response, and data deletion.
- [Compliance report](spec-compliance-report.md) — implementation status against the original product specification.
- [Superpowers plan](superpowers/plans/2026-10-01-public-docs-deploy.md) — the implementation plan for the public documentation and deployment assets.

## Product invariants

These properties must remain true in future changes:

1. Plaintext service passwords are never persisted.
2. The backend does not receive the master password or browser-derived vault key.
3. A normal administrator cannot access another user's vault API or generate their passwords.
4. SQLite backups do not contain plaintext domains, account identifiers, rules, or generated passwords.
5. Every state-changing browser request is protected by same-origin and CSRF checks.
6. Production deployments use stable OPAQUE and TOTP encryption secrets outside the database.
7. No recovery flow is introduced without revisiting the threat model and user consent.
