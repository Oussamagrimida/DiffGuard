# DiffGuard Phase 3 Report: Auto-Fix and Independent Verification

## 1. Existing Auto-Fix architecture discovered

- `review.py` runs the review and builds `autofix_findings` from validated findings using `autofix_contract.py`. Eligibility is controlled by category, severity, minimum confidence (`0.80`), authorized paths and location.
- `fixer.py` parses those findings, checks the PR head and clean Git tree, runs the fixing agent in an isolated workspace, validates changed files/patch scope, runs a trusted JSON-argv test command or basic deterministic validation, runs independent model verification, and only then commits and pushes. Failure paths roll back the checkout and report a PR comment.
- `fixer.py` already included safety checks for unauthorized changes, dirty Git metadata, changed HEAD, failed tests, failed verification, push uncertainty and retries. Those safeguards were preserved.
- Phase 2 added optional DiffGuard reporting (`diffguard_report.py`, `report.py`, `action.yml` inputs and steps), repository-scoped credentials and the signed `POST /api/v1/action/results` route. Those changes were preserved.
- DiffGuard already had `fix_attempts`, `verification_runs` and `workflow_runs` tables, but they were not populated from Action Auto-Fix events. The review detail page previously showed only review metadata and findings.

## 2. Reporting events added

- Extended the review result payload with an optional `autofix` object for backward compatibility. Review result delivery ids are unchanged; Phase 2 payloads remain valid.
- Added signed `POST /api/v1/action/autofix` lifecycle snapshots with content-hashed delivery ids: `gha:<run>:<attempt>:autofix:<head16>:<sha256(canonical autofix)[:12]>`.
- The fixer publishes snapshots while it runs to `DIFFGUARD_AUTOFIX_FILE` and, when `DIFFGUARD_URL` and `DIFFGUARD_TOKEN` are set, signs and sends them to the Auto-Fix endpoint. The final snapshot is also attached to the review result as a fallback.
- Reported data includes:
  - enabled/disabled state and overall status
  - eligible and excluded counts, exclusion reason counts, and stable finding references (`finding-<16 hex>`)
  - attempt number, attempt status, finding keys, changed files
  - commit SHA and repository-correct commit URL when present
  - test kind (`test` or `basic_validation`), command, exit code, timeout, sanitized output and failure reason
  - rollback status (`not_needed`, `pending`, `verified`, `not_verified`, `failed`)
  - independent verification status (`not_performed`, `passed`, `failed`, `unavailable`), failure reason and timestamps
- Overall statuses: `disabled`, `not_eligible`, `skipped`, `running`, `succeeded`, `unverified`, `failed`, `rolled_back`.
- Attempt statuses: `running`, `succeeded`, `unverified`, `failed`, `rolled_back`.
- `succeeded` requires a commit, passed tests and passed independent verification. A committed fix without independent verification is stored as `unverified`.
- Reporting remains optional: with no DiffGuard inputs, the fixer helpers are no-ops and create no snapshots or network traffic.

## 3. Files changed in each repository

### DiffGuard

New files:
- `migrations/0006_autofix_lifecycle.sql`
- `src/worker/ingestError.ts`
- `src/worker/actionAuth.ts`
- `src/worker/autofixResults.ts`
- `tests/autofix.test.ts`

Modified files:
- `src/worker/actionResults.ts`
- `src/worker/index.ts`
- `src/worker/reviews.ts`
- `src/worker/reviewReconciliation.ts`
- `src/worker/overview.ts`
- `src/dashboard/Reviews.tsx`
- `src/content.ts`
- `tests/helpers.ts`
- `tests/ui.test.tsx`
- `tests/dashboard.test.ts` (verification seed rows use `kind='independent'`)
- `README.md`
- `docs/architecture.md`

### AI Code Reviewer (`C:\Users\LOQ\OneDrive\Desktop\ai-code-reviewer`)

