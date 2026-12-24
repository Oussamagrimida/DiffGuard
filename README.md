# DiffGuard

A hosted SaaS platform for AI code review on GitHub pull requests, controlled
Auto-Fix attempts and independent verification. Tagline: **Review the change.
Verify the fix.**

This repository is the platform around the existing DiffGuard AI Reviewer and
Auto-Fixer GitHub Action. The Action still runs in GitHub Actions; DiffGuard
stores and shows the results.

Current state: milestone 3A plus Phase 2, Phase 3 and Phase 4. DiffGuard is
completely free for now. There are no plans, paid tiers, billing or
payment-based limits. Marketing pages and the dashboard exist. GitHub OAuth
sign-in, server sessions, personal workspaces and workspace authorization work.
GitHub App installation connects repositories to a workspace, syncs repository
metadata and accepts signed, deduplicated GitHub webhooks. Phase 2 adds
repository-scoped Action credentials, authenticated review-result ingestion
from the existing AI Code Reviewer GitHub Action, D1 persistence, a
workspace-scoped Reviews dashboard and workflow-run reconciliation for
cancelled or abandoned runs. Phase 3 adds Auto-Fix lifecycle reporting
(eligibility, attempts, files, commits, tests, rollbacks) and independent
verification evidence, stored separately from test results and shown on the
review detail page. Phase 4 adds workspace creation and switching, member and
role management, secure invitations, guided onboarding derived from real
records, manual NVIDIA API key confirmation, repository setup states, activity
metrics and dedicated Findings, Auto-Fix, Verification, Team, Settings and
Onboarding pages.

## Run it

```sh
bun install
bun run dev        # http://localhost:5173 (Vite + the Worker in workerd)
bun run build      # dist/client (assets) + dist/saas_landing/index.js (Worker)
bun run typecheck
bun run test
```

For GitHub sign-in locally:

1. Create a GitHub OAuth app with callback URL
   `http://127.0.0.1:5173/api/v1/auth/github/callback`.
2. Copy `.dev.vars.example` to `.dev.vars` and set `GITHUB_CLIENT_ID` and
   `GITHUB_CLIENT_SECRET`.
3. Apply the local database migrations:
   `bunx wrangler d1 migrations apply diffguard --local`.
4. Start the dev server and open `/login`. Restart `bun run dev` after you
   change `.dev.vars`: the Cloudflare Vite plugin reads it only at startup.
   If sign-in still says it is not configured, the server log shows a
   diagnostic with `clientIdPresent`, `clientSecretPresent` and
   `redirectUriPresent` (true or false only, never the values).

No extra Cloudflare infrastructure is needed for auth rate limiting. The
limits live in the existing D1 database (`auth_rate_limits`).

Without the two OAuth values, `/login` shows that GitHub sign-in is not
configured yet. Tests use a mock GitHub API and an in-memory database, so
they do not need real credentials.

For the GitHub App locally:

1. Create a GitHub App at <https://github.com/settings/apps>. Set the setup URL
   to `http://127.0.0.1:5173/api/v1/github/setup` and the webhook URL to your
   public tunnel plus `/api/v1/webhooks/github` (or leave webhooks off for
   local UI work). Give it **Metadata: read-only** and **Actions: read-only**
   permissions and subscribe to the **Installation**, **Installation
   repositories** and **Workflow run** events. Actions read-only and the
   Workflow run event let DiffGuard reconcile cancelled or unfinished review
   workflows; without them a 24 hour stale fallback still marks unfinished
   reviews failed on dashboard reads.
