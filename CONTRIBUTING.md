# Contributing to DiffGuard

Thank you for your interest in contributing to DiffGuard!

> Looking to use DiffGuard on your repositories? You do not need to clone this repository — open the hosted application at [https://diffguard.oussamagrimida1970.workers.dev](https://diffguard.oussamagrimida1970.workers.dev).

---

## Local Development

### Prerequisites
- [Bun](https://bun.sh/)
- Node.js (used by Vite and Wrangler tooling)

### Setup

1. Fork the repository and create a branch from `main`.
2. Install dependencies, copy `.dev.vars.example` to `.dev.vars`, and apply local D1 migrations:
   ```sh
   bun install
   cp .dev.vars.example .dev.vars
   bunx wrangler d1 migrations apply diffguard --local
   bun run dev
   ```
3. Automated tests use an in-memory SQLite database, deterministic rate-limit mocks, and mocked GitHub APIs, so they run without external credentials:
   ```sh
   bun run typecheck
   bun run test
   bun run build
   ```

### Optional Local GitHub Credentials (`.dev.vars`)

- **GitHub OAuth App:** Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with callback URL `http://127.0.0.1:5173/api/v1/auth/github/callback`.
- **GitHub App:** Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` (single quoted line with `\n` escapes), and `GITHUB_WEBHOOK_SECRET` with permissions `Metadata: read-only` and `Actions: read-only`, subscribed to `Installation`, `Installation repositories`, and `Workflow run`.
- **Action Credential Encryption Key:** Set `ACTION_RESULT_TOKEN` to a long random string (master key for AES-256-GCM storage of repository Action credentials).
- Restart `bun run dev` after editing `.dev.vars`.

---

## Self-Hosting (Maintainers)

1. Create a Cloudflare D1 database (`bunx wrangler d1 create diffguard`), update `wrangler.jsonc` with your `database_id` and non-colliding `ratelimits` `namespace_id` values, and apply migrations (`bunx wrangler d1 migrations apply diffguard --remote`).
2. Configure Worker secrets via `bunx wrangler secret put <NAME>`: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_OAUTH_REDIRECT_URI`, `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `ACTION_RESULT_TOKEN`.
3. Build and deploy: `bun run build && bunx wrangler deploy`.

---

## Pull Request Guidelines

- **Keep changes focused:** Preserve existing security controls, workspace isolation, and parameterized D1 queries.
- **Add tests:** Include regression tests in `tests/` for bug fixes, API routes, authorization rules, or UI states.
- **Never commit secrets:** Do not commit `.dev.vars`, `.env`, private keys, or real tokens.
- **Pin GitHub Actions:** Any third-party GitHub Action in `.github/workflows/` must be pinned to a full 40-character commit SHA.
- **Follow Code of Conduct:** Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