Phase 3 extended the existing uncommitted Phase 2 changes:
- `autofix_contract.py` — added eligibility description with stable references and exclusion reasons.
- `diffguard_report.py` — added Auto-Fix state read/write, payload building, content-based delivery id, sanitization, optional review result `autofix`, and `--event autofix`.
- `review.py` — reports Auto-Fix eligibility metadata with review state writes.
- `fixer.py` — instruments real attempt lifecycle snapshots, rollback/test/verification/commit evidence, and returns the committed SHA from `commit_and_push`.
- `action.yml` — adds Auto-Fix reporting environment and the “Report auto-fix result to DiffGuard” step.
- `README.md` — documents optional Auto-Fix lifecycle reporting.
- `tests/test_diffguard_report.py` — added lifecycle, sanitization, signing, standalone compatibility, eligibility and fixer helper tests.

`report.py` remains the CLI entry point and now receives `--event autofix`. `.vscode/` and `scratch/` were left untouched. No commit or push was made in either repository. The canonical Action checkout still has uncommitted changes.

## 4. Database changes and migration details

Only one migration was added: `migrations/0006_autofix_lifecycle.sql`. The existing D1 binding stays `DB`. No existing table was rebuilt and no existing row was deleted.

- `fix_attempts` gained:
  - `state` (backfilled from legacy `status`)
  - `started_at`, `completed_at`, `failure_reason`, `rollback_status`, `commit_url`, `findings`
- Legacy `fix_attempts.status` CHECK values remain valid:
  - `succeeded` / `unverified` → `applied`
  - `rolled_back` → `rejected`
  - `failed` → `failed`
  - `running` → `proposed`
- `verification_runs` gained:
  - `kind` with default `'test'` for existing rows; new rows use `'test'` or `'independent'`
  - `failure_reason`, `timed_out`, `verified`
- Added `review_autofixes`, one summary row per review for enabled/status/limits eligibility counts, exclusion reasons, finding-reference JSON, timestamps and failure reason.
- Added indexes on `review_autofixes(workspace_id)`, `fix_attempts(workspace_id)`, `verification_runs(workspace_id)` and `verification_runs(fix_attempt_id, kind)`.

Local D1 migration was applied successfully with `bunx wrangler d1 migrations apply diffguard --local`: 18 commands executed, `0006_autofix_lifecycle.sql` marked applied. No remote migration or deployment was performed.

## 5. Authentication and authorization protections

- Reused repository-scoped credentials and the existing signed request format:
  - `X-DiffGuard-Key-Id`
  - `X-DiffGuard-Timestamp` (5-minute window)
  - `X-DiffGuard-Delivery`
  - `X-DiffGuard-Signature` (HMAC-SHA256 over timestamp, delivery id and exact raw body)
- Shared auth/replay logic is in `src/worker/actionAuth.ts`; delivery ids are reserved per repository so one repository cannot poison another repository’s replay namespace.
- The credential and existing repository/PR/workflow-run/review rows determine the workspace, repository, PR number and head SHA. Mismatches return `409`.
- Payload validation checks:
  - eligible/excluded counts against finding arrays and exclusion reason sums
  - attempt numbering 1..N
  - terminal attempt evidence requirements
  - commit URL must match `https://github.com/<owner>/<name>/commit/<sha>`
  - no commits on failed or rolled-back attempts
  - `succeeded` requires passed tests and passed independent verification
  - `unverified` cannot claim verification ran
- Terminal attempts cannot be removed or rewritten; conflicting terminal reports return `409`; invalid transitions return `409`; identical terminal reports are idempotent.
- Attempt history is preserved across retries. A later report cannot erase earlier attempts.
- Free-form commands, test output and failure reasons are scrubbed in the Action and scrubbed again on the server for common credential/token/URL formats. Secrets are never stored in the payload or database.
- Workspace dashboard reads remain workspace-scoped; tests verify cross-workspace review detail access returns `404`.

## 6. Dashboard functionality

Extended `src/dashboard/Reviews.tsx` and `src/content.ts` on `/dashboard/reviews/:id`:

- **Auto-Fix** section:
  - overall status badge and enabled/eligibility summary
  - eligible findings with path, line, severity, category and stable reference
  - excluded findings with reason and exclusion reason counts
  - attempt count and maximum attempts
  - overall failure reason
  - each attempt: status, finding references, changed files, commit link, rollback status, failure reason
  - test block: test kind, command, status, exit code, timeout, sanitized output and failure reason
