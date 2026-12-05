<div align="center">

**English** | [Русский](../ru/CONTRIBUTING.md)

</div>

# Contributing Guide

Thank you for considering contributing to Passgen! This guide will help you understand our development workflow and requirements.

## Development Setup

### Prerequisites

- Go 1.27.1 or newer
- Node.js 22.22.2+ (Node 22 LTS) or a newer supported LTS
- npm
- golangci-lint
- Docker (optional, for testing containerized builds)

### Local Environment

1. Clone the repository:
   ```bash
   git clone https://github.com/ra1phdd/passgen.git
   cd passgen
   ```

2. Copy environment configuration:
   ```bash
   cp .env.example .env
   ```

3. Generate secrets for local development:
   ```bash
   go run ./cmd/opaque-keygen
   openssl rand -hex 32
   ```

   Put these values in `.env` as `PASSGEN_OPAQUE_SERVER_MATERIAL` and `PASSGEN_TOTP_ENCRYPTION_KEY`.

4. Set up for local HTTP development:
   ```dotenv
   PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
   PASSGEN_COOKIE_SECURE=false
   PASSGEN_ALLOW_EPHEMERAL_SECRETS=false
   ```

5. Build and run:
   ```bash
   npm ci --prefix web
   npm run build --prefix web
   go run ./cmd/main
   ```

## Code Quality Requirements

### Test-Driven Development (TDD)

All features must follow TDD workflow:

1. Write a test that verifies the required behavior (test fails)
2. Implement minimal code to make the test pass
3. Refactor while keeping tests green

**Before submitting, run all tests:**

```bash
go test ./...
```

Unit tests must be fast and isolated. Use build tag `integration` for integration tests.

### Linter

**Required:** Run `golangci-lint` before committing:

```bash
golangci-lint run --fix
golangci-lint run
```

The `--fix` flag automatically corrects some issues. **Manually fix everything the linter cannot auto-fix.** Committing code with unresolved linter warnings is prohibited.

### Frontend Build

Verify the frontend builds successfully:

```bash
npm run build --prefix web
```

### Docker Build

Test the Docker build:

```bash
docker build --tag passgen:local .
```

## Architecture Principles

### Vertical Slices + Ports/Adapters

- `cmd/*` is the composition root; keep business logic in `internal/entities/*/service`
- Use cases live in entity services and do not depend on HTTP
- HTTP handlers validate input, authenticate, call services, and map errors

### SOLID Principles (adapted for Go)

See [CLAUDE.md](CLAUDE.md) for detailed SOLID guidelines.

**Key points:**
- Single Responsibility: each type/function has one reason to change
- Open/Closed: extend through interfaces, not modification
- Liskov Substitution: implementations must be interchangeable
- Interface Segregation: small, specific interfaces
- Dependency Inversion: business logic depends on abstractions, not concrete implementations

### Code Style

**DRY (Don't Repeat Yourself) - in moderation:**
- Extract common logic when it repeats in 3+ places
- Don't create abstractions "for the future"
- Avoid one-line wrapper functions without real benefit

**KISS (Keep It Simple):**
- Write code that's easy to read at first glance
- Avoid premature optimization and excessive abstraction
- Solve the current problem directly

**Occam's Razor:**
- Don't add new types, interfaces, layers without necessity
- Each new entity must solve a real problem, not a potential one
- Simple solution beats complex architecture

**Function Signatures:**
- If a function has more than 3 arguments, create a struct
- `context.Context` is always first, **not in the struct**

```go
// ❌ Bad
func process(ctx context.Context, a, b, c, d, e string) error

// ✅ Good
type ProcessParams struct {
    A, B, C, D, E string
}

func process(ctx context.Context, params ProcessParams) error
```

## Pull Request Process

1. **Create a feature branch:**
   ```bash
   git checkout -b feature/your-feature-name
   ```

2. **Make your changes following TDD:**
   - Write tests first
   - Implement the feature
   - Ensure all tests pass

3. **Run quality checks:**
   ```bash
   go test ./...
   golangci-lint run --fix
   golangci-lint run
   npm run build --prefix web
   ```

4. **Commit with clear messages:**
   ```bash
   git commit -m "Add feature X: description"
   ```

5. **Push and create PR:**
   ```bash
   git push origin feature/your-feature-name
   ```

6. **PR requirements:**
   - Clear description of what changed and why
   - All tests passing
   - No linter warnings
   - Documentation updated if needed

## Error Handling

- Always explicitly handle errors; never ignore returned `error`
- Use `fmt.Errorf` with `%w` for wrapping errors with context
- Log errors at system boundaries (HTTP handlers, gRPC)
- Never return internal implementation details in external errors

## Documentation

- Comment starts with the entity name: `// Service handles media operations.`
- Document complex algorithms and non-obvious decisions inline
- Update relevant documentation in `docs/` when changing behavior

## Questions?

If you have questions about contributing, please:
- Check existing documentation in `docs/`
- Review [CLAUDE.md](CLAUDE.md) for detailed development guidelines
- Open a discussion issue

Thank you for contributing to Passgen!
