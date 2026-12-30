# OctoFinance — Feature Details & API Reference

> Applies to **v2.5.0**.

## Copilot SDK Agentic AI (Core)

- **44 custom tools** registered via `define_tool()` from `github-copilot-sdk`
- **Session management** with resume capability across backend restarts
- **Streaming responses** via SSE (Server-Sent Events)
- **Tool transparency**: real-time tool execution indicators in the chat UI
- **Multi-turn conversations**: context preserved across messages within a session
- **Model selection**: a dropdown next to the chat input lists the models the Copilot account can actually use, fetched live from the SDK (`models.list`). The default is **Auto** (Copilot picks); choosing a model calls `session.set_model()` so it applies from the next message onward, and switching back to Auto resets the session to Copilot's `auto` model
- **Saved prompts**: a prompt library for routine questions (see [Saved Prompts](#saved-prompts))
- **Copilot Skills**: the SDK discovers markdown-defined skills from `.github/skills/` inside each session working directory

> **Auth fallback** — if the configured Copilot token (`COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN`, or the first UI-configured PAT) is rejected, the engine falls back to the Copilot CLI's own logged-in user instead of leaving every request failing with *Not authenticated*.

### Tool Catalog

| Category | Tool | Description |
|----------|------|-------------|
| **Seats** (4) | `get_all_seats` | Get seat assignments with activity info |
| | `find_inactive_users` | Find users inactive for N days with cost impact |
| | `remove_user_seat` | Remove seats (auto-detects org vs. team assignment) |
| | `add_team_member` | Add user to team for Copilot access |
| **Usage** (10) | `get_usage_report` | Org-level usage from cached data |
| | `get_users_usage_report` | User-level usage from cached data |
| | `get_metrics_detail` | Detailed metrics (legacy API) |
| | `get_ai_credit_usage` | Org-level AI credit breakdown from cache |
| | `get_user_ai_usage` | Per-user AI usage from the ingested billing report CSV |
| | `get_model_routing` | Manual / Auto / Copilot Fusion routing of hosted requests, with AI credits per mode |
| | `get_byok_usage` | Local BYOK usage in Copilot CLI and the Copilot app |
| | `fetch_org_usage_report` | Live org-level usage from GitHub API |
| | `fetch_org_users_usage_report` | Live user-level usage from GitHub API |
| | `fetch_ai_credit_usage` | Live AI credit data from GitHub API |
| **Billing** (2) | `get_cost_overview` | Cost overview: seats, waste, utilization |
| | `calculate_roi` | ROI metrics: cost per user, acceptance rate |
| **Actions** (3) | `batch_remove_seats` | Batch seat removal with audit logging |
| | `record_recommendation` | Create recommendation for admin review |
| | `get_recommendations` | Retrieve pending/approved/rejected recommendations |
| **Cost Centers** (8) | `get_synced_enterprise_data` | Enterprise + cost center data from the last sync |
| | `list_cost_centers` | List enterprise cost centers |
| | `create_cost_center` | Create a cost center. `ai_credit_pool_enabled` (AI credit included usage cap) defaults to **true** |
| | `get_cost_center` | Get one cost center with members |
| | `update_cost_center` | Rename a cost center and/or toggle its AI credit included usage cap |
| | `delete_cost_center` | Delete a cost center |
| | `add_cost_center_resources` | Add users/orgs/repos to a cost center |
| | `remove_cost_center_resources` | Remove resources from a cost center |
| **Budgets — UBB** (7) | `get_all_budgets` | List budgets for an enterprise/org, filterable by scope |
| | `get_budget_detail` | Get a single budget by ID |
| | `create_user_budget` | Create a universal or individual user budget |
| | `create_cost_center_budget` | Create a `cost_center` (shared) or `multi_user_cost_center` (per member) AI-credit budget, resolving the cost center by name or ID |
| | `update_budget` | Change budget amount / hard-limit flag |
| | `delete_budget` | Delete a budget |
| | `batch_create_user_budgets` | Create individual budgets for many users at once |
| **Enterprise Teams** (11) | `list_enterprise_teams` | List enterprise teams with member counts and assigned orgs |
| | `get_enterprise_team` | One team's full detail including its member roster |
| | `get_user_enterprise_teams` | Which enterprise teams a given user belongs to |
| | `get_enterprise_team_copilot_usage` | Per-team seats, members without a seat, active members, interactions, estimated seat cost |
| | `create_enterprise_team` | Create a team (description, IdP group, org assignment mode) |
| | `update_enterprise_team` | Rename / change description, org mode or notifications |
| | `delete_enterprise_team` | Delete a team and its IdP mappings |
| | `add_enterprise_team_organizations` | Assign a team to organizations |
| | `remove_enterprise_team_organizations` | Unassign a team from organizations |
| | `add_enterprise_team_members` | Bulk add users to a team |
| | `remove_enterprise_team_members` | Bulk remove users from a team |

> Enterprise team endpoints accept **classic PATs only** — `read:enterprise` for reads, `admin:enterprise` for writes. Fine-grained and GitHub App tokens are rejected by GitHub.

## Saved Prompts

Admins who run the same multi-dimensional analyses again and again can keep those questions in a prompt library instead of retyping them.

- **Save** the text in the chat box with the **Save** button next to it, or hover one of your own sent messages and click its **Save** tag. The title is optional and defaults to the start of the prompt
- **Reuse** from the **Prompts** button left of the chat box: search the library, click a prompt to put it in the input box (edit it before sending), or click **Run** to send it straight away with the selected model. Saved prompts also appear as chips on the empty-chat welcome screen
- **Order**: most recently used first, so routine prompts stay at the top
- **Sharing**: tick *Share with other admins* to make a prompt visible to every admin. Others can insert and run it (shown as *Shared by &lt;login&gt;*) but only the admin who saved it can edit or delete it
- **Storage**: server side in `data/saved_prompts.json`, keyed by the admin's login, so the library follows the admin across browsers and devices and is kept with the rest of `data/` in backups and Docker volumes
- **Access**: admin-only, like the chat itself. Limits: 80 characters for the title, 8,000 for the prompt

![Saved Prompts library above the chat box](../images/saved_prompts_library_en.png)

## Authentication & Roles

Two sign-in paths, both landing on the same session model:

- **Local admin** — username/password, PBKDF2-SHA256 (100,000 iterations), created on first visit. Stored in `data/auth.json`.
- **Budget manager accounts** — username/password for people without a GitHub account, created by an administrator and limited to assigned organizations and cost centers. Stored in `data/budget_managers.json`.
- **GitHub SSO** — standard OAuth App flow (`/api/auth/github/login` → GitHub → `/api/auth/github/callback`). Configured in **Settings → GitHub SSO** or via `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` / `GITHUB_OAUTH_CALLBACK_URL`. Stored in `data/oauth.json`.

| Role | How it is determined | Scope |
|------|----------------------|-------|
| **Administrator** | Local login, a GitHub login on the admin allow-list, or the owner of any configured PAT | Full platform, identical for local and SSO logins |
| **Regular user** | Any other GitHub account | Personal portal only — their own data plus budget requests |
| **Cost center owner** | A regular user an administrator marked as owner of a cost center | Personal portal plus that center's usage and member budgets |
| **Organization owner** | A GitHub owner of an organization, after an administrator enables the organization | Personal portal plus that organization's usage and member budgets |
| **Budget manager** | An account created in OctoFinance, no GitHub account needed | Owner views of the assigned organizations and cost centers, edit or view-only; no personal portal |

Role enforcement is server-side in `main.py`'s auth middleware: non-admins may only reach `/api/auth/*`, `/api/me/*` and `/api/budget-requests`; everything else returns `403`. Budget manager accounts only reach `/api/auth/*`, `/api/me/owned-*` and the help assistant, and only `/api/auth/*` until the initial password is replaced. Setting **Allow any GitHub user to sign in** to off restricts login to admins and PAT owners.

Sessions are JSON-persisted in `data/auth_sessions.json` and re-read from disk on a cache miss, so a backend restart does not log everyone out and multiple uvicorn workers sharing a data directory see the same sessions. OAuth CSRF state lives in `data/auth_oauth_states.json` for the same reason.

## Self-Service User Portal

Regular users signing in with GitHub get a portal scoped strictly to themselves:

- **My seats** — every org where they hold a Copilot seat, with plan, team, assignment date, last activity, days inactive and per-seat cost (de-duplicated per org)
- **My activity** — interactions, code generation vs. acceptance, acceptance rate, active days, plus per-feature, per-model, per-IDE and per-language breakdowns with a daily trend
- **My AI credits** — daily consumption trend and per-model breakdown with cost, and quota usage against the plan allowance
- **My billed usage** — per-SKU gross/net amounts
- **My budget** — the budget that actually applies to them (individual, or the universal fallback) with live `consumed_amount` / remaining straight from the GitHub Billing Budgets API
- **My cost centers** — every cost center they belong to, how they joined (User / Org / Team), whether the AI credit pool is enabled, and that cost center's budget with consumption

## User Requests (applied for real)

Regular users can raise two kinds of request. Administrators review both; budget requests can also be reviewed by whoever manages the budgets of the requester's organization. Approving applies the change against the real GitHub API.

### Budget requests

| Step | Behaviour |
|------|-----------|
| **Submit** | A user files an amount plus an optional org and a justification. GitHub Copilot budgets run on a **single monthly billing cycle**, so there is no period to choose — the amount is the monthly allowance |
| **Review** | Admins see all requests in **Dashboard → Requests**, filter by status, edit the approved amount inline, and add a comment |
| **Review by organization** | Enabled organization owners and *Can edit* budget manager accounts see the budget requests of their organizations' members in the **Requests** tab of the organization view. Approving follows the same checks as setting a member budget (live role and membership, organization budget, budget limit); if GitHub does not accept the budget, the request stays pending. *View only* accounts see the requests but cannot decide |
| **Notify** | A red badge counts the requests waiting: on **Dashboard** and its **Requests** tab for administrators, on **Review requests** in the top bar, the role selector and the **Requests** tab for organization owners and budget managers. It refreshes every minute, on window focus and after each decision |
| **One decision** | The first decision counts. A second reviewer is told that the request was already reviewed |
| **Approve** | Creates or updates a real GitHub `budget_scope: "user"`, `ai_credits` budget via `POST`/`PATCH /enterprises/{slug}/settings/billing/budgets`. Enterprises are preferred over organizations because that is where Copilot budgets are administered |
| **Verify** | The sync result (`created` / `updated` / `failed` / `skipped`) plus budget ID and entity are stored on the request and shown as a badge to both admin and requester |
| **Recover** | A failed sync can be retried with one click (`/api/budget-requests/resync`). Unticking *"Apply the change to GitHub on approve"* records an approval without touching GitHub |

The budget is personal (`user` scope), so cost centers are deliberately not part of this request — they have their own request type below.

### Cost center requests

| Step | Behaviour |
|------|-----------|
| **Submit** | A user picks the cost center they should belong to from a dropdown, pre-selected with their current one. **GitHub assigns each user to at most one cost center**, so this is a single choice; picking `Unassigned` removes them from their current one |
| **Inherited membership** | A user who lands in a cost center because their whole *organization* or *team* is a resource of it is shown read-only — that membership cannot be changed per user, so it is excluded from the dropdown |
| **Approve** | Calls `POST /enterprises/{slug}/settings/billing/cost-centers/{id}/resource` to assign the user. GitHub moves them out of their previous cost center automatically and reports it in `reassigned_resources`; leaving without joining uses the matching `DELETE` |
| **Verify** | The result (`applied` / `partial` / `failed` / `noop` / `skipped`) with the from → to move is stored on the request and badged in the UI |

### Shared

An **Approval History** tab renders a flat, newest-first trail of every submission, approval, rejection, amount change and re-sync, each with its request type and GitHub outcome.

Both types require the **data-sync PAT** to carry the `manage_billing:copilot` scope. (This is separate from the Copilot CLI token used for the AI chat, which must be a fine-grained PAT with the **Copilot Requests** account permission.) All records live in `data/budget_requests.json`.

## Scheduled Budget Changes

A plan changes one budget at set times and can put it back automatically, for example $300 for the last days of the month and the original amount again on the 1st.

- **Where**: **Dashboard → Budgets** for administrators (every enterprise budget, plus users without an individual budget yet), and **Settings** in the organization view for organization owners and *Can edit* budget managers (their members, and the organization budget while an administrator allows changing it)
- **Steps**: up to 12 per plan. Each sets an amount or goes **back to the original amount**, which is the amount found right before the plan first changed the budget. If the user had no individual budget, going back removes the one the plan created
- **Repeat**: once (starting now or at a set time), every week, or every month (day 1 to 31, the last day, or up to 9 days before it; short months use their last day). An optional last start date ends a repeating plan; a cycle that has begun is always finished
- **Time zone**: per plan. GitHub counts usage per UTC month, so monthly plans default to UTC. The dialog previews the next changes in the reader's own time zone
- **One plan per budget**, so two plans cannot restore each other's temporary amounts. The next change is shown beside the amount and in the dialogs that change the budget by hand
- **Execution**: the backend checks every 20 seconds, without a browser or a sync. After downtime only the latest overdue step runs and earlier ones are listed as missed. A failed step is retried after 1, 5, 15, 30 and then every 60 minutes until the next step is due
- **Rights**: an owner's plan is checked again on GitHub whenever it raises a budget. If the person lost access or the limit became lower, that step is skipped; lowering or restoring always runs. Plans made by administrators are read-only for owners
- **Pause, resume, delete**: a resumed plan catches up with the step that should apply by then. Deleting a plan that currently holds a changed amount offers to restore the original one first
- Every plan keeps the results of its last 50 steps, and every change is in the Audit Log. Stored in `data/budget_schedules.json`

![Scheduling a month-end increase for a member](../images/budget_schedule_dialog_en.png)

![The plan with its next change and history](../images/budget_schedule_list_en.png)

## Current-Month Switch

A top-bar toggle flips every dashboard between **All Time** and **Current Month**:

- Usage, AI credit and spend figures are filtered to the running billing cycle
- Budgets are fetched **live from the GitHub API** rather than the last sync, so consumed and remaining amounts are the real ones that decide how much allowance is left this month
- The backend forces live mode for `period=current_month` regardless of what the client requests, so the number can never be stale

## Analytics Dashboards

The dashboard is split into eight tabs.

| Tab | Contents |
|-----|----------|
| **Usage Metrics** | Active user trends (MAU/WAU/DAU), code productivity & acceptance rate, feature usage, language distribution, model & AI credits, IDE distribution, seat management, top active users |
| **AI Usage** | Fetched or uploaded AI-credit CSV: daily trend, model/org/cost-center breakdowns, per-user table with quota bars, plus input/output/cache totals, trends and model/user details |
| **Usage Report** | Uploaded usage-report CSV: daily trend, product/SKU/org/cost-center breakdowns, per-user table |
| **Cost Centers** | Cost centers with members and resources, user → cost center mapping, downloadable and shareable HTML report |
| **Unassigned Users** | Copilot seat holders not in any active cost center, with bulk assignment |
| **Enterprise Teams** | Per-team Copilot adoption and cost, expandable member rosters, and seat holders no team covers |
| **Budgets** | All enterprise budgets by scope, with amount, **consumed**, **remaining** and usage %, live-refreshable from GitHub, plus the [scheduled changes](#scheduled-budget-changes) |
| **Requests** | Budget request review + approval history (admins only) |

## Enterprise Teams

[Enterprise Teams](https://docs.github.com/en/rest/enterprise-teams) group users at the enterprise level, independently of organizations, and can hold Copilot Business licenses directly — including users who belong to no organization at all.

**The join problem.** No Copilot dataset carries an enterprise-team field: seats, usage reports, legacy metrics and both CSV exports have organization and cost-center columns, but nothing that identifies a team. (GitHub denormalizes `cost_center_name` into the CSVs; it does not do the same for teams.) OctoFinance therefore syncs the team rosters itself and joins them against every other dataset **on the user login**.

- **Sync** — `GET /enterprises/{ent}/teams`, plus each team's `/memberships` and `/organizations`, stored as `data/enterprise_teams/{slug}_latest.json`. The file carries both the team list and a `member_index` (`login → [team_slug]`) so lookups do not have to rescan every roster. Runs as part of a full sync, or on its own via `POST /api/sync/dataset/enterprise_teams`
- **Dashboard tab** — per team: members, seats, members without a seat, active members, interactions, AI credit cost and estimated monthly seat cost. Expanding a team shows each member's seat status, organizations, interactions, active days, AI spend and last activity. A separate section lists **seat holders that no enterprise team covers** — the blind spot of team-based reporting
- **Cross-dashboard filter** — Usage Metrics, AI Usage and Usage Report all gained an **Enterprise Team** filter, including a **(No enterprise team)** option for users that belong to no team
- **Seat attribution** — where GitHub *does* report a team, it appears in `assigning_team` with `type: "enterprise" | "organization"`, so a seat granted through an enterprise team is distinguishable from an org-team seat

> **Team members can legitimately exceed matched seats.** Enterprise teams may contain unaffiliated users who belong to no organization, and those users never appear in any org's seat data. The dashboard reports them as *members without a seat* rather than silently dropping them.

### Filtering by team

The org-level usage report is pre-aggregated and has no user dimension, so it cannot be sliced by team. When a team filter is active the Usage Metrics dashboard is **recomputed from the user-level report** instead — daily trend, feature/model/IDE/language breakdowns are rebuilt from per-user records, DAU/WAU/MAU become distinct-user counts over trailing 1/7/28-day windows, KPIs are derived from the team's own seats, and AI credit detail comes from the per-user CSV rather than the model-aggregated cache.

### What is not available

GitHub's [enterprise-team model policy targeting](https://github.blog/changelog/2026-07-31-enterprise-teams-model-policy-targeting-in-public-preview/) (assigning *Optional* models to specific teams) is **UI-only**. A full scan of GitHub's published OpenAPI description contains no model-policy endpoint at any level, so OctoFinance cannot read or manage per-team model availability.

## Update Notifications

Every data sync — manual, startup auto-sync or cron — also kicks off a **release version check**.

| Aspect | Behaviour |
|--------|-----------|
| **How the version is resolved** | A single `GET https://github.com/satomic/OctoFinance/releases/latest`, which GitHub redirects to `/releases/tag/<version>`. The tag is read from the redirect target — no GitHub API call, no token, no rate limit |
| **Comparison** | The resolved tag is compared numerically against `APP_VERSION` (leading `v` ignored) |
| **UI** | When a newer release exists, the **Source Code** button in the status bar becomes a highlighted **New version vX.Y.Z** button linking straight to that release page. Shown to admins and to regular users in the self-service portal |
| **Non-blocking** | The check is fired as a detached asyncio task; the sync never waits for it and never fails because of it |
| **Timeout** | Hard ceiling of **30 seconds** for the whole check (connect + redirects). On timeout the task is cancelled and the state records the error |
| **Offline / air-gapped** | A failed or timed-out check simply leaves `latest_version: null` and `update_available: false`, so the button stays a plain Source Code link. Nothing is retried until the next sync |
| **State** | Held in memory only (`current_version`, `latest_version`, `update_available`, `release_url`, `checked_at`, `error`) and exposed on `/api/health` and `/api/auth/status` |

> **Network allowlist** — the only host this feature contacts is **`github.com`** (specifically `https://github.com/satomic/OctoFinance/releases/latest` and the `/releases/tag/*` redirect target). If your deployment restricts egress and you want update notifications, allow that host; otherwise the feature degrades silently and everything else keeps working.

## Multi-Organization Management

- Support for **multiple GitHub PATs** with label management
- **Auto-discovery** of all organizations and enterprises per PAT
- **Auto-detection** of Copilot plan type (Business $19/seat vs. Enterprise $39/seat)
- **Cross-org filtering** in dashboards with multi-select dropdowns
- **Enterprises without organizations** — some enterprises grant Copilot access purely via Enterprise Teams with zero organizations underneath. Each PAT has an **"Include Organizations"** toggle (default on); when disabled, organization discovery/sync is skipped for that PAT and enterprise-level Copilot data is synced instead (seats via `GET /enterprises/{ent}/copilot/billing/seats`, usage/user usage reports, and AI credit usage). This data is stored under a pseudo-org key so it flows through the existing dashboard aggregation unchanged — the Organizations list stays empty (as expected) while KPIs/charts remain fully populated. Since GitHub has no enterprise-wide billing overview endpoint, seat KPIs (active/inactive, plan type) are synthesized from the seats list

## Demo Mode

For showing the enterprise's Copilot usage to people outside the company without revealing who uses it.

- **Switch**: user menu (top right) → **Demo mode** → On / Off. Administrators only. Like the theme it is a per-browser setting kept in `localStorage`: nothing changes on the server or for other admins, and a **Demo mode** badge in the status bar shows it is on. Switching reloads the page so all data is fetched again
- **What is replaced**: every GitHub user name becomes an alias such as *Humble Fox* or *Misty Swan*, and display names (e.g. on budget requests) map to the same alias. Avatars are hidden. This covers every dashboard tab, charts, filters, tooltips, settings, sessions, saved prompts, AI chat replies (also while they stream) and the Console
- **Still usable**: filtering by an alias, or naming one in the chat ("How many credits did Humble Fox use?"), works because the browser maps the alias back to the real login before the request leaves it; the AI and the backend only ever see real logins
- **How**: the browser wraps `fetch` and rewrites every `/api` response (JSON and SSE) before any component sees it, so new pages are covered automatically. Which strings are users comes from `GET /api/data/user-roster`, built from seats, usage, billing CSVs, Enterprise Teams, cost centers, budgets, requests, cost center owners, organization owners and members, PAT owners and SSO admins, so organization names are not touched. Aliases are derived from a random per-browser salt: stable while presenting, not reversible by hashing known logins
- **Not covered**: the cost center report ZIP download is disabled in demo mode (its HTML reports are generated on the server with real names); public share pages are unaffected; names an admin typed into free text (cost center or team names) stay as written; bot accounts (`…[bot]`) keep their names; a login that is an everyday word (e.g. `test`) is only replaced where it stands alone, not inside sentences

![User menu with Demo mode turned on and the Demo mode badge in the status bar](../images/demo_mode_menu_en.png)

## Sync Health Alerts

Scheduled syncs run unattended. Before this, a PAT that expired or lost a permission only produced lines in the Console, the sync still reported success, and the dashboards quietly showed old data. Now the outcome of every sync is kept and shown to admins.

- **Token check before every sync**: each run (Sync Data, the cron schedule, startup, the AI chat's `sync_data` tool, PAT changes) starts by calling `GET /user` with every PAT. The result is stored on the PAT:

  | State | Meaning | Notice |
  |-------|---------|--------|
  | `invalid` | HTTP 401: the token expired or was revoked | Red |
  | `forbidden` | HTTP 403: SSO authorization, policy or rate limit | Red |
  | `unreachable` | GitHub could not be reached (retried once first, so a single network blip is ignored) | Red |
  | `expiring` | Valid, but GitHub's `github-authentication-token-expiration` header says it expires within 7 days | Amber |
  | `ok` | Valid | None |

  The tokens are also checked at startup when *Auto Sync on Startup* is off, so a bad token is reported right away. A PAT whose discovery failed at startup is discovered again once its token works, instead of leaving later syncs covering no organizations.
- **Run outcome**: a run that logs any `[ERROR]` line is recorded as *failed* (even if other datasets synced), with its trigger, time, error count and first errors. The last run and the **last successful sync** time are persisted in `data/sync_status.json`, so they survive restarts.
- **Notice**: admins see a banner under the status bar listing the rejected PATs, the last failed run and when data was last synced successfully, with **Fix in Settings**, **View Console** and **Dismiss**. Dismissing hides the notice until the next failed check or run.
- **Fix in place**: in Settings each PAT shows its state as a badge, and **Replace token** swaps the token without re-adding the PAT (label, host, enterprise slugs and settings are kept). The new token is checked first; a rejected one is refused and the old token stays.

![Sync health notice for a rejected PAT and a failed scheduled sync](../images/sync_alert_failed_en.png)

## Organization Owners

- Each organization's owners (GitHub `admin` role) and members are read on every Sync Data (dataset `org_owners`, also refreshable on its own); a failed lookup keeps the previous snapshot
- **Dashboard → Org Owners** lists every organization with its owners, members, enterprise and organization AI credits budget. A per-org switch, **off by default**, lets the org's owners set member budgets; it can only be turned on when the org is in an enterprise and has an organization-scope AI credits budget on GitHub (checked live)
- A global budget limit for the budgets owners set: no limit, the organization budget (**default**, organization owners only; the smallest one when several apply), or the organization budget plus the credit pool of the member's cost center (organization and cost center owners). The pool counts at $0.01 per credit and only while the center's AI Credit Cap is on
- Org owners pick the organization in the same role selector as cost center owners. The view shows the org budget, usage with a scope switch (**Billed to this org**, which matches the bill and the org budget, or **All usage by members**, whichever org is billed), and a member budget editor
- Every budget save re-checks on GitHub that the user is still an active org owner, the target an active member, and the org budget still exists and the limit, including the live credit pool when it counts, is not exceeded. Budgets are enterprise-level individual budgets; when several owners or administrators change the same member, the latest save applies
- **May change the org budget** (per organization, off by default) lets the organization's owners and its *Can edit* budget managers change the amount of the organization budget. Each change is audited with the old and new amount
- **Download AI credits CSV** at the top of the organization owner and cost center owner views exports the rows behind the view (one per user, day and model, GitHub's report columns) for the selected period and scope. Users with several organizations, or several cost centers, can combine any or all of them in one file, each row listed once. Rows billed to organizations that are not in the file carry no repository name
- **Custom period**: next to All Time / Current Month, the personal portal offers one of the last 24 months or any date range for the usage figures and the download. Budgets and credit pools always show their current state
- **Budget manager accounts** (same tab) let people without a GitHub account use the owner views: per account **Can edit** or **View only**, assigned organizations and cost centers, one-time initial password, lockout after 5 failed sign-ins, immediate sign-out on disable, reset or delete
- Settings live in `data/org_owner_settings.json`; snapshots in `data/org_owners/{org}_latest.json`

## Audit Log

- **Dashboard → Audit Log** (administrators only) records who changed what and when: sign-ins (including failures), sign-out, SSO/PAT/sync/AI chat settings, manual syncs, CSV upload and fetch, report sharing, cost center owners, AI Credit Cap and assignments, org owner access and budget limit, budgets set by owners, budget requests, scheduled budget changes and their execution, recommendation decisions, and every write made by an AI Chat tool (tool, arguments, outcome and the signed-in user)
- Each change is shown as one sentence in the UI language, grouped by day, with a category tag and a red **Failed** badge; expand a row for labeled details and the raw entry. Filter by category, user, date range and text
- Text under secret-looking keys (token, password, secret) is masked before writing. Stored in `data/audit_log.json`

## Cost Center Report Sharing

- Per-cost-center HTML report, shareable via a tokenized public link (`/share/cc/{token}`) with no OctoFinance account required
- Each share is either **public** or **password-protected** (PBKDF2-hashed)
- Shares can be updated (change password / switch mode) or disabled at any time
- The shared page offers a Download button producing a standalone HTML file
- Share settings persist in `data/cc_shares.json`

## Real-Time Data Synchronization

- **Auto-sync on startup** (configurable)
- **Cron-based scheduling** (e.g., `*/30 * * * *` for every 30 minutes)
- **Unattended runs also fetch the billing report CSVs** — startup and cron syncs run the JSON sync and then the same job as the **Fetch CSV** button, so per-user AI credit data stays current without manual clicks (~5-7 min extra). The **Sync Data** button stays JSON-only so it remains fast. Overlapping cron ticks are skipped rather than queued
- **SSE streaming** of sync progress to the frontend
- **Per-organization** and **per-dataset** sync capability
- **Dual-write**: syncs to both the global data store and the per-session working directory
- **Incremental historical merge**: GitHub's usage-metrics and legacy-metrics endpoints always return a rolling window (e.g. the latest 28 days), so a naive overwrite could never show data older than that window even with daily syncs. `_latest.json` is merged day-by-day (or day+user, or date, depending on category) with the previously synced data — the newest sync always wins on overlapping days, while older days no longer covered by the API window are preserved
- **Single-file storage**: each category/org is stored as exactly one `_latest.json`, written via a temp file and atomic replace. Per-sync timestamped snapshots are no longer produced, and any left over from earlier versions are removed on startup, so `data/` no longer grows without bound

## Human-in-the-Loop Operations

- AI generates **recommendations** with estimated cost savings
- Recommendations stored in the **Action Panel** for admin review
- **Approve & Execute** or **Reject** workflow
- **Intelligent seat removal**: auto-detects org-level vs. team-level assignment and uses the correct API
- **Audit logging** for all executed operations

## AI Credit Analytics

- **Org-level AI credit** tracking via the GitHub Billing API (UBB)
- **Per-user AI usage** from the detailed billing report CSV, either pulled automatically through the billing reports API or uploaded by hand from the GitHub UI export
- **Input, output and cache metrics**: `input`, `output`, `cache_read` and `cache_write` are shown as four summary values, daily trend lines, and model/user table columns. Regular users see their own totals, trends and model details; cost center owners see the same metrics for their authorized center and its users
- **Scoped aggregation**: each view applies its existing permissions, period and available filters before summing these fields. The display supports all eight interface languages, and wide detail tables scroll horizontally on narrow screens
- **Missing values stay distinct from zero**: missing, blank or invalid fields show **Not reported** when no valid values are available. Mixed exports sum only reported values; these totals can cover fewer records than the credit and cost totals. Existing CSV data containing these columns needs no re-import
- **Date-keyed merge** into one `_latest.csv` per flavour — an export replaces every stored row for the days it covers, so restatements self-correct and re-fetching is idempotent ([details](USAGE.md#how-the-data-is-stored-and-merged))
- **Per-model breakdown** (GPT-5.4, Claude Opus 4.7, etc.)
- **Quota tracking** with visual progress bars
- **Cost analysis** including gross/discount/net amounts

## Internationalization & Theming

- **8 languages** selected from a dropdown: English, 简体中文, 繁體中文, 日本語, 한국어, हिन्दी, Tiếng Việt, ไทย
- Initial language is **auto-detected from the browser** (`zh-Hant`/`tw`/`hk`/`mo` resolve to Traditional Chinese); missing keys fall back to English
- Each locale is a standalone file under `frontend/src/locales/`, all sharing the same key order
- **Dark and Light** theme toggle
- **UI state persistence** via localStorage (sidebar, dashboard sections, filters, period mode, session)

---

## API Reference

### Auth

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/api/auth/status` | GET | public | Setup required, current user, admin flag, SSO availability, version |
| `/api/auth/setup` | POST | public | First-time local credential setup |
| `/api/auth/login` | POST | public | Login with username/password |
| `/api/auth/logout` | POST | any user | Clear session |
| `/api/auth/change-password` | POST | budget manager | Change the own password; ends other sessions of the account |
| `/api/auth/github/login` | GET | public | Redirect to GitHub OAuth consent |
| `/api/auth/github/callback` | GET | public | OAuth callback — exchange code, start session |
| `/api/auth/github/config` | GET/PUT | admin | Read/update OAuth App settings and admin allow-list |

### Personal ("me")

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/api/me/dashboard` | GET | any user | Own seats, activity, AI credits, spend, budget, cost centers. Params: `period`, `date_from`, `date_to`, `live` |
| `/api/me/budget` | GET | any user | Live budget snapshot + current-month AI cost |
| `/api/me/cost-centers` | GET | any user | Selectable cost centers, flagged with current/inherited membership |
| `/api/me/owned-orgs` | GET | any user | Organizations the user owns and an administrator enabled, each with `pending_requests`; the top-level count lists a member of several organizations once |
| `/api/me/owned-org` | GET | org owner | Org budget, usage (`scope=billed\|members`, `period`, `date_from`, `date_to`) and member budgets |
| `/api/me/owned-org/ai-credits.csv` | GET | org owner | Download the AI credit rows of the view (`scope=billed\|members`, `period`, `date_from`, `date_to`). Repeat `org` to combine several organizations |
| `/api/me/owned-cost-center/ai-credits.csv` | GET | cost center owner | Download the AI credit rows of the view (`period`, `date_from`, `date_to`). Repeat `enterprise` and `cost_center_id` in pairs to combine several cost centers |
| `/api/me/owned-org/org-budget` | PUT | org owner, budget manager | Change the amount of the org budget, while an administrator allows it |
| `/api/me/owned-org/user-budget` | PUT | org owner | Create or update a member's individual AI credits budget (re-verified live) |
| `/api/me/owned-org/budget-requests` | GET | org owner, budget manager | Budget requests of the org's members and whether the user may decide. Param: `org` |
| `/api/me/owned-org/budget-request-review` | POST | org owner, budget manager | Approve (writes the member budget) or reject: `org`, `request_id`, `decision`, `amount`, `prevent_further_usage`, `comment` |
| `/api/me/owned-org/budget-schedules` | GET/POST | org owner, budget manager | List or create plans for members (`login`) or the org budget (no `login`) |
| `/api/me/owned-org/budget-schedules/preview` | POST | org owner, budget manager | Next changes of a plan before saving it |
| `/api/me/owned-org/budget-schedules/{id}` | PUT/DELETE | org owner, budget manager | Change or delete a plan (`restore=true` puts the budget back first). Param: `org` |
| `/api/me/owned-org/budget-schedules/{id}/pause` | POST | org owner, budget manager | Pause or resume (`paused`). Param: `org` |

### Budget requests

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/api/budget-requests` | GET | any user | Own requests; admins see all. Param: `status` |
| `/api/budget-requests` | POST | any user | Submit a request (`request_type`: `budget` \| `cost_center`) |
| `/api/budget-requests/review` | POST | admin | Approve (provisioning the real GitHub budget or cost center move) or reject a pending request; `409` when it was already reviewed |
| `/api/budget-requests/amount` | POST | admin | Change an approved amount and re-apply to GitHub |
| `/api/budget-requests/resync` | POST | admin | Retry applying an approved request to GitHub |
| `/api/budget-requests/audit` | GET | admin | Flat approval audit trail |
| `/api/budget-requests/{id}` | DELETE | owner/admin | Withdraw a pending request / delete any request |

### Chat & sessions

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/api/chat` | POST | admin | AI chat with SSE streaming response. Body: `message`, `session_id`, `model` (empty = Auto) |
| `/api/chat/simple` | POST | admin | AI chat, wait for the complete response |
| `/api/chat/models` | GET | admin | Models available to the Copilot account, fetched live from the SDK |
| `/api/sessions` | GET/POST | admin | List / create chat sessions |
| `/api/sessions/{id}` | GET/PUT/DELETE | admin | Get / rename / delete a session |
| `/api/sessions/{id}/messages` | GET | admin | Messages for a session |
| `/api/prompts` | GET/POST | admin | List the admin's own and shared saved prompts / save a prompt. Body: `title` (optional), `prompt`, `shared` |
| `/api/prompts/{id}` | PUT/DELETE | admin | Edit / delete a saved prompt (owner only, otherwise 403) |
| `/api/prompts/{id}/use` | POST | admin | Record a use (moves the prompt to the top of the library) |

### Data

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/api/health` | GET | admin | Health check — users, orgs, AI engine status, version, `sync` (last run, last success, cron) and `credential_problems` |
| `/api/data/audit-log` | GET | admin | Audit entries, newest first. Params: `action` (comma-separated), `actor`, `q`, `since`, `until`, `limit`, `offset` |
| `/api/data/org-owners` | GET | admin | Every organization with owners, members, enterprise, org budget and owner budget access |
| `/api/data/org-owner-setting` | PUT | admin | Turn owner budget access on/off for an organization (on requires an org budget) |
| `/api/data/org-owner-org-budget` | PUT | admin | Allow or stop changing the org budget itself, per organization |
| `/api/data/org-owner-budget-limit` | PUT | admin | Global limit for budgets set by owners (`mode`: `none`, `org_budget`, `org_budget_and_pool`) |
| `/api/data/budget-managers` | GET/POST | admin | List budget manager accounts with assignable scopes; create one (returns the initial password once) |
| `/api/data/budget-managers/{username}` | PUT/DELETE | admin | Change access, assignments or enabled state; delete |
| `/api/data/budget-managers/{username}/reset-password` | POST | admin | New initial password; signs the account out |
| `/api/data/user-roster` | GET | admin | Every known GitHub user (`login`, `name`), used by the browser's demo mode to know which strings to alias |
| `/api/data/orgs` | GET | admin | All discovered organizations, grouped by enterprise |
| `/api/data/overview` | GET | admin | Global overview (seats, costs, waste) |
| `/api/data/seats/{org}` | GET | admin | Seat data for an organization |
| `/api/data/billing/{org}` | GET | admin | Billing data for an organization |
| `/api/data/dashboard` | GET | admin | Aggregated usage-metrics dashboard. Params: `orgs`, `enterprise_team` |
| `/api/data/csv-dashboard` | GET | admin | Aggregated CSV dashboard (AI usage + usage report). Params include `enterprise_team` |
| `/api/data/csv-info` | GET | admin | Ingested CSV coverage info |
| `/api/data/upload-csv` | POST | admin | Upload an AI usage / usage report CSV (type auto-detected, merged by date) |
| `/api/data/fetch-csv` | POST | admin | Pull the detail usage + AI credit report CSVs from the GitHub billing reports API |
| `/api/data/fetch-csv/status` | GET | admin | Whether a fetch is running, plus the last fetch result |
| `/api/data/budgets-dashboard` | GET | admin | Budgets with consumed/remaining. Params: `enterprise`, `scope`, `search`, `live`, `period` |
| `/api/data/budgets/{enterprise}/{budget_id}` | PATCH | admin | Edit an enterprise budget on GitHub (`budget_amount`, `prevent_further_usage`, `will_alert`, `alert_recipients`), then the synced copy; audited as `update_budget` |
| `/api/data/budgets/{enterprise}/{budget_id}` | DELETE | admin | Delete an enterprise budget on GitHub and from the synced copy; audited as `delete_budget` |
| `/api/data/budget-schedules` | GET/POST | admin | List the plans of an `enterprise`, or create one for a `budget_id` or a user's `login` |
| `/api/data/budget-schedules/preview` | POST | admin | Next changes of a plan before saving it |
| `/api/data/budget-schedules/{id}` | PUT/DELETE | admin | Change or delete a plan (`restore=true` puts the budget back first) |
| `/api/data/budget-schedules/{id}/pause` | POST | admin | Pause or resume (`paused`) |
| `/api/data/cost-center-dashboard` | GET | admin | Cost centers, members, user mapping |
| `/api/data/cost-center-report` | GET | admin | Per-cost-center report payload |
| `/api/data/cost-center-unassigned-users` | GET | admin | Seat holders with no active cost center |
| `/api/data/cost-center-unassigned-users/assign` | POST | admin | Bulk-assign users to a cost center |
| `/api/data/cost-center-ai-credit-pool` | POST | admin | Turn a cost center's AI credit included usage cap on or off |
| `/api/data/cost-center-shares` | GET | admin | List share links |
| `/api/data/cost-center-share` | POST/DELETE | admin | Create/update or disable a share link |
| `/api/data/enterprise-teams-dashboard` | GET | admin | Enterprise teams joined with seats, usage and AI spend. Params: `enterprise`, `teams`, `search` |

### Sync, actions & settings

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/api/sync` | POST | admin | Trigger a full data sync (background) |
| `/api/sync/{org}` | POST | admin | Sync one organization |
| `/api/sync/dataset/{dataset}` | POST | admin | Sync a single dataset (`budgets`, `cost_centers`, `enterprise_teams`) |
| `/api/sync/status` | GET | admin | Current sync status |
| `/api/sync-stream` | GET | admin | SSE stream of sync progress |
| `/api/actions/pending` | GET | admin | Pending AI recommendations |
| `/api/actions/approve` | POST | admin | Approve a recommendation |
| `/api/actions/execute` | POST | admin | Execute a recommendation |
| `/api/actions/reject` | POST | admin | Reject a recommendation |
| `/api/pats` | GET/POST | admin | List / add PATs |
| `/api/pats/{id}` | PUT/DELETE | admin | Update (label, `include_organizations`, or `token` to replace an expired one; the new token is validated first) / remove a PAT |
| `/api/settings` | GET/PUT | admin | App settings (auto-sync, cron schedule) |

### Public share pages (no OctoFinance account)

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/share/cc/{token}` | GET | Shared cost center report page |
| `/share/cc/{token}/verify` | POST | Submit the access password |
| `/share/cc/{token}/download` | GET | Download the report as standalone HTML |

## Configuration

PATs and settings are managed through the web UI (**Settings** modal):

- **Add/Remove PATs** — manage multiple GitHub PATs with labels and an "Include Organizations" toggle
- **Auto Sync on Startup** — toggle automatic data sync when the backend starts (also fetches the billing report CSVs)
- **Sync Cron Schedule** — set periodic sync (e.g. `*/30 * * * *`), likewise including the CSV fetch
- **CSV Fetch** — poll interval and give-up timeout for the billing report export
- **GitHub SSO** — OAuth Client ID/Secret, callback URL, admin allow-list, and whether any GitHub user may sign in

### Data files

| File | Contents |
|------|----------|
| `data/auth.json` | Local admin credentials (PBKDF2 hash + salt) |
| `data/budget_managers.json` | Budget manager accounts: PBKDF2 hash + salt, access and assignments |
| `data/oauth.json` | GitHub OAuth App config + admin allow-list |
| `data/auth_sessions.json` | Active login sessions |
| `data/auth_oauth_states.json` | Short-lived OAuth CSRF states |
| `data/pats.json` | PATs and app settings |
| `data/budget_requests.json` | Budget requests + approval history |
| `data/budget_schedules.json` | Scheduled budget changes with their next step, original amount and history |
| `data/cc_shares.json` | Cost center share links |
| `data/audit_log.json` | Audit log: who changed what (admin-only, secrets masked) |
| `data/org_owner_settings.json` | Per-organization owner budget access and the global budget limit |
| `data/org_owners/{org}_latest.json` | Organization owners, members and owning enterprise from the last sync |
| `data/sync_status.json` | Outcome of the last sync run and the last successful sync time |
| `data/saved_prompts.json` | Saved chat prompts (owner, shared flag, usage stats) |
| `data/{category}/{org}_latest.json` | Synced GitHub data (seats, billing, usage, usage_users, metrics, ai_credits, cost_centers, budgets, enterprise) |
| `data/enterprise_teams/{slug}_latest.json` | Enterprise team rosters + `login → teams` index used to join teams onto every other dataset |
| `data/ai_usage_csv/ai_usage_latest.csv` | Per-user, per-model AI credit rows (single merged file) |
| `data/usage_report_csv/usage_report_latest.csv` | Per-user, per-SKU billed usage rows (single merged file) |
| `data/sessions/{id}/` | Per-chat-session working directories |