- **Independent verification** section, separate from attempts and tests:
  - strongest available evidence
  - evidence checklist for attempted, committed, tests passed, independent verification passed, failed, unavailable and not performed
  - per-attempt verification status and failure reason
  - explicit caution that a patch or commit alone is not a verified fix
- A committed attempt without independent verification shows `Unverified` and “Committed but not independently verified.”
- A review with no Auto-Fix report shows “No Auto-Fix lifecycle data was reported for this review.”
- Overview verification statistics count only `kind='independent'` verification rows, not test results.

The UI was verified by server-render tests only. I did not view it in a browser.

## 7. How independent verification is represented

- Test runs and independent verification are separate `verification_runs` rows using `kind = 'test'`/`'basic_validation'` and `kind = 'independent'`.
- The review detail API returns:
  - per-attempt `test` evidence
  - per-attempt `verification` evidence
  - a summary with:
    - `committed`
    - `commitSha` / `commitUrl`
    - `testsPassed`
    - `independentVerification` (`passed`, `failed`, `unavailable`, `not_performed`)
    - `verified`
    - `strongestEvidence`: `independent_verification`, `tests_passed`, `fix_committed`, `fix_attempted`, `verification_failed` or `none`
- `verified` is true only when an attempt has a commit, `succeeded` status, and passed independent verification.
- A passed test command alone is never counted as independent verification. The dashboard and overview keep tests separate.
- Reconciliation marks running Auto-Fix/attempts failed with a clear workflow-cancelled or stale reason; it does not invent a rollback status.

## 8. Tests, typecheck and build results

### DiffGuard

- `bun run typecheck` — passed.
- `bun run test` — 82 passed, 0 failed, across 9 files (1243 assertions).
- `bun run build` — passed. Vite reported only the existing chunk-size warning (>500 kB).
- Local migration apply — passed (`0006_autofix_lifecycle.sql`, 18 commands).

### AI Code Reviewer

- `python -m py_compile fixer.py diffguard_report.py review.py autofix_contract.py` — passed.
- Targeted tests (`tests/test_fixer.py tests/test_review.py tests/test_diffguard_report.py`) — 176 passed, 10 skipped.
- Full Python suite (`python -m pytest -q`) — 377 passed, 11 skipped.
- `git diff --check` — clean; no whitespace errors.

Covered on both sides:
- lifecycle reporting, eligibility and exclusions
- multiple attempts and retry history
- failed/successful attempts and rollback reporting
- test execution and secret redaction
- independent verification passed/failed/unavailable/not performed
- unverified commits
- invalid payloads, duplicate deliveries, conflicting updates and invalid transitions
- cross-workspace/repository/PR/run/signature isolation
- workflow cancellation and stale reconciliation
- dashboard rendering for verified, unverified, rolled-back, failed, running, skipped, not-eligible and missing-report states
- standalone Action compatibility and Phase 2 payload compatibility

Not performed: a live GitHub Actions workflow run, a real GitHub App webhook delivery, and a visual browser check of the dashboard.

## 9. Remaining limitations

- No live end-to-end run against a real PR or deployed DiffGuard instance has been performed.
- The Action changes remain uncommitted and unpushed; the canonical Action checkout contains both Phase 2 and Phase 3 changes. No Phase 3 patch file was generated; `docs/ai-code-reviewer-action-phase2.patch` remains the earlier Phase 2 patch.
- The fixer sends a snapshot for each state change while running. Identical snapshots are idempotent by content-hashed delivery id, but a long fixer run can issue several outbound requests.
- If the fixer is killed before writing state or the reporting step is skipped, the review stays running until the `workflow_run` webhook or 24-hour stale read marks the Auto-Fix failed. Rollback cannot be inferred in that case.
- Mode 2 pushes with `allow-unverified-push: true` are stored as `unverified`, not `succeeded`.
- The local DiffGuard project directory is not a Git repository, so a Git diff/status check was not available there; files were changed directly in the workspace.
- `action_result_deliveries` has no cleanup job yet, and the existing verification “pending” overview count treats attempts without a completed independent verification as pending.
- Phase 4 was not started. No deployment, commit or push was performed.

