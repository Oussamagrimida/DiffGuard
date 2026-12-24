# DiffGuard architecture notes

Status: milestone 3A plus finalized Phase 2 and Phase 3 (GitHub sign-in,
sessions, personal workspace, workspace authorization, auth security hardening,
GitHub App installation, repository synchronization, webhook foundation,
repository-scoped Action credentials, secure review-result ingestion,
workflow-run reconciliation, Auto-Fix lifecycle reporting and separate
independent verification evidence). These notes record the prepared template,
the smallest safe adaptation to the DiffGuard Technical Specification v1.0 and
the current implementation state.

## Template audit (before changes)

| Area | Template had | Specification names | Adaptation |
| --- | --- | --- | --- |
| Frontend | Vite 8 + React 19 single-page app, TypeScript, Tailwind 4, `motion`, `lucide-react` | Next.js App Router | Keep Vite + React. Add a small route switch in `src/App.tsx`. Next.js would replace the template. |
| Backend | Hono on Cloudflare Workers, bundled by `@cloudflare/vite-plugin` | FastAPI | Keep Hono on Workers. Same `/api/v1` prefix and JSON conventions. FastAPI would add a second runtime and a second deploy. |
| Database | None | PostgreSQL, SQLAlchemy, Alembic | Schema in `migrations/0001_initial_schema.sql`, written for Cloudflare D1 (SQLite). Binding `DB` is in `wrangler.jsonc`. |
| Background jobs | None | Redis + worker | Not built. Cloudflare Queues or a Worker cron can replace Redis on this host. Decide in a later milestone. |
| Auth | Demo-only email forms and a demo GitHub button | GitHub OAuth + sessions + GitHub App | Milestone 2: real GitHub OAuth sign-in, hashed server sessions, personal workspace. Milestone 3A: GitHub App installation, repository sync and webhooks. |
| GitHub integration | None | GitHub App + Actions | Milestone 3A: App installation and repository metadata. Phase 2: authenticated Action result ingestion and dashboard reviews. |
| AI execution | None | Existing GitHub Action | Unchanged engine. Runs in the customer's GitHub Actions; Phase 2 adds optional result reporting. |
| Config | `wrangler.jsonc`, Vite config, no env file | Env handling | `.dev.vars.example` lists GitHub OAuth values for local work and reserved secret names. |
| Tests | `bun test tests` for API input checks | Tests for new backend work | Auth, session and workspace authorization tests run against an in-memory D1-compatible test database. |

The layout stays flat (`src/`, `tests/`, `scripts/`, `migrations/`, `docs/`)
instead of the target monorepo (`apps/web`, `apps/api`, ...). The template has
one Worker and one static site; a monorepo split adds build steps but no
isolation yet.

## Routing

`src/App.tsx` reads `window.location.pathname`:

- Public: `/`, `/features`, `/how-it-works`, `/pricing`, `/docs`
- Auth: `/signup`, `/login` (`/signin` stays as an alias)
- Dashboard layout: `/dashboard` and `/dashboard/<section>`

Unknown paths serve the landing page (single-page fallback). Links use plain
`<a href>` and load the page again.

## GitHub sign-in (OAuth)

GitHub OAuth sign-in and GitHub App installation are two separate stages.
Only sign-in is implemented here.

1. The login and sign-up pages link to `GET /api/v1/auth/github/start`.
2. The Worker applies the per-client rate limit, then creates a random state
   and a random browser-binding value. D1 stores only the SHA-256 hash of each
   in `oauth_states` with a 10 minute expiry. The raw binding value goes in
   the HttpOnly cookie `dg_oauth_bind` (`SameSite=Lax`,
   `Path=/api/v1/auth/github`, 10 minute `Max-Age`, `Secure` on HTTPS). The
   Worker redirects to `https://github.com/login/oauth/authorize` with scope
   `read:user user:email`.
3. GitHub redirects back to `GET /api/v1/auth/github/callback`.
4. The Worker applies the callback rate limit and deletes the state row on
   first presentation (single use). It rejects a missing, expired, unknown or
   already-used state, or a missing or mismatched `dg_oauth_bind` cookie (hash
   compared in constant time). It then exchanges the code with
   `POST https://github.com/login/oauth/access_token`. The client secret goes
   only in that server-to-GitHub request body.
5. The Worker reads `GET https://api.github.com/user` (and `/user/emails` when
   the profile email is null), finds the user by `github_id` only, creates or
   updates the record, and makes sure a personal workspace and Owner membership
   exist. If another GitHub account already owns the same email address, the
   sign-in stops with `email_conflict`; accounts are never linked by email.
6. The Worker creates a session, sets the HttpOnly session cookie, clears the
   temporary binding cookie and redirects to `/dashboard`. Error cases redirect
   to `/login?error=<code>` (`access_denied`, `invalid_state`, `oauth_failed`,
   `not_configured`, `rate_limited`, `email_conflict`). The binding cookie is
   cleared on every callback result.

The GitHub access token is never stored, logged or sent to the browser. The
client secret never leaves the Worker.

## GitHub App integration (milestone 3A)

GitHub OAuth sign-in and the GitHub App are two separate integrations. Sign-in
identifies the user. The App installation grants repository access to a
workspace. The App does not run customer code; the existing reviewer still
runs in the customer's GitHub Actions.

### Installation flow

1. A workspace `owner` or `admin` selects **Install GitHub App** on the
   repositories page. `GET /api/v1/workspaces/:workspaceId/github/install/start`
   creates a random single-use state and a random browser-binding value. D1
   stores only their SHA-256 hashes in `github_install_states` with the user,
   workspace and a 10 minute expiry. The raw binding value goes in the
   HttpOnly cookie `dg_install_bind` (`SameSite=Lax`, `Path=/api/v1/github`,
   `Max-Age=600`, `Secure` on HTTPS). The Worker redirects to
   `https://github.com/apps/<slug>/installations/new?state=<state>`.