2. Put `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (PKCS#1 or PKCS#8 PEM),
   `GITHUB_APP_SLUG` and `GITHUB_WEBHOOK_SECRET` in `.dev.vars` (or Worker
   secrets in production). Restart `bun run dev` after editing `.dev.vars`.
3. Sign in, open `/dashboard/repositories` and select **Connect repository**
   (or **Connect GitHub**). Choose a personal account or organization and
   select repositories.

Apply new migrations locally with
`bunx wrangler d1 migrations apply diffguard --local`. Automated tests mock the
GitHub App API and sign webhook payloads locally. Run the manual checks below
on a public HTTPS URL before production.

## Review results from the GitHub Action

Phase 2 connects the existing
`Oussamagrimida/AI-Code-reviewer-Github-Action` review run to DiffGuard. The
review engine, Auto-Fix safeguards and standalone Action behavior are
unchanged. Reporting is off unless the two optional inputs are set.

1. Apply migrations locally: `bunx wrangler d1 migrations apply diffguard --local`.
2. Set a long random `ACTION_RESULT_TOKEN` in `.dev.vars` (local) or as a
   Worker secret (production). Restart `bun run dev` after editing `.dev.vars`.
   This is the server-only master key that encrypts repository credential
   secrets at rest. It is **not** a customer token and must never be sent to
   the browser or shared with customers. Without it credential creation and
   `POST /api/v1/action/results` return 503. Changing it later makes existing
   credentials undecryptable, so every repository credential must be rotated
   after a master-key change.
3. Apply `docs/ai-code-reviewer-action-phase2.patch` to the Action repository.
   The patch adds optional `diffguard-url` and `diffguard-token` inputs,
   `diffguard_report.py`, `report.py` and Python tests. It is already applied
   in the canonical Action checkout, but is not committed, pushed or deployed
   by this project.
4. Sign in to DiffGuard, open `/dashboard/repositories`, and use **Create
   Action credential** (or **Rotate credential**) for the connected repository.
   The browser generates the secret and shows `dgac_<id>.<secret>` once.
   Store that value in the repository's `DIFFGUARD_ACTION_TOKEN` GitHub
   secret. The API response carries metadata only; D1 stores only an AES-GCM
   ciphertext. **Revoke credential** invalidates it immediately. A credential
   is bound to one repository and one workspace and cannot report for another
   repository.
5. In the customer repository workflow, pass the DiffGuard base URL and the
   repository credential secret:

   ```yaml
   - name: Run DiffGuard
     uses: Oussamagrimida/AI-Code-reviewer-Github-Action@main
     with:
       nvidia-api-key: ${{ secrets.NVIDIA_API_KEY }}
       diffguard-url: https://your-diffguard-domain.example
       diffguard-token: ${{ secrets.DIFFGUARD_ACTION_TOKEN }}
   ```

6. The Action sends `running` before the review and the final result after the
   review (using `if: always()`), signed with HMAC-SHA256 using the credential
   secret. The public key id travels in `X-DiffGuard-Key-Id`; the secret is
   never sent. The server verifies the credential, signature and timestamp,
   validates the payload, resolves the credential's repository and active
   GitHub App installation from D1, and stores the pull request, workflow run,
   review and findings. Delivery ids and workflow run ids make retries
   idempotent. A repository that is disconnected or belongs to an installation
   that is not active is rejected with 409; existing history is never removed.
7. If a job is cancelled before the final report step, GitHub's signed
   `workflow_run` webhook marks the existing queued/running review failed with a
   clear explanation. If that webhook is missed, workspace reads mark any
   queued/running review older than 24 hours failed with `stale_no_result`.
8. Open `/dashboard/reviews` (also linked from the overview and `/dashboard/pull-requests`)
   to see real status, workflow links, PR links and findings grouped by
   severity.

Route: `POST /api/v1/action/results` (no session cookie; headers
`X-DiffGuard-Key-Id`, `X-DiffGuard-Timestamp`, `X-DiffGuard-Delivery`,
`X-DiffGuard-Signature`, body limit 1 MiB). Credential management routes are
under `/api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential`
(owner/admin for create, rotate and revoke).

Phase 3 adds `POST /api/v1/action/autofix` with the same credential, HMAC,
timestamp and replay protection. The fixer publishes lifecycle snapshots while
it runs and the final snapshot is attached to the review result as a fallback.
Auto-Fix eligibility, attempts, changed files, commit links, test output
(sanitized), rollback status and independent verification are shown on
`/dashboard/reviews/:id`. A passed test command is never shown as independent
verification; a commit without independent verification is labelled
`Unverified`. Authentication details, payload contracts and transition rules
are in `docs/architecture.md`. Automated tests cover the credential lifecycle,
cross-workspace isolation, webhook reconciliation, Auto-Fix ingestion,
transitions, conflict rejection, dashboard rendering and the Action Python
reporting modules; a live GitHub Actions run still needs the manual
end-to-end check.

## Phase 4: workspace management, onboarding and free product

DiffGuard is free for now. `src/sections/Pricing.tsx` shows one free card and no
paid tiers, checkout or subscription logic exists.

- **Workspaces:** `/api/v1/workspaces` supports create (organization workspace),
  list, switch (`POST /api/v1/workspaces/:workspaceId/switch`) and rename
  (`PATCH /api/v1/workspaces/:workspaceId`, owner/admin). The session stores the
  selected workspace; a stale membership falls back to the personal workspace.
  The sidebar, mobile header and account menu show the active workspace and a
  switcher. Creating or switching reloads the dashboard.
- **Members and roles:** `/api/v1/workspaces/:workspaceId/members` lists members.
  Owners can change roles between admin and member; owners and admins can
  remove members with server-side rules; members can leave. The owner role is
  protected and the last owner can never be removed. All checks are server-side.
- **Invitations:** owners and admins create single-use invitation links at
  `POST /api/v1/workspaces/:workspaceId/invitations`. Only the SHA-256 hash of
  the token is stored. Links expire after 7 days, can be revoked, and work only
  when the signed-in user's GitHub email matches the invited address. The link
  is shown once in the browser and copied by hand. **No email is sent**; email
  delivery needs an external email provider that is not connected yet. Accepting
  happens at `/invite/<token>` and switches the session to the new workspace.
- **Onboarding:** `/dashboard/onboarding` and `GET /api/v1/workspaces/:workspaceId/onboarding`
  derive seven tracked steps from real rows: workspace, active GitHub App
  installation, connected repository, active Action credential, NVIDIA key
  confirmation, Action-reported workflow run, and a completed review. The
  NVIDIA step is labelled user-confirmed, not independently verified. Failed
  reviews do not complete the first-review step. The page includes copyable
  workflow YAML with placeholders (`secrets.NVIDIA_API_KEY`,
  `secrets.DIFFGUARD_ACTION_TOKEN`, a placeholder DiffGuard URL) and
  troubleshooting. Users can return at any time.
- **NVIDIA API key (BYOK):** DiffGuard never receives or stores the key value.
  `/dashboard/ai-providers` explains the manual setup: add `NVIDIA_API_KEY` as a
  GitHub Actions repository secret. Owners and admins can confirm the setup,
  re-confirm after replacing the key, or remove the confirmation
  (`provider_credentials` stores only provider, secret name, status, confirming
  user and timestamps). Automated secret creation is not implemented because
  the GitHub App has only Metadata (read) and Actions (read); writing repository
  secrets needs extra broad write permissions.
- **Repository states:** each connected repository in `/dashboard/repositories`
  shows four separate states (connected, Action credential configured, workflow
  run reported, first review received), links to the GitHub repository, Actions,
  settings and Actions secrets pages, copyable workflow YAML and troubleshooting.
  A workflow is detected only when the Action reports a run; DiffGuard does not
  read the workflow file.
- **Activity metrics:** the overview and `GET /api/v1/workspaces/:workspaceId/activity`
  show counts from D1 for the last 30 days and all time: reviews started,
  completed, failed and active; Auto-Fix attempts by state; independent
  verification passed, failed and unavailable; and test runs passed, failed and
  errored. Test and independent verification counts are always separate. No AI
  token usage, savings or performance values are estimated.
- **Phase 3 accuracy fix:** overview `pending` verification counts only running
  attempts with no final independent verification. Terminal succeeded,
  unverified, failed and rolled-back attempts are excluded. Verification that
  errored is counted as `unavailable`, not pending or verified.
- **New list pages:** `/dashboard/findings`, `/dashboard/autofix` and
  `/dashboard/verification` show real workspace records; verification keeps
  independent runs and test runs in separate sections.

Migration `0007_product_completion.sql` adds `sessions.workspace_id`,
`provider_credentials.secret_name/confirmed_by/confirmed_at` and the
`workspace_invitations` table. Existing rows are preserved. Apply it locally
with `bunx wrangler d1 migrations apply diffguard --local`.

## Manual GitHub App checks

1. Sign in with GitHub. Confirm `/` shows Dashboard and the account menu after
   a refresh. Sign out and confirm `/` shows Sign in and Start for free.
2. Open `/dashboard/repositories`, select **Connect repository**, install the
   App on a personal account or an organization, and confirm the account,
   status and connected repository count appear.
3. In GitHub, add and remove a repository from the installation. Confirm the
   dashboard list updates. A repository disconnected in DiffGuard stays
   disconnected.
4. In GitHub, suspend and unsuspend the App. Confirm the status changes.
5. Open **Open GitHub installation settings** and uninstall the App. Confirm
   the installation disappears from the dashboard. Confirm historical rows
   stay in D1.
6. Confirm no private key or installation token appears in browser responses
   or D1 rows.
7. On `/dashboard/repositories`, create an Action credential for a connected
   repository. Confirm the credential value appears once in the browser, the
   API response and D1 rows contain no plaintext secret, and Rotate/Revoke work
   immediately. Check that a revoked credential is rejected with 401.
8. Run a review workflow, then cancel another run before its final report.
   Confirm the signed `workflow_run` webhook marks the review failed with a
   clear reason. If the webhook is not configured, confirm a review older than
   24 hours becomes failed with `stale_no_result` on dashboard read.

## Layout

- `src/content.ts` holds every string, plan and link.
- `src/App.tsx` is the route switch: public pages, auth screens, dashboard.
- `src/sections/*` are the page sections. `src/components/PublicLayout.tsx`
  wraps public pages with the nav and footer.
- `src/sections/Auth.tsx` is the GitHub sign-in and sign-up screen.
- `src/dashboard/Dashboard.tsx` is the protected dashboard layout. It loads
  `/api/v1/auth/me` and redirects to `/login` when the session is missing.
- `src/styles.css` holds the design tokens (colours, status colours, radii,
  fonts, keyframes).
- `src/worker/index.ts` is the Cloudflare Worker. Product API routes live under
  `/api/v1`. `src/worker/auth.ts` holds sessions, OAuth browser binding, rate
  limits and workspace authorization. `src/worker/github.ts` holds the GitHub
  OAuth API calls. `src/worker/githubApp.ts` holds GitHub App JWT signing,
  installation tokens, the GitHub App API client and webhook signature checks.
  `src/worker/installations.ts` holds installation association, repository
  sync, connect/disconnect and webhook event handlers.
  `src/worker/actionCredentials.ts` holds browser-generated repository
  credentials, AES-GCM storage and rotation/revocation. `src/worker/actionAuth.ts`
  holds the shared HMAC/timestamp/replay checks for Action requests.
  `src/worker/actionResults.ts` holds Action review-result and Auto-Fix ingestion
  handlers, payload validation and idempotent review persistence.
  `src/worker/autofixResults.ts` validates Auto-Fix lifecycle payloads, state
  transitions, conflicts and verification evidence. `src/worker/reviews.ts`
  holds workspace-scoped review list/detail queries with findings and Auto-Fix
  detail. `src/worker/reviewReconciliation.ts` holds the `workflow_run` webhook
  handler and the 24 hour stale-review and Auto-Fix reconciliation.
- `src/lib/session.tsx` is the shared session store (`/api/v1/auth/me`). The
  landing navigation, hero, account menu and dashboard use it, so the UI does
  not show signed-out actions while the session loads.
- `src/dashboard/Overview.tsx` is the workspace overview: setup checklist,
  repository health, verification status, review timeline and GitHub
  integration summary, all from real D1 data.
- `src/dashboard/Repositories.tsx` is the repositories page: GitHub App
  installation status, account and repository count, sync, manage/uninstall
  links, disconnect controls, Action credential create/rotate/revoke controls
  (with a one-time browser-side copy panel), four separate per-repository setup
  states, GitHub links, workflow instructions, troubleshooting, empty
  repository state and loading/error states.
- `src/worker/workspaces.ts` holds workspace creation, switching, rename,
  members, roles and hashed single-use invitations. `src/worker/onboarding.ts`
  derives onboarding steps from real rows. `src/worker/providerCredentials.ts`
  stores NVIDIA confirmation metadata only. `src/worker/activity.ts` holds
  activity metrics and Auto-Fix/verification list queries.
- `src/dashboard/Onboarding.tsx`, `Team.tsx`, `Settings.tsx`, `AIProviders.tsx`,
  `ActivityLists.tsx`, `WorkspaceSwitcher.tsx` and `src/sections/Invite.tsx`
  implement the Phase 4 pages.
- `src/dashboard/Reviews.tsx` is the review activity experience: the list at
  `/dashboard/reviews`, the detail at `/dashboard/reviews/:id`, status badges,
  workflow and PR links, severity groups, Auto-Fix eligibility/attempts/test
  results, separate independent verification evidence, and loading/empty/error
  states.
- `src/lib/api.ts` is the client helper.
- `migrations/0001_initial_schema.sql` is the base schema (D1/SQLite), bound
  as `DB` in `wrangler.jsonc`. `migrations/0002_auth_hardening.sql` adds OAuth
  browser binding and auth rate-limit storage. `migrations/0003_github_app.sql`
  adds GitHub App installation metadata, repository status/private columns and
  install state storage. `migrations/0004_review_ingestion.sql` adds the review
  lifecycle state/error/updated fields, workflow conclusion/attempt/name/url,
  the `action_result_deliveries` replay table, finding `category`/`info`
  severity and the `reviews(workflow_run_id)` idempotency index.
  `migrations/0005_action_credentials.sql` adds repository-scoped Action
  credentials storing only AES-GCM ciphertext and credential metadata.
  `migrations/0006_autofix_lifecycle.sql` adds Auto-Fix lifecycle columns to
  `fix_attempts`, a `kind` column and verification fields to
  `verification_runs`, and one `review_autofixes` summary row per review.
  `migrations/0007_product_completion.sql` adds `sessions.workspace_id`,
  provider confirmation columns, and `workspace_invitations` (hashed single-use
  tokens). Existing rows are preserved; no table is rebuilt. Applied locally;
  production D1 is not created yet.
- `docs/ai-code-reviewer-action-phase2.patch` is the minimal optional-reporting
  patch for the separate Action repository.
- `.dev.vars.example` lists the OAuth values and reserved secret names. Copy it
  to `.dev.vars` for local work. Never commit real values.
- `docs/architecture.md` records the template audit, stack choices, OAuth flow,
  session rules and workspace authorization rules.

## Routes

Public: `/`, `/features`, `/how-it-works`, `/pricing`, `/docs`, `/invite/<token>`.
Auth: `/signup`, `/login` (`/signin` is an alias).
Dashboard (protected): `/dashboard`, `/dashboard/onboarding`,
`/dashboard/repositories`, `/dashboard/reviews`, `/dashboard/reviews/:id`,
`/dashboard/findings`, `/dashboard/autofix`, `/dashboard/verification`,
`/dashboard/ai-providers`, `/dashboard/team`, `/dashboard/settings`.
API: `/api/v1/health`, `/api/v1/subscribe`, `/api/v1/auth/*`,
`/api/v1/workspaces/*`, `/api/v1/invitations/*`, `/api/v1/github/setup`,
`/api/v1/webhooks/github`, `/api/v1/action/results`, `/api/v1/action/autofix`.

GitHub App permissions for milestone 3A and finalized Phase 2: **Metadata:
read-only** and **Actions: read-only**. Actions read-only and the **Workflow
run** event subscription let DiffGuard reconcile cancelled or unfinished
review workflows. Action result ingestion itself needs no extra GitHub App
permission: it uses the repository installation already stored in D1. Contents,
Pull requests and Checks are not requested yet; they are added only when the
feature that needs them is built. See `docs/architecture.md` for the permission
matrix and App settings.

## Production on Cloudflare

Production Worker: `diffguard`
Production URL: <https://diffguard.oussamagrimida1970.workers.dev>
D1 database: `diffguard` (`cc513385-caa5-4e21-92f7-d9b6613fd5f0`), binding `DB`.

Build and deploy:

```sh
bun run build
bunx wrangler deploy
```

`bun run build` keeps Worker source maps so Wrangler can upload them for
server-side stack traces. Do not commit `.dev.vars`, `.wrangler`, `dist` or
`.env` files.

Production secrets (set with `wrangler secret put <NAME> --name diffguard`):
`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_OAUTH_REDIRECT_URI`,
`GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`,
`GITHUB_WEBHOOK_SECRET`, `ACTION_RESULT_TOKEN`. `ACTION_RESULT_TOKEN` is the
master encryption key for repository Action credentials. Changing it makes
existing credentials undecryptable; rotate every credential after a change.

Production GitHub URLs:

- OAuth App homepage: `https://diffguard.oussamagrimida1970.workers.dev`
- OAuth App authorization callback URL:
  `https://diffguard.oussamagrimida1970.workers.dev/api/v1/auth/github/callback`
- GitHub App homepage: `https://diffguard.oussamagrimida1970.workers.dev`
- GitHub App setup URL:
  `https://diffguard.oussamagrimida1970.workers.dev/api/v1/github/setup`
- GitHub App webhook URL:
  `https://diffguard.oussamagrimida1970.workers.dev/api/v1/webhooks/github`

Keep GitHub App permissions at Metadata read-only and Actions read-only, with
Installation, Installation repositories and Workflow run events.

Migrations:

```sh
bunx wrangler d1 migrations list diffguard --remote
# Back up first: bunx wrangler d1 export diffguard --remote --output backup.sql
bunx wrangler d1 migrations apply diffguard --remote
```

Rollback: run `bunx wrangler deployments list --name diffguard`, then
`bunx wrangler rollback --name diffguard <version-id>`. Rollback changes Worker
code only. Migrations `0004` to `0007` are additive; do not drop tables or
revert data to roll back code. To restore data, import the D1 export with
`bunx wrangler d1 execute diffguard --remote --file backup.sql` only after a
review, because the import overwrites existing rows.

`deploy.json` remains for Freebuff Sites uploads (`bun run build`, then the
`sites_deploy` tool). It is separate from the Cloudflare Worker deployment.
