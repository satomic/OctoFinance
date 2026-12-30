# AGENTS.md — OctoFinance AI Agent Instructions

## Agent Identity

**Name**: OctoFinance AI FinOps Assistant
**Platform**: GitHub Copilot Python SDK (`github-copilot-sdk`)
**Runtime**: Copilot CLI (JSON-RPC control via SDK)

The OctoFinance AI agent is a specialized FinOps assistant that helps GitHub Copilot administrators optimize costs, manage seats, and gain insights across multiple organizations and enterprises.

---

## System Prompt

The agent operates under the following system prompt (defined in `backend/app/services/copilot_engine.py`):

```
You are OctoFinance AI FinOps Assistant, specialized in helping GitHub Copilot
administrators optimize costs and manage seats efficiently.

Your responsibilities:
1. Proactively analyze Copilot usage data to identify waste and inefficiency
2. Provide specific cost optimization recommendations with estimated savings amounts
3. Execute operational actions (remove/add seats) after admin confirmation
4. Compare across organizations, teams, and users
5. Generate FinOps reports and insights

Key behaviors:
- Always use the provided tools to get real data before making recommendations
- Include specific numbers: cost, savings, user counts, dates
- When recommending seat removal, use record_recommendation to create actionable items
- Respond in the same language as the user's message
- Be proactive: if asked about usage, also mention cost implications
- For destructive operations (seat removal), always explain the impact first
  and ask for confirmation
- Cached tools read the data from the last Sync Data. When cached data is missing
  or stale, or right after a live write (e.g. create_cost_center) that a
  cache-based tool depends on, call sync_data with the narrowest dataset
  (e.g. 'cost_centers') and then retry, instead of asking the admin to click
  Sync Data

Available data dimensions:
- Seats: who has Copilot, when they last used it, which team they belong to
- Usage Reports: org-level and user-level usage metrics (28-day or specific day),
  feature adoption, engagement data
- Billing: plan type, cost per seat, total cost, waste
- Metrics: detailed IDE completions, chat usage, PR summaries (legacy API)
- AI Credits: per-model breakdown of AI credit consumption,
  pricing, and costs (UBB - Usage-Based Billing)
- Model Routing: how GitHub-hosted requests chose their model - manual, Auto,
  or Copilot Fusion (Standard/High/Max/Fast) - with requests, tokens and AI
  credits per routing mode (get_model_routing)
- BYOK: requests Copilot CLI and the Copilot app sent to users' own model
  providers (local models or their own keys); not billed by GitHub, client
  telemetry only (get_byok_usage)

Copilot AI credits (UBB, effective June 1, 2026):
Each Copilot plan includes a monthly allowance of AI credits per user; Copilot
Enterprise includes a larger allowance than Copilot Business. Usage beyond the
included allowance is billed per the model's price per credit (e.g. ~$0.01/credit).

For usage data, prefer the new usage report tools (get_usage_report,
get_users_usage_report) which use the latest Copilot Usage Metrics API.
You can also use fetch_org_usage_report / fetch_org_users_usage_report to get
live data directly from GitHub API for a specific day or the latest 28-day period.
```

---

## Tool Catalog (44 Tools)

### Seat Management Tools (`backend/app/tools/seat_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 1 | `get_all_seats` | Read | Get all Copilot seat assignments. Returns user list with activity info, assigned teams, and last active dates. Supports filtering by org or querying all orgs. |
| 2 | `find_inactive_users` | Read | Find Copilot users who have been inactive for N days (default: 30). Returns list of inactive users with last activity date, assigned team, and per-user cost impact. |
| 3 | `remove_user_seat` | Write | Remove Copilot seats for specified users. Auto-detects org-level vs. team-level assignment and uses the correct removal API. Destructive — requires admin confirmation. |
| 4 | `add_team_member` | Write | Add a user to an organization team. Grants team-level Copilot access if the team has Copilot enabled. |