2. The user picks a personal account or an organization and selects
   repositories in GitHub. GitHub redirects the browser to
   `GET /api/v1/github/setup?installation_id=...&setup_action=...&state=...`.
3. The setup route requires a session, consumes the state on first
   presentation, compares the cookie hash in constant time, checks that the
   session user and workspace match and that the user is still an owner or
   admin. `setup_action=request` stops with `request_pending`; only `install`
   and `update` continue.
4. The numeric `installation_id` is never trusted from the query string. The
   Worker validates it with `GET https://api.github.com/app/installations/:id`
   using an App JWT before writing any row. A 404 or invalid response gives
   `invalid_installation`; an installation already linked to another workspace
   gives `already_linked`.
5. The installation is stored in `github_installations` with account id, login,
   type (`User` or `Organization`), repository selection, status and sync time.
   A installation access token is requested server-side and the repositories
   exposed by `GET /installation/repositories` are upserted into
   `repositories`. Tokens and App keys are never stored in D1, logged or sent to
   the browser.

A workspace can have more than one installation (for example a personal
account and an organization). Installation `created`/`updated` webhooks only
update an installation that is already associated; an unknown installation is
never attached by a webhook alone.

### GitHub App credentials and tokens

- The App authenticates as itself with an RS256 JWT signed by
  `GITHUB_APP_PRIVATE_KEY` (`iss` = `GITHUB_APP_ID`, 10 minute maximum
  lifetime). Both GitHub's default PKCS#1 key and PKCS#8 keys are accepted;
  encrypted keys are rejected.
- Installation access tokens come from
  `POST /app/installations/:id/access_tokens`. They are cached in Worker memory
  until shortly before expiry and refreshed once on a 401. They are not written
  to D1.
- Missing App configuration logs `[github-app] <route>: GitHub App is not
  configured` with only the boolean flags `appIdPresent`, `privateKeyPresent`,
  `slugPresent` and `webhookSecretPresent`.

### Repository synchronization

- `GET /installation/repositories` returns only repositories selected for the
  installation, so the sync respects the installation's repository selection.
- Existing rows are updated by `github_id`; unique constraints on `github_id`
  and `(owner, name)` prevent duplicates. A repository record owned by another
  workspace or installation is skipped and never reassigned.
- Status values: `active` (connected), `disconnected` (the user disconnected it
  in DiffGuard while it is still selected in GitHub) and `removed` (no longer
  selected in GitHub, or the installation went away). A later sync keeps a
  user-disconnected repository disconnected; newly selected or re-added
  repositories become active; unselected repositories become removed.
- Connected repository lists (`/github/installation` and `/repositories`)
  return `active` repositories only. A disconnected repository disappears from
  both lists immediately while its row, pull requests, reviews, findings and
  verification runs stay in D1. Sync and the `installation_repositories`
  `added` webhook keep a disconnected repository disconnected. The webhook
  also keeps the stored default branch when GitHub omits it from the payload.
- Connect and disconnect are workspace-scoped routes available to owners and
  admins. A `removed` repository cannot be connected until GitHub exposes it
  again. A suspended installation cannot sync or change connections.
- `POST /api/v1/workspaces/:workspaceId/installations/:installationId/disconnect`
  disconnects the installation from the workspace only: the installation and
  its repositories become `removed` in D1, history is kept, and the GitHub App
  stays installed until the user uninstalls it in GitHub. GitHub's
  `installation.deleted` webhook applies the same status update.
- `GET /api/v1/workspaces/:workspaceId/overview` returns real workspace data:
  connected repositories, active installations, review timeline, open findings
  and verification counts (verified, failed, pending). Empty workspaces return
  zeros and empty lists.

### Webhook endpoint

`POST /api/v1/webhooks/github`:

1. Requires `GITHUB_WEBHOOK_SECRET`. Without it the route returns 503 and logs
   presence flags only.
2. Computes HMAC-SHA256 over the exact raw request body and compares it with
   `X-Hub-Signature-256` in constant time. The signature is rejected with 401
   before the JSON payload is parsed and before any database write.
3. Deduplicates by `X-GitHub-Delivery` in `webhook_deliveries` using
   `INSERT OR IGNORE`. A repeated delivery returns `{ "ok": true, "duplicate": true }`
   without changing data.
4. Events handled: `installation` (`created`, `updated`,
   `new_permissions_accepted`, `suspend`, `unsuspend`, `deleted`) and
   `installation_repositories` (`added`, `removed`). `ping` is acknowledged;
   all other events are acknowledged and ignored. Updates are idempotent.
   On a processing error the delivery row is removed so a GitHub retry can run
   again.
5. `installation.deleted` marks the installation and its repositories
   `removed`; `installation_repositories` added/removed updates the selected
   repositories and the repository selection mode. Webhook updates never move
   a repository owned by another workspace.

The route has a 2 MB body limit. Other `/api/*` routes keep the 16 KB limit.

## Review result ingestion (Phase 2)

The existing AI Code Reviewer GitHub Action remains the review engine. Phase 2
adds optional reporting from the Action to DiffGuard. When the optional inputs
are absent the Action behaves exactly as before. The Action patch is saved at
`docs/ai-code-reviewer-action-phase2.patch`; it is not pushed or deployed by
this project.

### Data flow

1. A connected repository runs the Action workflow. The Action sends `running`
   (step with `continue-on-error: true`, before the review) and later sends the
   final `result` from a step with `if: always()`.
2. `report.py`/`diffguard_report.py` builds a version 1 payload from the review
   state file (`DIFFGUARD_REPORT_FILE`), repository, PR number, head SHA,
   workflow run id/attempt/name, status, summary, findings and error. The
   existing review and Auto-Fix logic are unchanged; `review.py` only writes
   the final state on success, no files, no reviewable diff, all findings
   invalid, head changed, and in each failure handler.
