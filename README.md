<p align="center">
  <img src="public/favicon.svg" alt="DiffGuard logo" width="72" height="72" />
</p>

<h1 align="center">DiffGuard</h1>

<p align="center"><strong>Review the change. Verify the fix.</strong></p>

<p align="center">Evidence-first AI code review and automated fix verification for GitHub pull requests.</p>

<p align="center">
  <a href="https://diffguard.oussamagrimida1970.workers.dev"><strong>Try DiffGuard — It's free →</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Oussamagrimida/DiffGuard">GitHub Repository</a>
</p>

<p align="center">
  <a href="https://github.com/Oussamagrimida/DiffGuard/actions/workflows/security-checks.yml"><img src="https://github.com/Oussamagrimida/DiffGuard/actions/workflows/security-checks.yml/badge.svg" alt="Security &amp; Verification Checks" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-orange.svg" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://diffguard.oussamagrimida1970.workers.dev">
    <img src="assets/readme/overview.jpg" alt="DiffGuard Workspace Overview" width="840" />
  </a>
</p>

DiffGuard is currently **free** to use — with no paid plans, subscriptions, billing, or seat limits. Sign in with GitHub at [diffguard.oussamagrimida1970.workers.dev](https://diffguard.oussamagrimida1970.workers.dev), connect a repository, and start reviewing pull requests without installing or hosting anything locally.

---

## What DiffGuard Does

- **AI Code Review:** Reviews GitHub pull requests using the [AI Code Reviewer GitHub Action](https://github.com/Oussamagrimida/AI-Code-reviewer-Github-Action) and records structured review status (`running`, `completed`, `failed`, `cancelled`, `timed_out`).
- **Findings:** Groups findings by severity (`critical`, `high`, `medium`, `low`, `info`) with file paths, line numbers, categories, and remediation explanations.
- **Controlled Auto-Fix:** Tracks eligible and excluded findings, fix attempts, changed files, commit links, sanitized test output, and rollback states without allowing later reports to overwrite terminal attempt history.
- **Independent Verification:** Separates ordinary test execution from independent verification evidence (`passed`, `failed`, `unavailable`, `not_performed`). A committed fix without independent verification is explicitly labelled `Unverified`.
- **Review History:** Preserves pull request reviews, workflow run links, findings, Auto-Fix attempts, and verification outcomes across repositories — even if a repository is later disconnected.
- **Workspace Management:** Supports personal and organization workspaces, role-based access (`owner`, `admin`, `member`), single-use email-bound invitation links, and guided onboarding derived from real workspace records.

---

## How to Use DiffGuard

### Step 1 — Open DiffGuard
Open **[https://diffguard.oussamagrimida1970.workers.dev](https://diffguard.oussamagrimida1970.workers.dev)** (**Try DiffGuard — It's free**) and sign in with GitHub OAuth. No local installation is required.

### Step 2 — Connect GitHub
Install the DiffGuard GitHub App on your personal account or organization and choose which repositories to grant access to. DiffGuard requests minimal permissions (`Metadata: read-only`, `Actions: read-only`) and uses `Installation`, `Installation repositories`, and `Workflow run` events to sync repository access and reconcile cancelled or timed-out runs.

### Step 3 — Select a repository
In the guided onboarding flow (`/dashboard/onboarding`) or `/dashboard/repositories`, choose the connected repository you want to review.

### Step 4 — Configure the Action credential
Create a repository-specific Action credential for the selected repository.
- The credential (`dgac_<id>.<secret>`) is displayed **once** in your browser — save it immediately.
- Store it in your GitHub repository under **Settings → Secrets and variables → Actions** as:
  `DIFFGUARD_ACTION_TOKEN`
- Never paste this credential into public issues, code, or chat. You can rotate or revoke it at any time from DiffGuard.

### Step 5 — Configure NVIDIA API access
Add your own NVIDIA API key (from `build.nvidia.com`) to the same GitHub repository's Actions secrets as:
`NVIDIA_API_KEY`
- The NVIDIA key is supplied by you and stays in your GitHub repository secrets.
- DiffGuard never receives or stores your `NVIDIA_API_KEY` value, and the GitHub App does not create repository secrets automatically.
- `GITHUB_TOKEN` is provided automatically by GitHub Actions.

### Step 6 — Add the GitHub Actions workflow
Add the generated workflow to `.github/workflows/ai-reviewer.yml` in your repository (with `enable-autofix: false` for read-only reviews, or `enable-autofix: true` with `contents: write` if you want Auto-Fix commits):

```yaml
name: DiffGuard AI Code Review

on:
  pull_request:
    types: [opened, synchronize, reopened]
  workflow_dispatch:

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest

    steps:
      - name: Run DiffGuard AI Reviewer
        uses: Oussamagrimida/AI-Code-reviewer-Github-Action@1a2c982763bab1f1c891493db7d99e307e67c8e5
        with:
          nvidia-api-key: ${{ secrets.NVIDIA_API_KEY }}
          github-token: ${{ secrets.GITHUB_TOKEN }}

          enable-autofix: false
          max-fix-attempts: '3'

          diffguard-url: https://diffguard.oussamagrimida1970.workers.dev
          diffguard-token: ${{ secrets.DIFFGUARD_ACTION_TOKEN }}
```

Commit and push `.github/workflows/ai-reviewer.yml` to your default branch so GitHub Actions activates it on pull requests.

### Step 7 — Open a pull request and view the results
Open a pull request (or trigger `workflow_dispatch`) and watch the results appear in DiffGuard:
- **Automatically reported:** Workflow status, pull request link, findings by severity, Auto-Fix eligibility/attempts/commits/test output, and independent verification status.
- **Requires user action:** Installing the GitHub App, creating/saving `DIFFGUARD_ACTION_TOKEN` and `NVIDIA_API_KEY` in GitHub Secrets, and confirming secret/workflow setup during onboarding.
- **Fork pull requests:** Under GitHub Actions' default security model, pull requests from forks receive a read-only `GITHUB_TOKEN` and do not have access to repository secrets (`NVIDIA_API_KEY`, `DIFFGUARD_ACTION_TOKEN`).

---

## Product Experience

| Workspace Overview | Review Detail & Verification |
|---|---|
| [<img src="assets/readme/overview.jpg" alt="DiffGuard Overview" width="420" />](https://diffguard.oussamagrimida1970.workers.dev) | [<img src="assets/readme/review-detail.jpg" alt="DiffGuard Review Detail" width="420" />](https://diffguard.oussamagrimida1970.workers.dev) |
| Track connected repositories, review activity, findings by severity, and Auto-Fix outcomes. | Inspect findings, workflow links, Auto-Fix attempts, test results, and independent verification evidence. |

| Guided Onboarding |
|---|
| [<img src="assets/readme/onboarding.jpg" alt="DiffGuard Guided Onboarding" width="640" />](https://diffguard.oussamagrimida1970.workers.dev) |
| Follow step-by-step setup backed by real workspace records and clear user-confirmed vs. verified states. |

---

## Architecture

```text
GitHub Pull Request
    ↓
GitHub Actions
    ↓
DiffGuard AI Reviewer Action
    ↓
Signed review and Auto-Fix reports
    ↓
DiffGuard API
    ↓
Cloudflare D1
    ↓
DiffGuard Workspace
```

- **GitHub Action:** Performs the AI code review and optional Auto-Fix loop inside your GitHub Actions runner using your `NVIDIA_API_KEY`.
- **DiffGuard:** Verifies signed reports, stores evidence in Cloudflare D1, reconciles cancelled/stale runs, and presents workspace-scoped results in the dashboard.

---

## Security & Trust

- **Repository-Scoped Action Credentials:** Each repository receives its own `dgac_<id>.<secret>` credential, encrypted at rest with AES-256-GCM and revocable/rotatable at any time.
- **Signed Action Reporting:** Requests to `/api/v1/action/results` and `/api/v1/action/autofix` are verified with HMAC-SHA256 over the raw body, a 300-second replay window, and delivery ID idempotency.
- **Secret Handling:** DiffGuard never receives or stores your `NVIDIA_API_KEY`, and scrubs common credential patterns from Auto-Fix test output before persistence.
- **Workspace Isolation:** Every dashboard query and mutation enforces authenticated workspace membership and role checks (`owner`, `admin`, `member`).
- **Separate Verification States:** Passing unit tests never masquerade as independent verification; unverified Auto-Fix commits are clearly marked `Unverified`.
- **Vulnerability Disclosure:** Please report security issues privately via [SECURITY.md](SECURITY.md).

---

## Contribution & Open Source

You do not need to clone this repository to use DiffGuard — visit **[https://diffguard.oussamagrimida1970.workers.dev](https://diffguard.oussamagrimida1970.workers.dev)** to get started.

- **Source Code:** [https://github.com/Oussamagrimida/DiffGuard](https://github.com/Oussamagrimida/DiffGuard)
- **Contributing & Local Dev:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/Oussamagrimida/DiffGuard/issues)
- **Security Policy:** [SECURITY.md](SECURITY.md)
- **License:** [MIT License](LICENSE)