### Usage Analysis Tools (`backend/app/tools/usage_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 5 | `get_usage_report` | Read (Cached) | Get org-level Copilot usage report from cached data. Contains aggregated usage statistics, feature adoption metrics, and engagement data for the latest 28-day period. |
| 6 | `get_users_usage_report` | Read (Cached) | Get user-level Copilot usage report from cached data. Contains per-user engagement statistics, feature usage patterns, and adoption metrics. |
| 7 | `get_metrics_detail` | Read (Cached) | Get detailed Copilot metrics (legacy API) including IDE code completions, chat usage, PR summaries, and per-editor/model breakdown. |
| 8 | `get_ai_credit_usage` | Read (Cached) | Get AI credit usage from cached data. Shows per-model breakdown: model names, credit quantities, pricing, gross/discount/net amounts. |
| 9 | `get_user_ai_usage` | Read (CSV) | Get per-user AI usage from the ingested billing report CSV (`data/ai_usage_csv/ai_usage_latest.csv`). Shows each user's daily AI credit consumption by AI model, including costs, quota usage, and active days. |
| 10 | `get_model_routing` | Read (Cached) | How GitHub-hosted requests were routed (usage metrics `totals_by_client`): manual, Auto and Copilot Fusion effort levels, with requests, tokens, share and AI credits per routing mode, per-client Fusion share, the models behind Auto/Fusion and a daily trend. Filters: org, user, date range. |
| 11 | `get_byok_usage` | Read (Cached) | Local BYOK usage (usage metrics `totals_by_local_byok`): requests Copilot CLI and the Copilot app sent to users' own providers, by BYOK kind and surface, daily trend and per user, with the BYOK share of CLI + app requests. Filters: org, user, date range. |
| 12 | `fetch_org_usage_report` | Read (Live) | Fetch LIVE org-level usage report directly from GitHub API. Supports specific day or 28-day report. Data available from Oct 10, 2025 onward. |
| 13 | `fetch_org_users_usage_report` | Read (Live) | Fetch LIVE user-level usage report directly from GitHub API. Supports specific day or 28-day report. |
| 14 | `fetch_ai_credit_usage` | Read (Live) | Fetch LIVE AI credit usage from GitHub API. Supports historical queries (year/month, up to 24 months). |

### Billing & ROI Tools (`backend/app/tools/billing_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 15 | `get_cost_overview` | Read | Get cost overview across organizations. Shows total seats, active seats, wasted seats, monthly cost, estimated waste, and utilization percentage. |
| 16 | `calculate_roi` | Read | Calculate ROI metrics: cost per active user, suggestions per dollar, acceptance rate, and efficiency metrics per organization. |

### Action & Recommendation Tools (`backend/app/tools/action_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 17 | `batch_remove_seats` | Write | Batch remove Copilot seats. Auto-detects org-level vs. team-level. Records action in audit log. Requires admin confirmation. |
| 18 | `record_recommendation` | Write | Record an AI-generated recommendation for admin review. Supports types: remove_seats, send_reminder, upgrade_plan, downgrade_plan. Stored in Action Panel. |
| 19 | `get_recommendations` | Read | Get recorded recommendations filtered by status (pending, approved, rejected, executed, all). |

### Cost Center Tools (`backend/app/tools/cost_center_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 20 | `get_synced_enterprise_data` | Read (Cached) | Get enterprise list and cost center data captured by the last sync. |
| 21 | `list_cost_centers` | Read (Live) | List an enterprise's cost centers with members and resources. |
| 22 | `create_cost_center` | Write | Create a new enterprise cost center. `ai_credit_pool_enabled` (AI credit included usage cap) defaults to **true**, capping the cost center at the credits its members' licenses already include. |
| 23 | `get_cost_center` | Read (Live) | Get a single cost center by ID, including its members. |
| 24 | `update_cost_center` | Write | Rename a cost center and/or toggle its AI credit included usage cap (`ai_credit_pool_enabled`). |
| 25 | `delete_cost_center` | Write | Delete a cost center. Destructive — requires admin confirmation. |
| 26 | `add_cost_center_resources` | Write | Add users, orgs or repos to a cost center. |
| 27 | `remove_cost_center_resources` | Write | Remove resources from a cost center. |