3. The Action signs the exact raw body and posts it to
   `POST /api/v1/action/results`. The credential secret is used only as the
   HMAC key; it is never put in the request or printed. The public key id is
   sent in `X-DiffGuard-Key-Id`.
4. The Worker resolves the active repository credential, decrypts its secret
   with the server-only master key, verifies the signature, validates the
   payload, resolves the credential's repository and installation from D1, and
   stores the PR, workflow run, review and findings in one D1 batch.
   Duplicate/replayed requests are idempotent.
5. The dashboard reads workspace-scoped review APIs and renders real persisted
   evidence. The signed `workflow_run` webhook and a 24 hour stale cutoff
   reconcile cancelled or abandoned runs left in queued/running state.

### Action changes (separate repository)

- `diffguard_report.py`: payload mapping, state file writing, HMAC signing and
  HTTP delivery. `report.py`: CLI entrypoint (`--event running|result`).
- `review.py`: writes final state (completed/failed) without changing which
  GitHub review is posted or how Auto-Fix works.
- `action.yml`: adds optional `diffguard-url` and `diffguard-token` inputs and
  the two reporting steps. `REVIEW_OUTCOME: ${{ steps.review.outcome }}` lets a
  missing state file become a cancelled/failed result. If a cancelled job
  never runs the final `if: always()` step, no success is recorded; the
  `workflow_run` webhook or 24 hour stale cutoff marks the review failed with
  a clear explanation.
- `tests/test_diffguard_report.py`: credential parsing, payload shapes,
  finding mapping, signing, secret non-disclosure, malformed/shared credential
  rejection, server/transport errors, cancelled/missing state and `review.py`
  result/failure state writes.

### Repository-scoped credentials

The earlier shared `ACTION_RESULT_TOKEN` design had a serious multi-tenant
risk: one repository that could read its workflow secret could submit reports
for any other connected repository. The finalized design replaces shared
credentials with one credential per repository and workspace.

- **Generation:** the browser generates a 32 byte base64url secret for the
  chosen connected repository. It sends the secret once to the admin-only
  `POST /api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential`
  route over HTTPS. The server validates the format, assigns a public key id
  (`dgac_` plus 32 hex characters) and returns metadata only. The
  credential value shown once in browser state has the form
  `dgac_<key-id>.<secret>`; the server response never contains the secret.
- **Storage:** D1 (`action_credentials`) stores the public key id, workspace,
  repository, status, timestamps and an AES-GCM ciphertext plus IV. The
  encryption key is derived from the server-only `ACTION_RESULT_TOKEN` master
  key (HMAC-SHA256 with a fixed context). Plaintext secrets are never stored in
  D1, returned by list/status APIs or logged. A D1 leak alone does not reveal
  credentials without the master key. Changing the master key makes existing
  ciphertexts undecryptable, so all repository credentials must be rotated.
- **Validation:** `X-DiffGuard-Key-Id` selects the credential row. Unknown,
  revoked or undecryptable credentials return 401 before signature checks.
  Every authenticated request still verifies the 5 minute timestamp window,
  delivery id and HMAC-SHA256 signature. Requests are scoped to the
  credential's repository and workspace; changing payload repository fields
  cannot reach another repository (409 `credential_scope_mismatch`).
- **Rotation and revocation:** creating a credential for a repository revokes
  the previous active row and inserts the new row in one batch, so old
  credentials stop working immediately. Revocation sets status to `revoked`
  and is also immediate. Only workspace owners and admins can create, rotate
  or revoke; members can read metadata; other workspaces get 404. The
  `Repositories` page provides Create, Rotate, Revoke and a one-time browser
  copy panel. `last_used_at` records successful ingestion.
- **One credential per repository** is enforced by a partial unique index. A
  credential cannot be moved between repositories or workspaces.

### Authentication and ingestion

- `ACTION_RESULT_TOKEN` is now a server-only master key. Missing master key
  returns 503 before parsing the body. Required headers are
  `X-DiffGuard-Key-Id`, `X-DiffGuard-Timestamp` (Unix seconds),
  `X-DiffGuard-Delivery` (delivery id) and `X-DiffGuard-Signature: sha256=<hex>`.
- Signature = HMAC-SHA256(key = repository credential secret, message =
  `<timestamp>\n<delivery-id>\n<raw-body>`). Comparison is constant time.
  Timestamps older or newer than 5 minutes are rejected with 401. Missing or
  malformed headers are rejected with 400; unknown/revoked credential, bad
  timestamp or bad signature with 401. The route has no session cookie and a
  1 MiB body limit.
- Payload validation is strict: version 1, status
  `queued|running|completed|failed`, repository `owner/name` plus optional
  numeric id, positive PR number, 40-hex head SHA, PR state
  `open|closed|merged`, workflow run id/attempt/name/status/conclusion, summary
  (required for completed, max 8000 chars), at most 500 findings, finding
  category in the Action contract (`correctness`, `security`, `concurrency`,
  `performance`, `resource_management`, `error_handling`, `edge_case`,
  `missing_test`), severity `critical|high|medium|low|info`, confidence 0..1,
  explanation required, safe relative path, finite lengths, and
  `error.message` required for failed. Findings are rejected unless status is
  completed.
- Replay protection: `action_result_deliveries` has the delivery id as primary
  key plus payload hash, review id and timestamps. A repeated delivery with the
  same payload returns `{ ok: true, duplicate: true }` without writes. The same
  delivery id with a different payload returns 409. A delivery left
  unprocessed returns 409 while in progress; a failed processing attempt
  deletes the row so a retry can run. Natural idempotency comes from the unique
  index on `reviews(workflow_run_id)` and `workflow_runs.run_id` lookups.
- State transitions: completed cannot be downgraded to queued/running/failed;
  failed cannot be downgraded to queued/running; a later workflow attempt may
  complete a previously failed run. A completed ingestion replaces the review's
  findings in the same D1 batch.

### Workspace and repository association

