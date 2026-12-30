# OctoFinance: AI-Powered GitHub Copilot FinOps Platform

<!-- For an inline player: upload images/OctoFinance_promo_en.mp4 in GitHub's web editor and put the resulting
     https://github.com/user-attachments/assets/... URL on its own line here, above the cover image. -->



https://github.com/user-attachments/assets/8309dde9-96fe-4093-823d-607577064013



<!-- <p align="center">
  <a href="images/OctoFinance_promo_en.mp4"><img src="images/OctoFinance_promo_en_cover.jpg" alt="OctoFinance 2-minute intro video: why it exists, what it does and how to run it" width="800"></a>
</p>
<p align="center"><sub>▶ <a href="images/OctoFinance_promo_en.mp4">Watch the 2-minute intro</a> (English, 1080p)</sub></p>-->

> **Start here:** **[English Complete User Guide](docs/USER_GUIDE_EN.md)** | **[中文完整使用指南](docs/USER_GUIDE_CN.md)**
>
> The complete guide walks through every screen for all three roles (administrator, cost center owner, regular user) with annotated screenshots. Other documents are listed under [Documentation](#documentation).

## Why "OctoFinance"?

**Octo** comes from [**Octocat**](https://github.com/octocat), GitHub's mascot, the half-cat, half-octopus that has stood for GitHub since the beginning. **Finance** is what this project does: it brings FinOps discipline (cost visibility, budget control and waste reduction) to GitHub Copilot spend.

![octocat](images/octocat.png)

Put together, **OctoFinance = the finance department for your Octocat**: everything about what GitHub Copilot costs your organization, who is actually using it, and where the money is being wasted.

## Project Summary

OctoFinance is an AI-powered GitHub Copilot FinOps platform built on the Copilot SDK that transforms how enterprises manage Copilot seat costs at scale. Instead of manually analyzing usage spreadsheets across multiple organizations, administrators simply ask questions in natural language ("Which users haven't used Copilot in 30 days? How much are we wasting?") and the AI agent autonomously calls 44 custom tools to analyze real-time data from GitHub APIs, identify waste, calculate ROI, manage UBB budgets, and recommend optimizations. A human-in-the-loop approval workflow ensures destructive operations like seat removal require explicit admin confirmation. The platform features a rich analytics dashboard with 9 visualization sections, multi-org/multi-enterprise support with automatic discovery, Enterprise Teams analytics and filtering, real-time data synchronization, per-user AI credit usage tracking, and comprehensive audit logging. Built with Python FastAPI, React, and the GitHub Copilot Python SDK, OctoFinance delivers enterprise-grade FinOps automation that turns Copilot cost management from a manual burden into an intelligent, conversational experience.

---

## Quick Start

The fastest path is Docker. The image is fully self-contained (backend + pre-built React frontend + GitHub Copilot CLI, no Node.js runtime needed).

<p align="center">
  <img src="images/v2.0.0_go_knockout_python.jpg" alt="Cartoon: the Go gopher knocks out the Python snake in a boxing ring, scoreboard 2,801 vs 20 req/s, OctoFinance v2.0.0" width="720">
</p>
<p align="center"><sub>v2.0.0: the new Go backend serves the main dashboard at 2,801 req/s vs 20 req/s on Python (16 concurrent requests, <a href="backend-go/TEST_REPORT.md">test report</a>).</sub></p>

OctoFinance has **two interchangeable backends** that serve the same API and the same frontend from the same `data/` layout: a **Go** backend built for larger data volumes and more concurrent users, and the original **Python** (FastAPI) backend. Each is packaged as its own image; both use the same `/app/data` volume, so you can switch by recreating the container with the other image.

| Backend | Image | Notes |
|---------|-------|-------|
| Go (default) | `ghcr.io/satomic/octofinance` (built from [Dockerfile-go](Dockerfile-go)) | Copilot Go SDK, concurrent request handling, cached CSV aggregation; dashboards 16–139× higher throughput under load. See [backend-go/README.md](backend-go/README.md) and the [test report](backend-go/TEST_REPORT.md) |
| Python | `ghcr.io/satomic/octofinance-python` (built from [Dockerfile](Dockerfile)) | FastAPI + Copilot Python SDK |

### Option A: Docker (recommended)

```bash
# Pull the latest release (or pin a version, e.g. :v2.1.0)
docker pull ghcr.io/satomic/octofinance:latest

# Start the container
docker run -itd --restart=always \
  --name octofinance \
  -p 8000:8000 \
  -v <octofinance-data>:/app/data \
  -e COPILOT_GITHUB_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxx \
  ghcr.io/satomic/octofinance:latest
```

This runs the Go backend. To run the Python backend instead, use the image `ghcr.io/satomic/octofinance-python:latest`.

Then open <http://localhost:8000>, create your admin credentials, and add an org-admin data-sync PAT under **Settings → PAT Manager**. Organizations and enterprises are discovered automatically and the first sync starts on its own.

#### You need two different tokens

They serve different purposes and are **not** interchangeable.

| | 1 · Copilot CLI token | 2 · Data-sync PAT |
|---|---|---|
| **What it does** | Authenticates the Copilot CLI / SDK that powers the AI chat | Reads seats, billing, usage and budgets from the GitHub API |
| **How you supply it** | In the web UI: **Settings → AI Chat (Copilot)**, or `-e COPILOT_GITHUB_TOKEN=...` at container start | In the web UI: **Settings → PAT Manager** |
| **Token type** | **Fine-grained PAT** (`github_pat_…`). Classic PATs (`ghp_…`) are **not supported** by Copilot CLI | Classic PAT or fine-grained PAT |
| **Owner** | Must be owned by a **personal account** (not an organization) **with an active Copilot subscription** | An organization / enterprise admin |
| **Permissions** | Account permission **Copilot Requests: Read** | `read:org` + `admin:org` + `copilot` + `manage_billing:copilot` |

**Creating the Copilot CLI token (1):** [Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token](https://github.com/settings/personal-access-tokens/new), then under **Permissions → Account permissions** set **Copilot Requests** to **Read-only**. Repository access can stay at *Public repositories*, since the token is only used to reach the Copilot API.

Without a valid token 1, dashboards and data sync still work; only the AI chat is unavailable. See [Authenticating GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) for the full token-type matrix.

#### Where your data actually lives

`-v <octofinance-data>:/app/data` mounts a **Docker named volume**. `/app/data` is the path *inside* the container and must not change; `<octofinance-data>` is the storage on your host, and it is the part you choose.

| What you write | Where the data ends up on the host |
|----------------|-------------------------------------|
| `-v octofinance-data:/app/data` | A Docker-managed named volume. Run `docker volume inspect octofinance-data` to print the real path (typically `/var/lib/docker/volumes/octofinance-data/_data`; on Docker Desktop for macOS/Windows it lives inside the Docker VM, not directly on your filesystem) |
| `-v /opt/octofinance/data:/app/data` | An explicit host directory. Use this when you want the files somewhere you can back up, inspect or edit directly |
| `-v "$(pwd)/data:/app/data"` | A `data/` folder next to where you ran the command |

This volume is **required for persistence**: it holds your admin credentials, PATs, OAuth secret, synced GitHub data, budget requests and logs. Without it, everything is lost when the container is removed.

```bash
# Example: keep the data in an explicit host directory
mkdir -p /opt/octofinance/data
# On Linux the container runs as UID 1000, so the directory must be writable by it
sudo chown -R 1000:1000 /opt/octofinance/data

docker run -itd --restart=always \
  --name octofinance \
  -p 8000:8000 \
  -v /opt/octofinance/data:/app/data \
  -e COPILOT_GITHUB_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxx \
  ghcr.io/satomic/octofinance:latest
```

> `/app/data` contains credentials and billing data. Keep it private, and never publish an image or volume containing it.

See [Docker reference](#docker-reference) for the full environment-variable list, local builds and releases.

#### Upgrading from an older version

> **Backend change in v2.0.0**: starting with v2.0.0, `ghcr.io/satomic/octofinance` contains the **Go backend**, so pulling `:latest` (or `:2`) moves you from the Python backend to the Go backend; `:1` and `:1.x` tags stay on the Python backend. It reads the same `/app/data` volume as-is (same file formats, same UID 1000), so nothing needs migrating. To stay on the Python backend, switch your commands to `ghcr.io/satomic/octofinance-python`.

Upgrading is just "pull the new image and re-run the same command". All state lives in the `/app/data` volume, not in the container, so keeping the **same `-v` mount** carries your admin credentials, PATs, OAuth config, synced GitHub data, budget requests and logs across the upgrade. There is no manual migration step: existing data files are read as-is (legacy formats are converted on load where needed), and any new fields are filled in on the next sync.

```bash
# 1. Pull the new image
docker pull ghcr.io/satomic/octofinance:latest

# 2. Remove the old container (the data volume is NOT touched by this)
docker rm -f octofinance

# 3. Start again with exactly the same command as before:
#    same volume, same port, same env vars
docker run -itd --restart=always \
  --name octofinance \
  -p 8000:8000 \
  -v <octofinance-data>:/app/data \
  -e COPILOT_GITHUB_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxx \
  ghcr.io/satomic/octofinance:latest
```

Then reload <http://localhost:8000> and confirm the version badge next to the logo shows the new release. You stay logged in and all your settings are still there.

> - `docker rm -f` only removes the **container**. Named volumes and host directories survive it; only `docker volume rm <octofinance-data>` would delete your data.
> - If you pinned a version tag (e.g. `:v2.1.0`), change it to the new tag in both the `pull` and the `run` command; `docker pull` on a pinned tag will not fetch a newer release.
> - **Rolling back** works the same way: `docker rm -f octofinance` and re-run with an older tag against the same volume.
> - Take a backup first if you want a safety net: for a host directory just copy it (`cp -a /opt/octofinance/data /opt/octofinance/data.bak`); for a named volume, `docker run --rm -v octofinance-data:/data -v "$(pwd):/backup" busybox tar czf /backup/octofinance-data.tgz -C /data .`

### Option B: Run from source (development)

**Prerequisites**

| Requirement | Version / details |
|-------------|-------------------|
| Python | 3.13+ (Python backend) |
| Go | 1.24+ (Go backend only) |
| Node.js | 22+ |
| GitHub Copilot CLI | Latest. Authenticate interactively with `copilot`, or set `COPILOT_GITHUB_TOKEN` to a **fine-grained PAT** with the **Copilot Requests: Read** account permission (classic `ghp_…` tokens are not supported) |
| Data-sync PAT | `read:org` + `admin:org` + `copilot` + `manage_billing:copilot`, added in the web UI, not an env var |

```bash
# 1. Clone the repository
git clone https://github.com/satomic/OctoFinance.git
cd OctoFinance

# 2. Set up Python environment
python3 -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r backend/requirements.txt

# 3. Install & authenticate GitHub Copilot CLI
brew install copilot-cli        # macOS
copilot                         # Follow prompts to authenticate

# 4. Start backend (pick one)
cd backend
../.venv/bin/uvicorn app.main:app --reload --port 8000
#    ...or the Go backend (needs Go 1.24+), from the repository root:
#    ./scripts/run-backend.sh go

# 5. Start frontend (new terminal)
cd frontend
npm install
npm run dev
```

Visit <http://localhost:5173>. On first visit, create your admin credentials. Data is stored in the `data/` directory at the repository root.

**Production build from source**

```bash
cd frontend && npm run build && cd ..
./scripts/run-backend.sh python    # or: ./scripts/run-backend.sh go
```

Behind a reverse proxy, add `--proxy-headers --forwarded-allow-ips="<trusted>"` so the scheme/host are detected correctly and session cookies are marked `Secure` on HTTPS.

### GitHub SSO Login (optional)

Let every Copilot user check their own usage without giving them admin access.

1. [Create a GitHub OAuth App](https://github.com/settings/applications/new): **GitHub → Settings → Developer settings → OAuth Apps → New OAuth App**
   - **Homepage URL**: your OctoFinance URL, e.g. `http://localhost:8000`
   - **Authorization callback URL**: `<your OctoFinance URL>/api/auth/github/callback`
     ![github-oauth](images/github-oauth.png)
2. Log in to OctoFinance as the local admin, open **Settings → GitHub SSO (OAuth App)**, paste the **Client ID** and **Client Secret**, and save.
   (Alternatively set `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` environment variables.)
3. A **Sign in with GitHub** button now appears on the login page.

**Roles**

| Role | How it is determined | What they see |
|------|----------------------|---------------|
| Admin | Local username/password login, a GitHub login listed in **Admin GitHub logins**, or the owner of any configured PAT | The full platform, identical for local and SSO logins |
| Regular user | Any other GitHub account | Personal portal only: their own seats, activity, AI credits, spend, **their effective GitHub budget and the cost centers they belong to**, plus the budget request form and history |

Set **Allow any GitHub user to sign in** to off to restrict login to admins and PAT owners only.

**Troubleshooting SSO**: if GitHub authorizes you but you land back on the login page:

- **Browse OctoFinance on exactly the host in the OAuth callback URL.** The session cookie is stored on the callback origin, so opening the app on `http://localhost:8000` while the callback points at `https://octofinance.example.com` cannot work. Leaving **Callback URL** blank auto-detects the browsing origin (reverse-proxy `X-Forwarded-Proto` / `X-Forwarded-Host` headers are honoured). A mismatch is logged as a warning on `/api/auth/github/login`.
- **Behind a reverse proxy, start uvicorn with `--proxy-headers --forwarded-allow-ips="*"`** so the scheme/host are detected correctly and the cookie is marked `Secure` on HTTPS.
- **Multiple workers must share the same `data/` directory**: sessions live in `data/auth_sessions.json`. A `Session cookie presented but not found` warning in the log means the worker serving the request could not see the session.

**User requests**: regular users can raise two kinds of request and follow their status; admins review them under **Dashboard → Requests**. Budget requests can also be reviewed by the enabled owners and budget managers of the user's organization. Everyone who can decide sees a red badge with the number waiting.

- **Budget**: a personal AI-credit allowance. Copilot budgets run on a single monthly billing cycle, so there is no period to pick. Approving calls `POST`/`PATCH /enterprises/{slug}/settings/billing/budgets` to create or update a real `budget_scope: "user"` budget.
- **Cost center**: move to a different cost center, chosen from a dropdown pre-selected with the current one. GitHub assigns each user to at most one cost center, so approving calls `POST /enterprises/{slug}/settings/billing/cost-centers/{id}/resource` and GitHub moves the user out of their previous one automatically.

Both require the PAT to carry the **`manage_billing:copilot`** scope; without it the request is still approved in OctoFinance but flagged **GitHub sync failed**, and the admin can retry with the ⟳ button. Untick *"Apply the change to GitHub on approve"* to record an approval without touching GitHub. All records live in `data/budget_requests.json`.

---

## Screenshots

### Chat
> Do you think the current budget setting is reasonable?
![AI chat answering a Copilot ROI question with a cost summary table and a per-organization breakdown](images/chat.png)

> Who consumed the most AI Credits in the past week?
![AI chat ranking the top AI credit consumers for the past week](images/chat2.png)

> Demo mode: present to outsiders without revealing GitHub user names
![AI chat in demo mode: the top users and a follow-up question use aliases such as Humble Fox](images/demo_mode_chat_en.png)

> Saved prompts: keep routine analysis questions and rerun them in one click
![Saved Prompts library above the chat box with Run, Edit and Delete actions and shared badges](images/saved_prompts_library_en.png)

### Dashboards

> Usage Metrics
![Usage Metrics dashboard with seat KPIs, daily active trend and code productivity](images/usage_metrics_en.png)

> AI Usage
![AI Usage tab with AI credit KPIs and the daily credit trend](images/ai_usage_en.png)

> Input, Output & Cache: totals and daily trends (illustrative data)
![Input, output, cache read and cache write totals with four daily trend lines](images/ai_usage_tokens.png)

> Usage Report
![Usage Report tab with gross, net and discount totals plus product and SKU breakdowns](images/usage_report_en.png)

> Cost Centers
![Cost center list with resource tags, AI Credit Cap toggles and the user to cost center mapping](images/cost_centers_en.png)

> Cost Centers: shared report link
![Share Report dialog with the share link and public or password-protected access options](images/cc_shares.png)

> Unassigned Users
![Unassigned Users tab listing seat holders that belong to no active cost center](images/unassigned_users_en.png)

> Enterprise Teams
![Enterprise Teams tab with coverage KPIs, the team table and seat holders outside every team](images/enterprise_teams_en.png)

> Budgets
![Budgets tab with budget KPIs, the scope chart and the budget table](images/budgets_en.png)

> Requests
![Requests review tab with request KPIs, approval controls and the request table](images/requests_review_en.png)

> Org Owners
![Org Owners tab with the three budget limit options and, per organization, its owners, members, organization budget and the switch that lets owners set member budgets](images/org_budget_access_en.png)

> Audit Log
![Audit Log tab with one readable sentence per change, grouped by day, with category tags, a Failed badge and one row expanded to its details](images/audit_log_en.png)

### Cost Center Owner

Owners can review their center's usage and credit pool, view the administrator-controlled AI Credit Cap, and manage eligible member budgets when the cap is verified as enabled. This screenshot uses illustrative data.

![Cost center owner overview showing a read-only AI Credit Cap, consumed and remaining credits, costs and daily usage](images/cost_center_owner_usage.png)

See the [owner usage and budget guide](docs/USAGE.md#cost-center-owner-portal) for role switching and a screenshot of the member budget editor.

### Organization Owner

GitHub organization owners are read on every Sync Data. Once an administrator enables an organization in **Dashboard > Org Owners** (only possible when the org has an AI credits budget), its owners get the same role selector with org usage and member budget management. A global limit keeps member budgets at or below the organization budget, optionally plus the credit pool of the member's cost center. See the [organization owner guide](docs/USAGE.md#organization-owner-portal). Screenshots use illustrative logins.

People without a GitHub account, such as an assistant, can use the same views with a [budget manager account](docs/USAGE.md#budget-manager-accounts) created by an administrator.

![Organization owner view with the organization budget, the usage scope switch set to all usage by members, and billed usage](images/org_owner_usage_en.png)

---

## Problem & Solution

**Problem**: Enterprises managing hundreds or thousands of Copilot seats across multiple organizations lack unified visibility into usage, waste, and ROI. Manual cost analysis through spreadsheets is time-consuming and error-prone, and AI credit costs are hard to track per-user.

**Solution**: An AI-first FinOps platform built on the GitHub Copilot SDK with:
- **Conversational interface**: Ask questions in natural language, get data-driven answers, and pick the model per message (default Auto)
- **44 custom tools**: Autonomous data analysis via `define_tool()` API including budget and Enterprise Team management
- **Human-in-the-loop**: AI recommends, admin approves before destructive operations
- **Multi-dashboard analytics**: Rich usage, AI credits, budgets, Cost Center and Enterprise Team views
- **Multi-org management**: Multiple PATs, auto-discovery, cross-org analysis

AI Usage also displays the CSV fields `input`, `output`, `cache_read` and `cache_write` as totals, daily trends and model/user details. These metrics are available to admins, regular users viewing their own usage, and cost center owners viewing their authorized center. See the [usage guide](docs/USAGE.md#input-output-and-cache-metrics).

---

## Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│              React Frontend (Vite + TypeScript)                     │
│   AI Chat (SSE) · Dashboard (9 tabs) · Action Panel · Auth         │
└──────────────────────────┬─────────────────────────────────────────┘
                SSE / REST │
┌──────────────────────────┴─────────────────────────────────────────┐
│              FastAPI Backend (Python 3.13+)                         │
│   Copilot SDK AI Engine (46 tools) · Auth · Sync · PAT Manager     │
│   Data Collector · Audit Log · Budget Management                   │
└──────────────────────────┬─────────────────────────────────────────┘
                           │
              GitHub REST API (Seats, Billing, Usage, Metrics, AI Credits, Budgets, Enterprise Teams)
                           │
              JSON Data Store (No database required)
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full architecture diagram, data flow, and project structure.

---

## Key Features

- **Copilot SDK Agentic AI**: 44 custom tools including budget and Enterprise Team management, SSE streaming, session management, and **per-message model selection** (dropdown next to the chat box, dynamically populated from the Copilot SDK; defaults to Auto)
- **Demo Mode**: a switch in the admin's user menu shows every GitHub user as an alias (e.g. *Humble Fox*) and hides avatars, across dashboards, filters, AI chat replies and the Console, for presenting the enterprise's Copilot usage to outsiders. Purely client side, per browser, like the theme
- **Sync Health Alerts**: every sync (manual, scheduled or at startup) first checks each PAT against GitHub. An expired, revoked or blocked token, a PAT that expires within 7 days, or a sync that ended with errors raises a notice at the top of the page with the last successful sync time, so an unattended cron job can never fail silently. A rejected token can be replaced in place from Settings
- **Saved Prompts**: admins save routine analysis questions to a prompt library next to the chat box, then insert or run them in one click; a prompt can be shared read-only with the other admins
- **Budget Management**: UBB (Usage-Based Billing) AI credits budget controls (Universal/Individual user-level, Enterprise, and Cost center: both a shared `cost_center` budget and a per-member `multi_user_cost_center` budget)
- **Analytics Dashboard**: Usage, AI credits, budgets, Cost Center and Enterprise Team dashboards
- **Enterprise Teams**: Full support for [Enterprise Teams](https://docs.github.com/en/rest/enterprise-teams): a dedicated dashboard tab showing per-team seats, adoption, AI spend and estimated seat cost with expandable member rosters, plus an **Enterprise Team filter on Usage Metrics / AI Usage / Usage Report** (including a *No enterprise team* option). Because **no Copilot dataset carries a team field**, OctoFinance syncs the team rosters and joins them onto seats/usage/AI-credit data on the user login, and when a team filter is active the usage aggregates are recomputed from user-level records so the charts stay accurate. Also surfaces seat holders that no team covers, and team members with no seat (unaffiliated enterprise users). Requires a **classic** PAT (`read:enterprise`, or `admin:enterprise` for writes)
- **Cost Center Assignment**: List Copilot users not assigned to any Cost Center, then assign one or many users with confirmation
- **AI credit included usage cap**: Per-cost-center switch for GitHub's `ai_credit_pool_enabled` setting, so a cost center stops at the AI credits its members' licenses already include instead of drawing from the shared enterprise pool. New cost centers created through the AI agent default to **capped**. The dashboard toggle applies optimistically, rolls back with an error if GitHub rejects it, and logs every change to the Console panel and the audit log
- **Cost Center Report Sharing**: Share a per-cost-center HTML report page via a tokenized public link (`/share/cc/{token}`), no OctoFinance account required. Each share can be **public** or **password-protected** (PBKDF2-hashed), and can be updated (change password / switch mode) or disabled at any time from the Cost Centers dashboard. The shared page uses the same template as the Download Report export, plus a top-right Download button to save the report as a standalone HTML file. Share settings are persisted in `data/cc_shares.json`
  ![alt text](images/cc_shares.png)
- **GHE.com (data residency)**: Each data-sync PAT can target github.com or a `<tenant>.ghe.com` host, including SSO and Copilot CLI host settings. See [GHE.com compatibility](docs/GHE_COMPATIBILITY.md)
- **Multi-Org Management**: Multiple PATs, auto-discovery, enterprise support, including enterprises with **no organizations** (Copilot granted purely via Enterprise Teams) via a per-PAT "Include Organizations" toggle; enterprise-level seats/usage/AI-credit data is synced instead, so the dashboard stays fully populated
- **Human-in-the-Loop**: Recommendation → Review → Approve/Reject workflow
- **Real-Time Sync**: Auto-sync, cron scheduling, SSE progress streaming, with **incremental historical merge** so usage data accumulates beyond GitHub's rolling 28-day reporting window instead of being overwritten on every sync. Startup and cron runs also pull the billing report CSVs, so per-user AI credit data stays current unattended
- **Update Notifications**: Every sync (manual, startup or cron) also checks `https://github.com/satomic/OctoFinance/releases/latest` and, if a newer release exists, turns the **Source Code** button into a highlighted **New version vX.Y.Z** link to that release. The check runs detached with a hard **30-second timeout**, so it never blocks or fails a sync; offline / air-gapped deployments simply keep the plain Source Code button. Allowlist **`github.com`** if you want this feature
- **AI Credit Tracking**: Org-level API data, plus per-user detail from the billing report CSVs, pulled automatically through GitHub's [billing reports API](https://github.com/orgs/community/discussions/186162) (on demand or on a schedule), with manual CSV upload still available as a fallback
- **GitHub SSO Login**: Sign in with GitHub (OAuth App) alongside the local admin username/password. Admins get the full platform; every other GitHub user gets a self-service portal scoped to their **own** Copilot seat, activity, AI credit consumption and spend. Configure it in Settings → GitHub SSO (persisted in `data/oauth.json`)
- **Organization Owners**: Owners of each GitHub organization are read on every Sync Data. An administrator can let them manage their members' individual AI credits budgets, per organization (off by default, and only for organizations that have an AI credits budget). Org owners get an organization view with the org budget, usage (billed to the org, or all usage by its members), an AI credits CSV download (several organizations or cost centers can be combined in one file) and a member budget editor; a global limit keeps member budgets at or below the org budget, optionally plus the member's cost center credit pool
- **Budget Manager Accounts**: Let people without a GitHub account (an assistant, a finance team) manage budgets. An administrator creates a username/password account, assigns organizations and cost centers, and chooses edit or view-only access
- **Scheduled Budget Changes**: Change any budget at set times, once, weekly or monthly, and put it back automatically, for example a higher limit for the last days of the month that returns to the original amount on the 1st. Available to administrators, organization owners and budget managers within their limits; runs on the server with retries, a preview and a history
- **Audit Log**: Dashboard → Audit Log records who changed what: sign-ins, PAT/SSO/sync/AI chat settings, syncs and CSV imports, sharing, cost center and org owner changes, budgets and requests, recommendation decisions, and every write made by AI Chat tools. Each change is one readable sentence with a category and a failure badge, filterable by category, user, date and text. Administrators only; secrets are never stored
- **Budget Requests (provisioned for real)**: Non-admin users submit budget requests; admins, or the budget managers and enabled owners of the user's organization, review them and approve with an editable amount. A red badge shows how many are waiting. Approving **creates or updates a real GitHub `user`-scope AI-credit budget** via the Billing Budgets API, not a number that only lives in OctoFinance. Every decision is recorded with its GitHub sync result (created / updated / failed) and is visible in the **Approval History** tab, with a one-click retry for failed syncs. Persisted in `data/budget_requests.json`
- **Current-month switch**: A top-bar toggle flips every dashboard between full history and the running billing cycle. In current-month mode budgets are read **live from the GitHub API**, so admins and users see the real consumed / remaining amount that decides how much allowance is left this month
- **Personal budget view**: Regular users see their own effective budget (individual, or the universal fallback) with live `consumed_amount`, plus every cost center they belong to and that cost center's budget
- **Security**: Cookie auth, PBKDF2 hashing, role-based API gating (non-admins can only reach `/api/me/*` and `/api/budget-requests`), an admin-only audit log of every change
- **i18n**: 8 languages via a dropdown selector: English, 简体中文, 繁體中文, 日本語, 한국어, हिन्दी, Tiếng Việt, ไทย. The initial language is auto-detected from the browser; each locale lives in its own file under `frontend/src/locales/`
- **Theming**: Dark and Light modes

See [docs/FEATURES.md](docs/FEATURES.md) for detailed feature descriptions and full API reference.

---

## Docker Reference

OctoFinance ships as self-contained images: backend + pre-built React frontend + GitHub Copilot CLI (standalone binary, no Node.js runtime needed). The default image `ghcr.io/satomic/octofinance` contains the Go backend ([Dockerfile-go](Dockerfile-go)); `ghcr.io/satomic/octofinance-python` contains the Python backend ([Dockerfile](Dockerfile)). Both use port `8000`, the same `/app/data` volume and the same environment variables below. Images are published to GitHub Container Registry (GHCR) on every release tag. See [Quick Start](#option-a-docker-recommended) for the run command and [Upgrading from an older version](#upgrading-from-an-older-version) for moving to a new release.

### Configuration

| Item | Description |
|------|-------------|
| Port `8000` | HTTP port serving both the web UI and the API |
| Volume `/app/data` | **Required for persistence.** Holds all runtime state: admin credentials (`auth.json`), PATs (`pats.json`), OAuth config (`oauth.json`), sessions, budget requests, synced GitHub data (one `_latest.json` per category/org, with no per-sync snapshots, so the directory does not grow over time), and logs. See [Where your data actually lives](#where-your-data-actually-lives) for named-volume vs. host-directory mounts |
| Env `COPILOT_GITHUB_TOKEN` | Optional when a token is saved in **Settings → AI Chat (Copilot)**, which takes precedence. Token used to authenticate the **Copilot CLI / SDK** ([docs](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)). Must be a **fine-grained PAT** (`github_pat_…`) owned by a **personal account** with an active Copilot subscription and the **Copilot Requests: Read** account permission. **Classic PATs (`ghp_…`) are not supported.** OAuth (`gho_…`) and GitHub App user tokens (`ghu_…`) also work |
| Env `GH_TOKEN` / `GITHUB_TOKEN` | Standard GitHub CLI token env vars, same purpose as `COPILOT_GITHUB_TOKEN`, lower precedence |
| Env `COPILOT_CLI_PATH` | Pre-set to `/usr/local/bin/copilot` inside the image; do not override |
| Env `GITHUB_OAUTH_CLIENT_ID` | Optional. GitHub OAuth App client ID for SSO login (can also be set in Settings → GitHub SSO) |
| Env `GITHUB_OAUTH_CLIENT_SECRET` | Optional. GitHub OAuth App client secret for SSO login |
| Env `GITHUB_OAUTH_CALLBACK_URL` | Optional. Overrides the auto-detected OAuth callback URL (`<origin>/api/auth/github/callback`) |
| Env `GITHUB_OAUTH_HOST` | Optional. Host of the OAuth App for SSO: `github.com` (default) or `<tenant>.ghe.com` (can also be set in Settings → GitHub SSO) |
| Env `COPILOT_GH_HOST` | Optional. Host the Copilot CLI authenticates against, e.g. `<tenant>.ghe.com` for GHE.com. Usually not needed: when `COPILOT_GITHUB_TOKEN` was issued on a GHE.com host that OctoFinance knows (a PAT host or the SSO host), the host is detected automatically. Setting it overrides detection; the **Host** field in Settings → AI Chat (Copilot) overrides both |

### Outbound network access

| Host | Purpose | Required? |
|------|---------|-----------|
| `api.github.com` | All data sync: seats, billing, usage, metrics, AI credits, cost centers, budgets, enterprise teams | **Yes** |
| `api.githubcopilot.com` (and the endpoints the Copilot CLI uses) | AI chat via the Copilot CLI / SDK | Only for the AI chat |
| `github.com` | Release version check (`/releases/latest`) driving the update notification | No, skipped gracefully after a 30s timeout |

An air-gapped deployment with none of these reachable still starts and serves whatever was previously synced; only live data, chat and update notifications are unavailable.

**Separation of concerns**:

- **Data-sync PATs** (org-admin PATs used to pull seats/usage/billing from the GitHub API) are configured **via the web UI only** (Settings → PAT Manager) and persisted in `/app/data/pats.json`. They are *not* configurable through Docker environment variables.
- **The Copilot CLI / SDK token (AI chat)** can be set in the web UI under **Settings → AI Chat (Copilot)** or through Docker env vars. The container is headless, so interactive `copilot` login is not possible; use a fine-grained PAT from a Copilot-subscribed personal account. Resolution order:
  1. Token saved in **Settings → AI Chat (Copilot)** (stored in `/app/data/copilot_chat.json`)
  2. `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN` environment variables
  3. Fallback: the first fine-grained PAT configured in the PAT Manager (only works if its owner has a Copilot subscription and the `Copilot Requests` permission)

  The host (github.com or `<tenant>.ghe.com`) comes from the **Host** field in the same Settings section, then `COPILOT_GH_HOST` / `GH_HOST`, then automatic detection. The section also shows which account and host chat is signed in as, and why it fails (for example a rejected token or a Copilot policy 403).



> **Notes**
> - The container runs as non-root user `octofinance` (UID 1000). If you bind-mount a host directory on Linux, make sure it is writable by UID 1000 (`chown -R 1000:1000 ./data`).
> - The token used for Copilot CLI auth must be a **fine-grained PAT with the `Copilot Requests` account permission**, owned by a personal account with an active Copilot subscription. A classic PAT will fail authentication. Without it the AI chat will not work (data sync and dashboards still will).
> - PATs and billing data live in `/app/data`. Never publish an image or volume containing this directory.
> - Changes to token env vars require recreating the container (`docker rm -f octofinance` + `docker run ...`).

### Build locally

```bash
# Go backend image (Dockerfile-go) -> octofinance-go:dev
./scripts/docker-build-go.sh
./scripts/docker-build-go.sh v2.1.0
PLATFORM=linux/amd64 ./scripts/docker-build-go.sh

# Python backend image (Dockerfile) -> octofinance:dev
./scripts/docker-build.sh

# Build with a specific tag
./scripts/docker-build.sh v2.1.0

# Cross-build for another platform
PLATFORM=linux/amd64 ./scripts/docker-build.sh
```

### Release via GitHub Actions

Pushing a tag triggers [.github/workflows/docker-publish.yml](.github/workflows/docker-publish.yml), which builds the **Go backend** image from [Dockerfile-go](Dockerfile-go) for `linux/amd64` + `linux/arm64` and pushes it to GHCR:

```bash
git tag v2.1.0
git push origin v2.1.0
# → publishes ghcr.io/<owner>/<repo>:v2.1.0, :2.1.0, :2.0, :2 and :latest (Go backend)
```

Every tagged build also updates the `latest` tag. To publish the Python backend image, run the workflow manually (**Actions → Build and Publish Docker Image → Run workflow**), pick the release tag and `backend: python`; it is pushed as `ghcr.io/<owner>/<repo>-python` with the same tags, so it never overwrites the default image.

> **Image internals**: each image bundles the standalone Copilot CLI binary and points its SDK at it via `COPILOT_CLI_PATH`, so no CLI download happens at container runtime. Both images take the **latest** Copilot CLI release and the **latest** Copilot SDK at build time (the build log prints both versions). Pin them for a reproducible build or a rollback: for the **Go image** with `--build-arg COPILOT_CLI_VERSION=1.0.93 --build-arg COPILOT_SDK_VERSION=v1.0.17` (`COPILOT_SDK_VERSION=go.mod` keeps the version in `backend-go/go.mod`), for the **Python image** with `--build-arg COPILOT_CLI_VERSION=1.0.93 --build-arg COPILOT_SDK_VERSION=1.0.17` (`github-copilot-sdk` on PyPI). CLI and SDK must speak the same SDK protocol version (currently v3); the SDK checks it at startup. The Go image is based on `debian:bookworm-slim` with the static Go binary at `/app/bin/octofinance-go` (about 115 MB compressed); both images run as UID 1000.

---

## Documentation

| Document | Description |
|----------|-------------|
| **[English Complete User Guide](docs/USER_GUIDE_EN.md)** | Full administrator, cost center owner and regular-user workflows with English light-theme screenshots |
| **[中文完整使用指南](docs/USER_GUIDE_CN.md)** | 按管理员、成本中心负责人、普通用户分章，配套步骤、权限说明与共用截图 |
| [docs/USAGE.md](docs/USAGE.md) | Usage guide: UI walkthrough, chat examples, dashboard |
| [docs/FEATURES.md](docs/FEATURES.md) | Detailed features, tool catalog, API reference |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture diagram, data flow, tech stack, project structure |
| [docs/SECURITY.md](docs/SECURITY.md) | Responsible AI notes, security considerations |
| [AGENTS.md](AGENTS.md) | Custom instructions & agent configuration |

---

*Built with the [GitHub Copilot Python SDK](https://github.com/github/copilot-sdk)*