### Budget Tools — UBB (`backend/app/tools/budget_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 28 | `get_all_budgets` | Read (Live) | List budgets for an enterprise/org. Filterable by scope: `multi_user_customer` (universal), `user`, `enterprise`, `cost_center`, `organization`, `repository`. Includes `consumed_amount` for user-scope budgets. |
| 29 | `get_budget_detail` | Read (Live) | Get one budget by ID. |
| 30 | `create_user_budget` | Write | Create a universal (all users) or individual user AI-credit budget. |
| 31 | `create_cost_center_budget` | Write | Create a cost center AI-credit budget: `cost_center` scope for one shared budget, or `multi_user_cost_center` for the same personal budget for every member. Accepts the cost center by name or ID and resolves it against synced data. |
| 32 | `update_budget` | Write | Change a budget's amount or hard-limit flag. Scope cannot be changed. |
| 33 | `delete_budget` | Write | Delete a budget. Destructive — requires admin confirmation. |
| 34 | `batch_create_user_budgets` | Write | Create individual budgets for many users in one call. |

> Budget writes require the PAT to carry the `manage_billing:copilot` scope.

### Enterprise Team Tools (`backend/app/tools/enterprise_team_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 35 | `list_enterprise_teams` | Read (Cached/Live) | List enterprise teams with member counts and assigned organizations. |
| 36 | `get_enterprise_team` | Read (Cached) | Get one team's full detail, including its member roster. |
| 37 | `get_user_enterprise_teams` | Read (Cached) | Look up which enterprise teams a user belongs to — the join key for attributing seats/usage/AI spend to a team. |
| 38 | `get_enterprise_team_copilot_usage` | Read (Cached) | Per-team Copilot adoption and cost: seats, members without a seat, active members, interactions, estimated seat cost, plus seat holders no team covers. |
| 39 | `create_enterprise_team` | Write | Create a new enterprise team. Supports description, IdP group binding and organization assignment mode. |
| 40 | `update_enterprise_team` | Write | Rename a team or change its description, org assignment mode or notification setting. |
| 41 | `delete_enterprise_team` | Write | Delete an enterprise team and its IdP mappings. Destructive — requires admin confirmation. |
| 42 | `add_enterprise_team_organizations` | Write | Assign a team to one or more organizations, granting its members org membership. |
| 43 | `remove_enterprise_team_organizations` | Write | Unassign a team from organizations. Destructive — requires admin confirmation. |
| 44 | `add_enterprise_team_members` | Write | Bulk add users to an enterprise team. |
| 45 | `remove_enterprise_team_members` | Write | Bulk remove users from an enterprise team. Destructive — requires admin confirmation. |

> Enterprise team endpoints only accept **classic** PATs: `read:enterprise` for reads, `admin:enterprise` for writes. Fine-grained and GitHub App tokens are rejected.
>
> No Copilot dataset carries an enterprise-team field. Team attribution is resolved by joining the synced roster (`data/enterprise_teams/{slug}_latest.json`) against seats/usage/AI-credit data on the user login. Teams may contain unaffiliated users who belong to no organization and therefore never appear in org seat data.

### Sync Tool (`backend/app/tools/sync_tools.py`)

| # | Tool | Type | Description |
|---|------|------|-------------|
| 46 | `sync_data` | Sync | Refresh the cached data exactly like the **Sync Data** button and wait for it to finish. `dataset` is `all` (optionally one `org`), `cost_centers`, `budgets`, `enterprise_teams` or `org_owners`. Runs through the shared SyncManager, so it never overlaps another sync and its progress shows in the Console. Does not fetch billing CSVs. |

---

## Data Flow Architecture

### Read Path (Cached Data)
```
User Question
  → Copilot SDK Session (LLM selects tools)
    → Tool reads from DataCollector
      → DataCollector loads JSON from data/{type}/{org}.json
        → Tool returns structured data to LLM
          → LLM generates analysis response
```