Ownership is never accepted from the client payload. The credential row
selects the repository and workspace; the server loads that repository joined
to `github_installations` and requires:

- the payload `repository.id` (when present) and `repository.fullName` match
  the credential's stored repository (otherwise 409);
- the repository workspace and installation workspace are equal, and the
  credential workspace matches the repository workspace;
- repository status is `active` and installation status is `active`
  (otherwise 409); the repository exists (otherwise 404);
- an existing workflow run belongs to the same workspace, PR and head SHA
  (otherwise 409). A GitHub workflow run id conflict across workspaces is also
  rejected.

Historical reviews and findings stay in D1 and remain readable in the
dashboard after a repository is disconnected or an installation is removed.
New ingestion for that repository is rejected while it is inactive.

### Cancellation and stale review reconciliation

A cancelled GitHub Actions job can stop before the Action's final `if: always()`
step. Two server-side mechanisms prevent a review from staying queued or
running indefinitely:

1. **`workflow_run` webhook:** the existing signed, deduplicated
   `POST /api/v1/webhooks/github` route handles `workflow_run` events with
   `action = completed`. The handler finds the repository by payload
   `repository.id` and requires the payload installation id (when present) to
   match the stored installation. It looks up the existing workflow run only
   when it belongs to that repository's workspace and PR, checks head SHA when
   present, and only updates a review that is still queued/running. It updates
   the workflow run conclusion/name/attempt and URL and marks the review
   failed with a clear error: `workflow_cancelled`, `workflow_timed_out`,
   `workflow_no_result` (success/neutral/skipped without a report) or
   `workflow_failed`. It never creates reviews or findings, never overwrites a
   completed/failed review, and ignores other workspaces, installations, head
   SHAs or incomplete payloads.
2. **24 hour stale cutoff:** `listWorkspaceReviews`, `getWorkspaceReview` and
   `getWorkspaceOverview` call `reconcileStaleReviews` for their workspace.
   Any review still `pending` with state `queued` or `running` and no update
   for 24 hours becomes `failed` with `stale_no_result: No workflow result was
   received within 24 hours. The run may have been cancelled or never
   finished.` The workflow run status is left as recorded; no conclusion is
   invented.

GitHub App settings must include **Actions: read-only** and the **Workflow run**
event subscription for immediate webhook reconciliation. With only Metadata
read, the 24 hour fallback still closes stale records on dashboard reads.

### Dashboard

- `GET /api/v1/workspaces/:workspaceId/reviews` returns up to 50 recent
  workspace reviews (state, PR, repository, workflow, counts, severity counts).
- `GET /api/v1/workspaces/:workspaceId/reviews/:reviewId` returns the review
  and findings ordered by severity, path and line. Both routes require
auth and workspace membership; another workspace's review returns 404.
- `/dashboard/reviews` shows recent activity, status badges (queued, running,
  completed, failed), repository/PR identity, workflow and PR links, counts and
  loading/empty/error states. `/dashboard/reviews/:id` shows review evidence
  and findings grouped by severity with path, line, explanation, impact and
  remediation. `/dashboard/pull-requests` renders the review list. The
  overview recent-review list links to review details.

### Minimum GitHub App permissions

**Metadata: read** is mandatory for every GitHub App and covers listing the
repositories visible to an installation. **Actions: read-only** plus the
`workflow_run` event subscription are needed for immediate cancelled-workflow
reconciliation. App-level JWT calls (`GET /app/installations/:id`,
`POST /app/installations/:id/access_tokens`) do not need a repository
permission. Action result ingestion itself needs no extra App permission.

| Operation | GitHub API / event | Permission needed now |
| --- | --- | --- |
| Validate an installation | `GET /app/installations/:id` (App JWT) | None (App identity) |
| Get an installation token | `POST /app/installations/:id/access_tokens` (App JWT) | None (App identity) |
| List selected repositories | `GET /installation/repositories` | Metadata: read |
| Repository selection changes | `installation_repositories` webhook | Metadata: read, plus event subscription |
| Installation lifecycle | `installation` webhook | Metadata: read, plus event subscription |
| Reconcile cancelled workflows | `workflow_run` webhook | Actions: read-only, plus event subscription |

Do not grant Contents, Pull requests or Checks yet. Planned for later
milestones: Pull requests read/write (to read diffs and post review comments),
Checks read/write (to show review status), Contents read (to read files at a
commit). Grant each one only when that feature is built.

### Required GitHub App settings

- Setup URL: `https://<domain>/api/v1/github/setup` (local:
  `http://127.0.0.1:5173/api/v1/github/setup`).
- Webhook URL: `https://<domain>/api/v1/webhooks/github` (local needs a public
  tunnel).
- Webhook secret: a random string, stored as `GITHUB_WEBHOOK_SECRET`.
- Permissions: Repository permissions -> Metadata: read-only, Actions:
  read-only. No write permissions.
- Subscribe to events: Installation, Installation repositories and Workflow
  run (Ping is always sent). Re-saving the App after enabling Actions read-only
  is required for existing installations in GitHub before `workflow_run`
  events arrive.
- Leave "Request user authorization (OAuth) during installation" off; OAuth
  sign-in is a separate app.
- Generate a private key and note the App ID and App slug.

## Auth rate limiting

The OAuth start and callback endpoints use a fixed-window counter stored in
the D1 table `auth_rate_limits`. Each key is
`<scope>:<SHA-256(client id)>:<window>`; the client id comes from
Cloudflare's `CF-Connecting-IP` header (fallback `X-Forwarded-For`, then
`unknown`). No raw IP address is stored. Limits are 20 start requests and 40
callback requests per client per 10 minutes. Expired counters are deleted on
the next write. A blocked request redirects to `/login?error=rate_limited`.

No extra Cloudflare infrastructure is required: the existing D1 binding `DB`
is enough, and the limit state survives between Worker isolates. An optional
Cloudflare WAF rate-limiting rule can be added in front of `/api/v1/auth/*`
for a second layer, but the application does not depend on it.