## 10. Exact steps to test one real PR with Auto-Fix enabled

1. **Prepare the Action source.** Since the Phase 2/3 Action changes are uncommitted, use a branch or temporary test copy that contains the updated `action.yml`, `review.py`, `fixer.py`, `autofix_contract.py`, `diffguard_report.py` and `report.py`. Do not use the published Action version until those changes are committed and pushed.

2. **Prepare DiffGuard.**
   - Apply migrations: `bunx wrangler d1 migrations apply diffguard --local` for local work (already applied locally), or apply migration 0006 to the target D1 database when testing a deployment.
   - Set `ACTION_RESULT_TOKEN` (server-only credential encryption master key), GitHub OAuth values and GitHub App values. For the real webhook path, expose DiffGuard on a public HTTPS URL.
   - Start the app with `bun run dev` locally and expose it through a public HTTPS tunnel; GitHub Actions runners cannot reach `localhost`.

3. **Connect the repository and create the credential.**
   - Sign in to DiffGuard and install the GitHub App on the test repository.
   - Confirm the GitHub App has **Metadata: read-only**, **Actions: read-only**, and the **Workflow run** event subscription.
   - Open `/dashboard/repositories`, choose the test repository, select **Create Action credential**, and copy the one-time `dgac_<id>.<secret>` value.
   - In the test repository, add secrets:
     - `NVIDIA_API_KEY`
     - `DIFFGUARD_ACTION_TOKEN` = the copied `dgac_...` credential

4. **Use a workflow with Auto-Fix enabled.**

```yaml
name: AI Code Review

on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: write
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Run DiffGuard
        uses: <your-branch-or-fork>/AI-Code-reviewer-Github-Action@<branch>
        with:
          nvidia-api-key: ${{ secrets.NVIDIA_API_KEY }}
          diffguard-url: https://your-public-diffguard-url.example
          diffguard-token: ${{ secrets.DIFFGUARD_ACTION_TOKEN }}
          enable-autofix: 'true'
          max-fix-attempts: '2'
          test-command: '["python", "-m", "pytest", "-q"]'
```

   For a repository without a test suite, either configure a real `test-command` or set `allow-unverified-push: 'true'` only when you intentionally want Mode 2 basic-validation pushes. Those will appear as `Unverified` in DiffGuard.

5. **Open a pull request that triggers Auto-Fix.**
   - Include at least one fixable finding: authorized path, supported category, severity `critical`/`high`/`medium`, confidence at least `0.80`, and a positive line number.
   - Include another low-confidence finding to verify the exclusion reason appears.
   - Keep the PR branch from the same repository, not a fork, and keep the starting Git tree clean.

6. **Watch the workflow steps.**
   - “Notify DiffGuard review started” creates the running review.
   - “Run AI review” writes Auto-Fix eligibility metadata.
   - “Run auto-fix” attempts the fix and publishes lifecycle snapshots.
   - “Report auto-fix result to DiffGuard” sends the final signed snapshot.
   - “Report result to DiffGuard” sends the final review result with the Auto-Fix snapshot fallback.

7. **Verify the review detail page.**
   - Open `/dashboard/reviews`, select the review, and check the **Auto-Fix** and **Independent verification** sections.
   - For a successful fix, confirm the attempt shows `Succeeded`, changed files, commit link, test command/exit code, and separate independent verification `Passed`.
   - To test rollback/test failure, make the test fail or the verification reject the fix; confirm attempts are `Rolled back` with rollback `Verified`, earlier attempts remain visible, and the summary does not claim a verified fix.
   - To test missing verification, use Mode 2 with `allow-unverified-push: 'true'`; confirm the attempt is `Unverified` and the dashboard says independent verification was not performed.
   - To test cancellation, cancel the workflow before the final report; confirm the workflow-run webhook or stale reconciliation marks the running Auto-Fix failed with a cancellation/stale reason and no invented rollback status.