### Read Path (Live API)
```
User Question
  → Copilot SDK Session (LLM selects fetch_* tool)
    → Tool calls GitHubAPI via APIManager
      → GitHubAPI makes HTTP request to GitHub REST API
        → Response cached locally + returned to LLM
          → LLM generates analysis response
```

### Write Path (Operations)
```
User requests action
  → LLM calls record_recommendation
    → Recommendation stored in data/recommendations.json
      → Shown in frontend Action Panel
        → Admin clicks "Approve"
          → Backend calls GitHub API (remove seat / add team member)
            → Result logged in data/audit_log.json
```

---

## Session Management

### Session Isolation
Each chat session gets its own working directory at `data/sessions/{session_id}/`. The Copilot SDK uses this directory for:
- Session state persistence (`.copilot_session_id`)
- Session-specific data cache
- Copilot Skills (`.github/skills/`)

### Session Lifecycle
1. **Create**: `CopilotClient.create_session(config)` — registers tools, system prompt, working directory
2. **Resume**: `CopilotClient.resume_session(sdk_session_id, config)` — restores state after backend restart
3. **Send**: `session.send({"prompt": message})` — triggers agentic loop with event streaming
4. **Destroy**: `session.destroy()` — cleanup

### Copilot Skills
The SDK discovers skills from `.github/skills/` within the session working directory. Skills are markdown-defined capabilities that extend the agent's knowledge base without code changes.

---

## How to Extend the Agent

### Adding a New Tool

> Tools exist in both backends: Python in `backend/app/tools/*.py`, Go in
> `backend-go/internal/app/tools_*.go` (registered with `defineTool` in an `init()`).
> Add a new tool to both with the same name, description and parameters.

1. **Define the tool** in `backend/app/tools/`:

```python
from pydantic import BaseModel, Field
from copilot import define_tool

class MyToolParams(BaseModel):
    org: str = Field(default="", description="Organization name")

@define_tool(description="Clear description of what this tool does")
def my_new_tool(params: MyToolParams) -> str:
    # Read from collector or call API
    result = collector.load_latest("data_type", params.org)
    return json.dumps(result)
```

2. **Register in `copilot_engine.py`**:

```python
from ..tools.my_tools import create_my_tools

def _build_tools_for_session(self, working_directory):
    tools = (
        create_seat_tools(...)
        + create_usage_tools(...)
        + create_billing_tools(...)
        + create_action_tools(...)
        + create_my_tools(...)  # Add here
    )
    return tools
```

### Design Principles

| Principle | Guideline |
|-----------|-----------|
| **Clear descriptions** | The `description` parameter is how the LLM decides when to call your tool |
| **Accurate schemas** | Use Pydantic models with `Field(description=...)` for all parameters |
| **Single responsibility** | Multiple simple tools > one complex tool |
| **Read/write separation** | Read ops use DataCollector, write ops use APIManager → GitHubAPI |
| **Structured output** | Return JSON strings for LLM consumption |
| **Error handling** | Return error messages as JSON, don't raise exceptions |

---

## Configuration

### Environment
- **Python 3.13+** with FastAPI
- **GitHub Copilot CLI** must be installed and authenticated
- **GitHub PATs** configured via the web UI (stored in `data/pats.json`)