## Sessions

- Token: 32 random bytes from `crypto.getRandomValues`, base64url encoded.
- Storage: `sessions.token_hash` holds only the SHA-256 hash of the token.
- Cookie: `dg_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, 30 day
  `Max-Age`, and `Secure` when the request URL is HTTPS. The cookie is
  cleared on logout.
- Validation: each protected request hashes the cookie and looks up a session
  row that is not revoked and not expired. Expired rows are deleted when the
  next session is created.
- Rotation: a protected request on a session older than 24 hours creates a
  new session token, revokes the old row and sets the new cookie with the same
  flags. The old token stops working immediately.
- Logout: `POST /api/v1/auth/logout` sets `revoked_at` on the current session
  row and clears the cookie. Other sessions of the same user stay valid.
- Logout all: `POST /api/v1/auth/logout-all` (protected) sets `revoked_at` on
  every active session of the current user and clears the cookie.
- Session tokens are never written to `localStorage` or `sessionStorage` and
  never appear in JSON responses.

## Workspace authorization

- New users get one personal workspace (`type = 'personal'`) and an `owner`
  membership. A partial unique index on `workspaces(owner_id) WHERE type =
  'personal'` and `INSERT OR IGNORE` make creation safe against duplicates.
  Existing users keep their existing workspace.
- `requireAuth` rejects a request with 401 when no valid session exists and
  puts the session context on `c.var.session`.
- `getWorkspaceMembership(db, workspaceId, userId)` joins `workspaces` with
  `memberships` for that user. Every workspace route calls it. A workspace the
  user does not belong to returns 404 with `{ "error": "Workspace not found." }`
  so workspace ids are not confirmed to outsiders.
- Queries filter workspace-owned rows with `WHERE workspace_id = ?` on the
  workspace that passed the membership check.

## Frontend to backend conventions

- Product API base: `/api/v1` (`src/lib/api.ts`).
- Errors: `{ "error": "message" }` with a 4xx or 5xx status.
- Success: JSON data. The waitlist route still returns `{ "ok": true, "demo": true }`.
- Requests are JSON. Body limit is 16 KB for `/api/*`, 2 MB for `/api/v1/webhooks/github` and 1 MiB for `/api/v1/action/results`.

Current routes (`src/worker/index.ts`):

| Route | Purpose | State |
| --- | --- | --- |
| `GET /api/v1/health` | Health check | Working |
| `POST /api/v1/subscribe` | Waitlist email | Demo: validates only |
| `GET /api/v1/auth/github/start` | Start GitHub OAuth | Working (needs GitHub OAuth app) |
| `GET /api/v1/auth/github/callback` | OAuth callback | Working (needs GitHub OAuth app) |
| `POST /api/v1/auth/logout` | Revoke session, clear cookie | Working |
| `POST /api/v1/auth/logout-all` | Revoke all user sessions, clear cookie | Working |
| `GET /api/v1/auth/me` | Current user and workspace | Protected (rotates old sessions) |
| `GET /api/v1/workspaces` | Workspaces of the current user | Protected |
| `GET /api/v1/workspaces/:workspaceId` | One workspace | Protected by membership |
| `GET /api/v1/workspaces/:workspaceId/repositories` | Connected (active) workspace repositories | Protected by membership |
| `GET /api/v1/workspaces/:workspaceId/overview` | Workspace health, activity and verification counts | Protected by membership |
| `GET /api/v1/workspaces/:workspaceId/findings` | Workspace findings | Protected by membership |
| `GET /api/v1/workspaces/:workspaceId/github/install/start` | Start GitHub App install | Session + owner/admin; redirects |
| `GET /api/v1/github/setup` | GitHub App setup callback | Session + single-use state + browser binding + GitHub API validation |
| `GET /api/v1/workspaces/:workspaceId/github/installation` | Installations and repositories | Protected by membership |
| `POST /api/v1/workspaces/:workspaceId/installations/:installationId/sync` | Refresh repositories from GitHub | Session + owner/admin |
| `POST /api/v1/workspaces/:workspaceId/installations/:installationId/disconnect` | Disconnect installation from workspace (keeps history) | Session + owner/admin |
| `POST /api/v1/workspaces/:workspaceId/repositories/:repositoryId/connect` | Connect a selected repository | Session + owner/admin |
| `POST /api/v1/workspaces/:workspaceId/repositories/:repositoryId/disconnect` | Disconnect a repository | Session + owner/admin |
| `POST /api/v1/webhooks/github` | GitHub App webhook (`installation`, `installation_repositories`, `workflow_run`) | HMAC-SHA256 signature; deduplicated; no session |
| `GET /api/v1/workspaces/:workspaceId/reviews` | Workspace review activity | Protected by membership |
| `GET /api/v1/workspaces/:workspaceId/reviews/:reviewId` | Review detail with findings | Protected by membership |
| `POST /api/v1/action/results` | Action result ingestion | Repository credential HMAC-SHA256 signature, timestamp window, replay dedupe; no session |
| `GET /api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential` | Credential metadata | Protected by membership; metadata only |
| `POST /api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential` | Create or rotate repository credential | Owner/admin; client-generated secret encrypted at rest; response has metadata only |
| `POST /api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential/revoke` | Revoke repository credential | Owner/admin |

The old demo password routes (`/api/v1/auth/register`, `/api/v1/auth/login`)
are removed and return JSON 404.

## Environment

Copy `.dev.vars.example` to `.dev.vars` for local work. `.dev.vars` is
gitignored. Real values go in Worker secrets (`wrangler secret put`).

`@cloudflare/vite-plugin` reads `wrangler.jsonc` from the project root and
loads `.dev.vars` from the same directory when it starts. It reads that file
only at startup, so restart `bun run dev` after you edit it. This project sets
no `CLOUDFLARE_ENV` and defines no named environments; there is no
`.dev.vars.<env>` override. `wrangler.jsonc` has no `secrets.required` list,
so every key in `.dev.vars` is passed to the Worker as a binding.

When `GITHUB_CLIENT_ID` or `GITHUB_CLIENT_SECRET` is missing, the start and
callback routes redirect to `/login?error=not_configured` and write a server
log line `[auth] <route>: GitHub OAuth is not configured` with only the
boolean flags `clientIdPresent`, `clientSecretPresent` and
`redirectUriPresent`. Values are never logged or sent to the browser.

| Name | Needed for | Notes |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | GitHub OAuth sign-in | From the GitHub OAuth app |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth sign-in | Server only |
| `GITHUB_OAUTH_REDIRECT_URI` | Optional | Defaults to `<request origin>/api/v1/auth/github/callback` |
| `GITHUB_APP_ID` | GitHub App installation, sync, webhooks | From the GitHub App settings |
| `GITHUB_APP_PRIVATE_KEY` | GitHub App JWT signing | Server only. PKCS#1 or PKCS#8 PEM, unencrypted |
| `GITHUB_APP_SLUG` | Install URL | App slug from the App settings URL |
| `GITHUB_WEBHOOK_SECRET` | Webhook signature check | Server only |
| `ACTION_RESULT_TOKEN` | Repository credential encryption | Server-only master key. Never sent to the browser, customers or logs. Encrypts per-repository credential secrets at rest and must not be shared with the Action. Empty disables credential creation and ingestion (503). Rotating it requires rotating every repository credential. |

GitHub OAuth app setup:

1. Open <https://github.com/settings/developers> and create an OAuth app.
2. Set the Authorization callback URL to
   `https://<your-domain>/api/v1/auth/github/callback`. For local work use
   `http://127.0.0.1:5173/api/v1/auth/github/callback`.
3. Put the client id and a generated client secret in `.dev.vars` (local) or
   Worker secrets (production).

## Auto-Fix lifecycle and independent verification (Phase 3)

The existing Action Auto-Fix engine is not rewritten. `review.py` reports
eligibility metadata (enabled/disabled, eligible and excluded finding
references, exclusion reason counts) into the review state file. `fixer.py`
records real attempt lifecycle events: attempt number, status, changed files,
commit SHA/URL, test command/exit code/sanitized output, verification status,
rollback status and timestamps. Snapshots are published to
`DIFFGUARD_AUTOFIX_FILE` and signed to `POST /api/v1/action/autofix` while the
fixer runs when `DIFFGUARD_URL` and `DIFFGUARD_TOKEN` are set. The final
snapshot is also attached to the review result payload as an optional
`autofix` field for fallback and backward compatibility. Standalone users with
no DiffGuard inputs get no network requests and unchanged behavior.

Statuses stay separate. Overall: `disabled`, `not_eligible`, `skipped`,
`running`, `succeeded`, `unverified`, `failed`, `rolled_back`. Attempts:
`running`, `succeeded`, `unverified`, `failed`, `rolled_back`. `succeeded`
requires a commit, passed tests and passed independent verification;
`unverified` records a commit whose tests/basic validation passed but which was
not independently verified. Rollback is reported as `verified` only after the
fixer confirms restoring the checkout; unknown outcome is never reported as a
rollback or a success. Test output, commands and failure reasons are scrubbed
in the Action and scrubbed again on the server before storage.

`POST /api/v1/action/autofix` reuses the repository-scoped credential, HMAC
signature, 5 minute timestamp window and delivery replay protection from
`actionAuth.ts`. The credential and existing PR/workflow-run/review rows decide
the workspace, repository, PR number and head SHA; mismatches return 409.
Payload validation enforces evidence for terminal attempts, unique commit
attempts matching overall status, and commit URLs matching the repository.
Attempt numbers must be 1..N in order and later reports can extend but never
remove or rewrite terminal attempt history. Terminal conflicts return 409;
invalid state transitions return 409; identical terminal reports are
idempotent. The `workflow_run` webhook and 24 hour stale read reconciliation
mark a still-running Auto-Fix and its running attempt failed, without inventing
a rollback status.

`verification_runs.kind` separates `test` (or basic validation) from
`independent` verification. The review detail API combines these into per
attempt evidence and a summary with `committed`, `testsPassed`,
`independentVerification`, `verified` and `strongestEvidence`
(`independent_verification`, `tests_passed`, `fix_committed`, `fix_attempted`,
`verification_failed`, `none`). The overview verification statistics count only
`kind = 'independent'` rows. The review detail page renders eligible/excluded
findings, each attempt with files, commit link, tests and rollback status, and
a separate Independent verification section with the strongest evidence
actually available. A patch, commit or passed test command alone is never
shown as a verified fix.

## Phase 4: workspace management, onboarding and free product

DiffGuard is free for now. There are no plans, paid tiers, billing or payment
checks in the code. The public Pricing page renders one free card.

### Workspaces and sessions

- `POST /api/v1/workspaces` creates an `organization` workspace with the caller
  as `owner` and makes it the active workspace of the session. Names are trimmed,
  limited to 80 characters and reject control characters.
- `POST /api/v1/workspaces/:workspaceId/switch` verifies membership and stores
  the workspace id on the session row (`sessions.workspace_id`). `GET /api/v1/auth/me`
  resolves the selected workspace through the membership table and falls back
  to the personal workspace when the membership is gone. `GET /api/v1/auth/me`
  also returns the user's workspace list.
- `PATCH /api/v1/workspaces/:workspaceId` renames a workspace (owner/admin).
- Switching and renaming never touch repositories, reviews or credentials.

### Members and roles

- `GET /api/v1/workspaces/:workspaceId/members` returns members with role and
  join time for any member of the workspace. Outsiders get 404.
- `PATCH /api/v1/workspaces/:workspaceId/members/:userId` changes a role
  (owner only, only between `admin` and `member`). The owner membership cannot
  be changed.
- `DELETE /api/v1/workspaces/:workspaceId/members/:userId`: owners can remove
  admins and members; admins can remove members only; members can leave.
  Owners cannot be removed or leave. All checks are server-side.

### Invitations

- `workspace_invitations` stores workspace, invited email (lowercase), role
  (`admin` or `member`), SHA-256 token hash, creator, timestamps and expiry.
  Raw tokens exist only in the one-time link returned to the inviter. A new
  invitation for the same email revokes earlier pending ones.
- Creation (`POST /api/v1/workspaces/:workspaceId/invitations`) requires owner
  or admin. Only owners can invite admins. Existing member emails are rejected.
  The response returns `invitePath` once and `emailSent: false`.
- **No email delivery is implemented.** The inviter copies the link and sends
  it directly. Email delivery requires an external email provider, which is not
  connected.
- `GET /api/v1/invitations/:token` and `POST /api/v1/invitations/:token/accept`
  require a session. The signed-in user's GitHub email must match the invited
  address. Expired, revoked, used and mismatched invitations are rejected.
  Acceptance claims the row with a conditional `UPDATE` (single use), inserts
  the membership and switches the session to that workspace.
- `POST /api/v1/workspaces/:workspaceId/invitations/:invitationId/revoke`
  revokes a pending invitation (admins cannot revoke admin invitations).

### Onboarding

`GET /api/v1/workspaces/:workspaceId/onboarding` derives seven steps from D1:
workspace (always true for a member), active installation, active repository,
active Action credential on an active repository, NVIDIA confirmation, any
Action-reported workflow run, and at least one completed review. Each step has
an evidence string. The NVIDIA step is `userConfirmedOnly` because DiffGuard
cannot read repository secrets. A failed review shows failure evidence and does
not complete the first-review step. Two informational guidance items explain
where to open the review and how to read Auto-Fix and verification evidence.

### NVIDIA API key (BYOK)

The existing Action requires a required input `nvidia-api-key`, passed to
`review.py` and `fixer.py` as `NVIDIA_API_KEY`. DiffGuard uses a guided manual
setup because the GitHub App has only Metadata (read) and Actions (read);
creating repository secrets would need additional write permissions with broad
access. `provider_credentials` stores metadata only: provider `nvidia`,
`secret_ref`/`secret_name` `NVIDIA_API_KEY`, status, `confirmed_by` and
`confirmed_at`. No endpoint accepts a key value; the confirm route rejects
bodies with key-like fields. Owners and admins can confirm, re-confirm after
replacement, or remove the confirmation. Members can read the status only.

### Repository setup states

Repository list responses include `setup`: `connected`, `credentialConfigured`,
`workflowConfigured` (true only when the Action reported at least one workflow
run), `firstReviewReceived`, and counts. `links` includes GitHub repository,
Actions, settings and Actions secrets URLs. These states are shown separately
on the repositories page. DiffGuard does not read workflow files.

### Activity metrics and the Phase 3 accuracy fix

The overview and `GET /api/v1/workspaces/:workspaceId/activity` aggregate real
workspace rows for the last 30 days and all time: reviews started/completed/
failed/active, Auto-Fix attempts by effective state, independent verification
passed/failed/unavailable (`status = 'error'`), and test runs passed/failed/
error. Test and independent verification counts stay separate. No token usage,
savings or performance values are estimated.

The Phase 3 overview verification counters now count only `kind = 'independent'`
rows. `pending` counts only non-terminal running/proposed attempts with no final
independent verification (`passed`, `failed` or `error`). Terminal succeeded,
unverified, failed and rolled-back attempts are never pending. `unavailable`
is reported separately from pending and failed.

### Additional list routes

- `GET /api/v1/workspaces/:workspaceId/autofix` returns recent fix attempts with
  effective state, files, commit, rollback and failure reason.
- `GET /api/v1/workspaces/:workspaceId/verification` returns recent verification
  runs with kind mapped to `test`, `basic_validation` or `independent`.
- Both require workspace membership and filter by `workspace_id`.

## Database

`migrations/0001_initial_schema.sql` holds the tables from the specification:
users, workspaces, memberships, sessions, oauth_states, GitHub installations,
repositories, pull requests, workflow runs, reviews, findings, fix attempts,
verification runs, provider credentials, audit logs and webhook deliveries.

`migrations/0002_auth_hardening.sql` recreates `oauth_states` with
`browser_hash` and adds `auth_rate_limits` for the persistent auth rate
limiter. `migrations/0003_github_app.sql` adds installation account, selection,
sync and suspension fields, repository `private` and `status` columns, and the
`github_install_states` table. Existing users, sessions, workspaces,
memberships and repository rows are preserved; new repository columns default
to `private = 0` and `status = 'active'`. Test databases apply every migration
in filename order.

`migrations/0004_review_ingestion.sql` is required because the milestone 3A
schema had no review lifecycle state (`queued`/`running`), no review error or
update time, no workflow conclusion/attempt/name/URL, no finding `category` or
`info` severity, no unique workflow-run constraint for idempotent reviews, and
no Action delivery table for replay protection. It keeps the existing
`reviews.status` CHECK and `pending/completed/failed` values for backward
compatibility and adds `reviews.state` for the four dashboard states. Existing
reviews are backfilled from `status` (`completed` -> `completed`, `failed` ->
`failed`, other -> `queued`). The `findings` table is rebuilt only to add
`category` (default `general`) and the `info` severity while copying every
historical row; it has no child tables. `workflow_runs` gains nullable/defaulted
columns. `action_result_deliveries` and the partial unique index on
`reviews(workflow_run_id)` are new.

`migrations/0005_action_credentials.sql` adds `action_credentials` for
repository-scoped credentials: public key id, workspace/repository binding,
status (`active`/`revoked`), AES-GCM ciphertext and IV, creator, created/revoked
and last-used timestamps, plus a partial unique index for one active credential
per repository. There is no plaintext credential column.

`migrations/0006_autofix_lifecycle.sql` extends existing Auto-Fix tables without
rebuilding them or deleting rows. `fix_attempts` gains `state` (backfilled from
the legacy `status`), `started_at`, `completed_at`, `failure_reason`,
`rollback_status`, `commit_url` and `findings` (JSON finding references). The
legacy `status` CHECK constraint is preserved and maps `succeeded`/`unverified`
to `applied`, `rolled_back` to `rejected`, `failed` to `failed` and `running`
to `proposed`. `verification_runs` gains `kind` (default `test` for existing
rows), `failure_reason`, `timed_out` and `verified`. `review_autofixes` stores
one summary per review (enabled, status, max attempts, eligibility counts,
exclusion reasons, finding reference JSON, timestamps and failure reason).
Indexes are added for workspace reads and attempt/kind lookups.

`migrations/0007_product_completion.sql` adds `sessions.workspace_id`, provider
confirmation metadata columns (`secret_name`, `confirmed_by`, `confirmed_at`)
and the `workspace_invitations` table with workspace/email indexes. Existing
rows are preserved; no table is rebuilt.

Applied locally with `wrangler d1 migrations apply diffguard --local`. Remote
apply needs a real D1 database id in `wrangler.jsonc` (`wrangler d1 create
diffguard`). Provider credentials have no plaintext column; store only a
reference and status.

## Security limits (known)

- The rate limiter is per client IP in D1. It does not limit per GitHub user
  or per account, and it adds one D1 write per auth request. The install start
  and setup routes do not have a dedicated rate limit yet.
- Email conflicts stop sign-in. There is no account merge or recovery flow.
- Session rotation happens on protected requests after 24 hours. Sessions also
  expire after 30 days. There is no idle timeout.
- Logout all revokes current sessions. There is no audit log for auth events
  yet, and no CSRF token on logout routes (SameSite=Lax cookie limits them).
- Git history and reviews are not deleted when a repository is disconnected or
  an installation is removed; rows are marked with status values.
- Installation tokens are cached per Worker isolate by installation id. A
  token that is revoked early is refreshed once on a 401. Tokens are not
  persisted; a new isolate requests a new token.
- Automated tests verify the GitHub App flows with mocked GitHub API
  responses and signed webhook payloads. Live GitHub install, repository
  selection, suspend and uninstall flows still need the manual checks in the
  README.
- Repository credentials are scoped per repository, but all credential
  ciphertexts share the server master key `ACTION_RESULT_TOKEN`. Rotating the
  master key invalidates every existing credential until each repository is
  rotated. The client-generated secret transits the HTTPS request once; TLS is
  required in production and the server never logs request bodies or secrets.
  A valid delivery id is remembered indefinitely in
  `action_result_deliveries`; there is no cleanup job yet. Requests are
  accepted within a 5 minute timestamp window, and the delivery table plus
  workflow run uniqueness prevent duplicate reviews. A replay with a new
  timestamp and delivery id for the same workflow run is still idempotent on
  that run, but can update it only through the allowed state transitions.
- A cancelled GitHub Actions job can stop before the final `if: always()`
  step. The `workflow_run` webhook reconciles it when GitHub delivers the event
  and Actions read-only is configured; if the webhook is missed, the 24 hour
  stale cutoff marks it failed on the next workspace read. Until one of those
  runs, the review is still visibly queued/running. No review is marked
  successful unless a completed validated result is stored.
- The `workflow_run` reconciliation only covers runs that already have a
  DiffGuard workflow run and review record from the Action's `running` report.
  A job cancelled before its first report never creates a review.
- Invitations have no email delivery. An owner or admin must copy the one-time
  link and send it to the invited person outside DiffGuard. Accepting requires
  the signed-in GitHub account to have an email that matches the invited address.
  There is no transfer-ownership flow; the owner role cannot be changed or
  removed.
- NVIDIA key setup is a user confirmation only. DiffGuard cannot read GitHub
  repository secrets, so it cannot verify that `NVIDIA_API_KEY` exists or works.
- Repository workflow state is detected only when the Action reports a workflow
  run; DiffGuard does not read workflow files.
- Review and workflow links use `https://github.com/...`; GitHub Enterprise
  Server URLs are not supported.
- The Action changes (Phase 2 and Phase 3) are applied to the canonical
  checkout but uncommitted and unpushed. Python unit tests pass; no real GitHub
  Actions workflow run has been sent to a deployed DiffGuard instance yet, so
  live end-to-end behavior still needs the manual check.
- Auto-Fix lifecycle reporting sends a snapshot for each state change while the
  fixer runs; each request uses a content-hashed delivery id, so repeated
  identical snapshots are idempotent but a long fixer run can produce several
  outbound requests. If the fixer is killed before writing state or the report
  step is skipped, the review webhook or 24 hour stale read marks the running
  Auto-Fix failed; no rollback status is inferred. Mode 2 (basic validation)
  pushes with `allow-unverified-push` are stored as `unverified`, not
  `succeeded`, and the dashboard says independent verification was not
  performed. A successful test command is never counted as independent
  verification in the overview statistics or review detail summary.

## Not built yet

- Phase 4 work (not started). Review and Auto-Fix execution still happen in
  the customer's GitHub Actions; DiffGuard ingests and displays the evidence.
- Action repository commit/push/deployment (changes are applied and tested
  locally only) and a deployed production D1 database.
- Email/password sign-in, password reset, team invites and roles.
- Billing, AI provider credentials, audit log UI and repository auto-fix
  settings.

## Next milestones

1. Deploy and run the Phase 2 and Phase 3 end-to-end check with a real GitHub
   pull request and Auto-Fix enabled; then start Phase 4 separately.
2. GitHub App permission expansion only when a feature needs it (Pull requests,
   Checks, Contents). Actions read-only is now required for `workflow_run`
   reconciliation.