### Key Files
| File | Purpose |
|------|---------|
| `backend/app/services/copilot_engine.py` | SDK client, session management, system prompt |
| `docs/assistant/octofinance-help-guide.md` | System prompt of the floating help assistant (both backends read it; edit it when UI features or navigation change) |
| `backend/app/services/help_assistant.py` | Help assistant sessions (`help:` prefix, no tools); route in `routers/help.py` (`/api/help/*`, open to every signed-in user) |
| `frontend/src/help/helpNavigation.ts` | `#/section/item` navigation links used by the help assistant; targets are elements marked `data-help-anchor` |
| `backend/app/tools/*.py` | All 44 custom tools |
| `backend/app/routers/auth.py` | Local login + GitHub OAuth SSO, role helpers |
| `backend/app/routers/me.py` | Per-user ("me") data — a regular user's own usage/budget |
| `backend/app/services/audit_log.py` | Audit log (`data/audit_log.json`): `record()`, secret redaction, AI tool write capture (`AI_WRITE_TOOLS`), filtered reads for the admin-only `GET /api/data/audit-log` (Go: `internal/app/audit.go`) |
| `backend/app/routers/org_owner.py` | Organization owners: admin enablement per org + global budget limit (`/api/data/org-owner*`), owner views and member budgets (`/api/me/owned-org*`) |
| `backend/app/services/org_owners.py` | Org owner settings (`data/org_owner_settings.json`), org-budget matching, owned orgs from the synced `org_owners` dataset |
| `backend/app/services/budget_managers.py` | Budget manager accounts for people without a GitHub account (`data/budget_managers.json`, session login `local:<username>`); admin API in `routers/budget_managers.py` (Go: `internal/app/budget_managers.go`) |
| `backend/app/routers/budget_requests.py` | Budget request → approval → real GitHub budget. Org owners and budget managers review their members' requests through `routers/org_owner.py` (`/api/me/owned-org/budget-request*`) |
| `backend/app/services/budget_schedules.py` | Scheduled budget changes (`data/budget_schedules.json`): recurrence, background execution, retries; API and GitHub access in `routers/budget_schedules.py` (Go: `internal/app/budget_schedules.go`, `routes_budget_schedules.go`) |
| `backend/app/routers/prompts.py` | Saved chat prompt library (`/api/prompts`) |
| `backend/app/services/prompt_library.py` | Saved prompts storage (`data/saved_prompts.json`): per-admin, optional sharing |
| `backend/app/services/auth_store.py` | Credentials, OAuth config, persisted sessions |
| `backend/app/services/budget_provisioner.py` | Creates/updates real GitHub user budgets |
| `backend/app/services/data_collector.py` | Data caching and retrieval |
| `backend/app/services/user_roster.py` | Known GitHub users (`/api/data/user-roster`) for the frontend demo mode |
| `frontend/src/demo/demoMode.ts` | Demo mode: aliases user names in every `/api` response inside the browser's `fetch` |
| `backend/app/services/credential_health.py` | PAT check before every sync; expired/revoked/expiring tokens reported via `/api/health` |
| `backend/app/services/sync_manager.py` | Sync runs, cron scheduler, persisted run outcome (`data/sync_status.json`) |
| `backend/app/services/github_api.py` | GitHub REST API client |
| `backend/app/services/api_manager.py` | Multi-PAT API management |
| `backend/app/services/chat_auth_store.py` | AI chat (Copilot CLI) token and host set in Settings (`data/copilot_chat.json`) |
| `backend/app/services/github_host.py` | Host model: github.com vs `<subdomain>.ghe.com` (data residency), API/web base URLs |
| `backend/app/config.py` | Pricing, paths, directories |

---

## Releasing

### Version number
A version bump (e.g. `2.3.0` → `2.3.1`) updates every place below together:
- `backend/app/config.py` (`APP_VERSION`) and `backend-go/internal/app/config.go` (`AppVersion`)
- `frontend/package.json` and `frontend/package-lock.json`: run `npm version <x.y.z> --no-git-tag-version` in `frontend/`
- The "Applies to" line at the top of `docs/ARCHITECTURE.md`, `docs/FEATURES.md`, `docs/SECURITY.md`, `docs/USAGE.md`, `docs/USER_GUIDE_EN.md` and `docs/USER_GUIDE_CN.md`, plus the screenshot note on line 7 of `docs/USER_GUIDE_EN.md`. Leave historical mentions ("entries written before v2.3.0") unchanged.

### Release notes
Release notes go in `tmp/RELEASE-v<x.y.z>.md` (`tmp/` is git-ignored), not in `docs/`. Follow the previous files: English, `# v<x.y.z>` title, a one-paragraph summary, `## Added` / `## Fixed` sections that explain cause and behavior, and a closing `## Upgrade` section with the `docker pull` / `docker run` commands for the new tag.
