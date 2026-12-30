# OctoFinance Usage Guide

> Applies to **v2.5.0**.

For the complete role-based walkthrough with shared English light-theme screenshots, see the [English guide](USER_GUIDE_EN.md) or [中文指南](USER_GUIDE_CN.md).

OctoFinance's interface depends on your sign-in role and any owner grants:

| You are… | You get… |
|----------|----------|
| **Administrator** | Full platform: AI chat, all dashboards, PAT/SSO settings, approvals |
| **Regular GitHub user** | Personal portal: your own usage, your budget and cost centers, budget requests |
| **Cost center owner** | Personal portal plus a role selector for each cost center you own, with center usage and eligible member budget management |
| **Organization owner** | When an administrator enables it for the org: the same role selector with org usage and member budget management |
| **Budget manager** (no GitHub account) | The owner views of the organizations and cost centers an administrator assigned, with edit or view-only access |

---

## First-Time Setup (administrator)

1. Open the app in your browser (default `http://localhost:5173` for dev, or port 8000 in production)
2. On first visit the **Create Account** screen appears — choose a username and password
3. Credentials are stored locally (PBKDF2-SHA256) and used for subsequent logins
4. Open **Settings → PAT Manager** and add an org-admin PAT — organizations and enterprises are discovered automatically and the first sync starts on its own

A language dropdown is available on the login page; the initial language is guessed from your browser.

## Enabling GitHub SSO (optional but recommended)

Letting engineers check their own usage removes a lot of admin busywork.

1. On GitHub: **Settings → Developer settings → OAuth Apps → New OAuth App**
   - **Homepage URL** — your OctoFinance URL, e.g. `http://localhost:8000`
   - **Authorization callback URL** — `<your OctoFinance URL>/api/auth/github/callback`
2. In OctoFinance: **Settings → GitHub SSO (OAuth App)** → paste the **Client ID** and **Client Secret** → Save
   (Or set `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` as environment variables.)
3. A **Sign in with GitHub** button now appears on the login page

**Who becomes an administrator**

- The local username/password account
- Any GitHub login listed under **Admin GitHub logins**
- The owner of any configured PAT (always an admin)

Everyone else is a regular user. Turn **Allow any GitHub user to sign in** off to restrict login to admins and PAT owners only.

> **Important:** the session cookie is stored on the callback origin. Browse OctoFinance on exactly the host in the callback URL — opening `http://localhost:8000` while the callback points at `https://octofinance.example.com` cannot work. Leaving **Callback URL** blank auto-detects the browsing origin.

---

## Regular User Portal

After signing in with GitHub, a non-admin sees a two-tab portal.

### My Usage

| Section | What it shows |
|---------|---------------|
| **KPI row** | Budget limit, budget used, budget left, your seats, seat cost/month, AI credits used and their cost, interactions, acceptance rate |
| **My GitHub Budget** | The budget that applies to you — individual, or the universal default — with a consumption bar. Consumption comes live from the GitHub API where available |
| **My Cost Centers** | Every cost center you belong to, how you joined (User / Org / Team), whether the AI credit pool is on, and that cost center's budget and consumption |
| **AI Credit Quota** | Your plan allowance and how much of it you've used |
| **My Copilot Seats** | Each org where you hold a seat: plan, team, assignment date, last activity, seat cost |
| **My Copilot Activity** | Daily interactions vs. accepted suggestions |
| **My AI Credit Usage** | Daily credit consumption and cost, plus a per-model breakdown |
| **By Feature** | Which Copilot features you actually use |
| **My Billed Usage** | Per-SKU quantity, gross and net amounts |

### Budget Requests

Pick a request type at the top of the form.

**Budget** — ask for a personal AI-credit allowance.

1. Enter the amount and optionally an org, plus a justification
2. Click **Submit Request**

GitHub Copilot budgets run on a single monthly billing cycle, so there is no period to pick — the amount is your monthly allowance. The budget is personal, so cost centers are not part of this form.

**Cost Center** — ask to be moved to a different cost center.

1. The dropdown is pre-selected with your current cost center
2. Choose another one, or **Unassigned** to leave without joining another
3. A preview shows the move (`current → requested`) before you submit

GitHub assigns each user to at most one cost center, so picking a new one moves you out of the current one. If you belong to a cost center because your whole organization or team is attached to it, that membership is listed as **Inherited** and cannot be changed for you individually.

**Tracking** — both types appear in **My Request History** with status (pending / approved / rejected) and a **GitHub Budget** column telling you whether the change actually landed on GitHub. Pending requests can be withdrawn. Budget requests are reviewed by an administrator or by a budget manager or enabled owner of your organization; cost center requests by an administrator.

---

## Cost Center Owner Portal

An administrator grants ownership from **Dashboard > Cost Centers** by expanding a center and enabling **Cost center owner** beside a member. A center can have multiple owners, and one user can own multiple centers. Ownership does not grant administrator access.

After signing in, use the role selector in the top bar to switch between your personal view and any center you own. Screenshots below show the actual interface with illustrative users, usage and budget values.

### Review center usage

The **Cost center usage** view shows the current credit pool, consumed and remaining credits, CSV costs and trends, model breakdowns and member details. The credit pool reflects the current billing cycle; CSV usage follows the selected period. The **Input, Output & Cache** section provides the same four metrics as the personal and administrator dashboards.

![Owner usage view with AI Credit Cap status, current-cycle credit pool, costs and daily consumption](../images/cost_center_owner_usage.png)

**AI Credit Cap is read-only for owners.** Only administrators can change it. Owners can still review consumption when the cap is disabled.

**Download AI credits CSV** exports the rows behind the view for the selected period; see [Download AI credits](#download-ai-credits).

### Manage member budgets

1. Open **Settings** in the selected cost center view.
2. Choose **Edit budget** or **Set budget** beside an eligible current member.
3. Enter the monthly amount in USD and choose whether to enforce a hard limit.
4. Review the confirmation, then select **Confirm and save** to create or update the member's individual Copilot AI credits budget on GitHub.

![Member budget confirmation with the current amount and consumption, a monthly amount field, and a hard-limit checkbox](../images/cost_center_owner_budget.png)

The example shows the editor before saving. Budget editing requires a verified enabled AI Credit Cap and available budget data. If the cap is off, its state cannot be verified, or budget data is unavailable, the interface remains read-only and explains why. Membership and cap status are checked again before saving. When an administrator selects the *Organization budget + cost center credit pool* limit (see [below](#organization-owner-portal)), a **Maximum** column shows the highest amount allowed for each member.

---

## Organization Owner Portal

Organization owners are the GitHub owners (`admin` role) of each organization, read on every Sync Data. An administrator lets them manage member budgets per organization:

1. Create an AI credits budget for the organization on GitHub (enterprise billing budgets, scope *Organization*).
2. Open **Dashboard > Org Owners**, click **Sync org owners**, then turn on **Owners may set member budgets** for the org. The switch stays disabled for orgs without an organization budget, outside any enterprise, or not synced yet.
3. Choose the global **Budget limit** for the budgets owners set:
   - **No limit**: any amount.
   - **Individual budgets cannot exceed the organization budget** (default): applies to organization owners only.
   - **Organization budget + cost center credit pool**: applies to organization owners and cost center owners. GitHub counts included credits against an individual budget, while an organization budget only covers paid usage after them, so the limit adds the credit pool of the member's cost center at $0.01 per credit. Example: a $2,000 organization budget and an 11,700-credit pool allow up to $2,117 for that member. The pool is shared by the whole cost center and only counts while its AI Credit Cap is on; otherwise the organization budget alone is the limit. In a cost center owner's view the organization budget is the one of the organization that grants the member's Copilot seat; when there is none, the pool alone is the limit.

![Org Owners tab with the three budget limit options and the per-organization switch](../images/org_budget_access_en.png)

The owner then picks `Organization owner: <org> (<enterprise>)` in the role selector. The view shows the organization budget and two tabs: **Organization usage** (models, members, Input, Output & Cache; switch between **Billed to this org**, which counts only usage GitHub bills to the org and matches the org budget, and **All usage by members**, which counts everything the org's current members used regardless of which org is billed) and **Settings** (member individual budgets, edited the same way as for cost center owners). Budgets are read-only while the org has no AI credits budget. Before saving, the owner role, the member's org membership, the organization budget and, when it counts, the cost center credit pool are checked again on GitHub. The **Maximum** column shows each member's limit and how it is made up. A member has one individual budget across the enterprise, so other owners or administrators may also change it; the latest save applies.

### Review members' budget requests

Organization owners and budget managers with *Can edit* access see a red number on **Review requests** in the top bar when members of their organizations are waiting for a decision. The role selector shows the count per organization. Select the button to open the **Requests** tab.

![Requests tab of the organization view with the pending badge](../images/org_budget_requests_en.png)

1. Check the reason, the member's current budget and the maximum.
2. Adjust the amount if needed, add a comment, and keep **Hard** checked to block usage at the limit.
3. **Approve** saves the budget to GitHub right away. If GitHub refuses it or it is above the budget limit, the request stays pending and the reason is shown. **Reject** changes no budget.

Requests appear in every organization the member belongs to, and administrators see them as well under **Dashboard > Requests**, also with a red number. The first decision counts. Membership comes from the last sync, so someone who has just joined appears after the next one. *View only* accounts can read the requests but get no number and cannot decide. Cost center requests stay with administrators.

### Schedule budget changes

A plan changes a budget at set times and can put it back by itself. Administrators find **Scheduled budget changes** below the table in **Dashboard > Budgets**, or use **⋮ > Schedule change** on a row. Organization owners and budget managers find it under **Settings** in the organization view, or use the ⏱ button beside a member.

**Example: raise a budget until the end of the month.** Keep **Once**, leave the first step at **Now**, and enter the temporary amount. The second step is already filled in: back to the original amount when GitHub starts the next month (1st, 00:00 UTC).

**Example: the same every month.** Choose **Every month**. Set the first step to, say, *4 day(s) before the last day* with the higher amount and the second to *Day 1*, **Back to the original amount**. If those days have already begun, tick **If the current period has already begun, apply it right away**.

![Scheduling a month-end increase for a member](../images/budget_schedule_dialog_en.png)

- **Add step** allows more stages, such as 200, then 300, then back. **Next changes** previews the result in your time zone.
- The original amount is the one found right before the plan changes the budget, separately in every cycle. A budget changed by hand while a plan is running is still put back at the planned time; the edit dialogs point this out.
- A member without an individual budget gets one for the planned time; going back removes it again.
- A budget can have one plan. Edit it to change the steps; steps of a one-time plan that already ran stay as they are.
- **Pause** stops a plan. After **Resume**, the step that should apply by then runs right away. **Delete** offers to restore the original amount first.
- Changes run on the server; nobody has to be signed in. If the server was down, the latest overdue step runs after the start. Failures are retried and shown in the plan.
- Budget limits apply when a plan is saved and again when it raises a budget. If the owner who made it lost access in the meantime, the increase is skipped. Plans made by an administrator are read-only for owners.

![The plan with its next change and history](../images/budget_schedule_list_en.png)

### Change the organization budget

By default only administrators can change the organization budget. In **Dashboard > Org Owners**, the switch **May change the org budget** allows it per organization, for the organization's owners (when they may set member budgets) and for budget manager accounts with *Can edit* access to it. They then see **Edit organization budget** below the budget figures.

![Edit organization budget dialog](../images/org_budget_edit_en.png)

- Only the amount can be changed. Creating or deleting the budget and its hard limit stay with administrators.
- The organization budget can also be the limit for member budgets, so whoever may change it can raise that limit as well. Turn the switch on only for people who may do so.
- The change is saved to GitHub immediately and recorded in the **Audit Log** with the old and new amount.

### Download AI credits

Organization owners, cost center owners and budget managers can select **Download AI credits CSV** at the top right of the view. The administrator fetches the report for the whole enterprise once (with every scheduled sync, or through **Fetch CSV** / **Upload CSV**); each owner then gets only the rows of their own organization or cost center, without needing any GitHub billing permission.

![Organization owner usage with the Download AI credits CSV button](../images/owner_download_toolbar_en.png)

- One row per user, day and model, with the same columns as GitHub's AI credit report. The file opens directly in Excel.
- It follows the selected period (All Time / Current Month / [Custom](#choose-a-month-or-date-range)) and, for organization owners, the usage scope. With **All usage by members**, rows billed to other organizations are included, but their repository names are left out.
- Users with more than one organization choose which ones to include after selecting the button, or tick **All organizations**. Everything is saved in one file. The `organization` column shows which organization each row is billed to, and usage that belongs to several of them (members in more than one organization) is listed once. Organizations without usage in the period add no rows.
- Cost centers work the same way: users with more than one choose which to include, or tick **All cost centers**, also across enterprises. The `cost_center_name` column shows which cost center each row belongs to. Organizations and cost centers cannot be mixed in one file, because the same usage can belong to both.
- Access to every chosen organization or cost center is checked again on every download. The button is disabled when there is no data, and in demo mode because the file contains real user names.
- Do not import a downloaded file again with **Upload CSV**: it holds only some of the organizations or cost centers, and an import replaces whole days.

![Choosing the organizations to combine in one AI credits CSV](../images/owner_multi_org_download_en.png)

![Choosing the cost centers to combine in one AI credits CSV](../images/owner_multi_cost_center_download_en.png)

### Choose a month or date range

The personal portal, used by regular users, owners and budget managers, has a third option next to All Time and Current Month: **Custom**. Pick one of the last 24 months from the list, or enter a start and end date and select **Apply**. The usage figures, charts and the AI credits download follow the selection, and it stays selected when you switch to another organization or cost center.

![Custom period with a month selected in the organization owner view](../images/owner_custom_period_en.png)

- Budgets and the credit pool always show their current state, whichever period is selected.
- Only collected data can be shown. A month without an imported report stays empty until an administrator fetches or uploads its CSV.

![Organization owner view with the organization budget and usage of all members](../images/org_owner_usage_en.png)

![Member budget confirmation showing the organization budget limit](../images/budget_limit_editor_en.png)

*Illustrative logins and data.*

---

## Budget Manager Accounts

Budgets are not always managed by someone with a GitHub account, for example an assistant or a finance team. An administrator can create an account for them in OctoFinance. It needs no GitHub account, no Copilot seat and no enterprise membership; OctoFinance calls GitHub with the PATs that are already configured.

**Administrator**: open **Dashboard > Org Owners**, section **Budget manager accounts**, and select **Add account**.

1. Enter a username (3 to 64 letters, digits or `. _ @ + -`; it cannot be changed later) and a display name.
2. Choose the access: **Can edit** (view usage and budgets, download reports, set member budgets within the budget limit) or **View only** (the same without changing budgets).
3. Assign organizations and cost centers. This does not depend on the **Owners may set member budgets** switch or on cost center ownership.
4. Hand over the initial password. It is shown only once.

![Budget manager accounts in the Org Owners tab](../images/budget_manager_accounts_en.png)

![Add account dialog with access level and assignments](../images/budget_manager_form_en.png)

**Budget manager**: sign in with username and password (with GitHub SSO enabled, select **Sign in with username & password** first) and replace the initial password. The selector at the top lists the assigned organizations and cost centers; each opens the same view that owners use. The password can be changed later in the user menu.

![View of a budget manager without a GitHub account](../images/budget_manager_view_en.png)

- Member budgets follow the same rules as for owners: the organization needs an AI credits budget, the cost center an enabled AI Credit Cap, and the **Budget limit** applies. The organization budget itself can only be changed when an administrator allows it for that organization (see [above](#change-the-organization-budget)).
- **Edit** changes access and assignments; they apply immediately, also to someone who is signed in. **Reset password**, **Delete** and turning off **Account enabled** sign the account out everywhere.
- After 5 failed sign-ins the username is locked for 5 minutes. **Reset password** unlocks it. The administrator login is never locked.
- In the **Audit Log** these accounts appear as `local:<username>`, so they cannot be confused with a GitHub user of the same name.

---

## Audit Log (administrator)

**Dashboard > Audit Log** shows who changed what, newest first, grouped by day. Each change is one sentence, such as "As owner of nekoaru, set riley-demo's budget to $150.00", with a category tag (Sign-in, Settings, Data, Cost centers, Org owners, Budget requests, AI) and a red **Failed** badge when the change failed. Click a row for its details; **Raw data** shows the stored entry.

Recorded: sign-ins (including failed ones) and sign-outs, SSO, PAT, sync and AI chat settings, manual syncs and CSV imports, report sharing, cost center owners, AI Credit Cap and assignments, org owner access and the budget limit, budgets set by owners, budget requests, scheduled budget changes and each time one runs, recommendation decisions, and every write made by AI Chat tools. Scheduled and startup syncs are not recorded because no user starts them.

Filter by category, user, date range or text in the details. Only administrators can open the log, and secrets are never stored.

![Audit Log tab with readable entries and one row expanded](../images/audit_log_en.png)

---

## Administrator Interface

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│  StatusBar                                                                       │
│  [OctoFinance] ● user · 3 orgs · ● AI Ready                                      │
│   [All Time|Current Month] [Chat|Dashboard] [Settings] [Console] [🌐] [Dark]     │
│   [CSV↑] [Sync] [Source] [Issue] [user chip] [Logout]                            │
├────────────────┬─────────────────────────────────────────────────────────────────┤
│   Sidebar      │              Main Content Area                                  │
│   (resizable)  │   ┌─────────────────────────────────┐                           │
│  ▼ Overview    │   │  Chat View  OR  Dashboard View  │                           │
│  ▼ Orgs        │   └─────────────────────────────────┘                           │
│  ▼ Sessions    │   ┌─────────────────────────────────┐                           │
│  ▼ Actions     │   │  Console Panel (toggleable)      │                           │
│                │   └─────────────────────────────────┘                           │
└────────────────┴─────────────────────────────────────────────────────────────────┘
```

### StatusBar

| Element | Description |
|---------|-------------|
| **Health indicators** | Username + org count (backend connected), AI status (Ready/Starting) |
| **All Time / Current Month** | Global period switch — see below |
| **Chat / Dashboard** | Toggle between the two main views |
| **Settings** | PAT management, sync configuration, GitHub SSO |
| **Console** | Toggle the bottom console panel |
| **Language dropdown** | English, 简体中文, 繁體中文, 日本語, 한국어, हिन्दी, Tiếng Việt, ไทย |
| **Dark / Light** | Switch colour theme |
| **Upload CSV** | Upload an AI Usage or Usage Report CSV (type auto-detected) |
| **Fetch CSV** | Pull the last 31 days of detail usage + AI credit report CSVs from the GitHub billing API |
| **Sync Data** | Manually trigger a full data sync (JSON datasets only — CSVs come from **Fetch CSV** or a scheduled sync) |
| **Source Code / Report an Issue** | Links to the GitHub repository |
| **User chip** | Signed-in account, with an Admin badge |
| **Logout** | End session |

### The Current-Month switch

Budgets and quotas reset with the billing cycle, so "how much is left this month?" is usually the question that matters.

- **All Time** — everything collected so far
- **Current Month** — every dashboard narrows to the running billing cycle, and budgets are fetched **live from the GitHub API** rather than the last sync

A banner shows the active cycle (e.g. `2026-08-01 ~ 2026-08-31`) with a **LIVE** badge and a manual refresh button.

### Sidebar Panels

Click any header to collapse/expand; drag the edge to resize.

- **Overview** — total seats, active vs. inactive, utilization, monthly cost and waste
- **Organizations** — every discovered org with plan type and seat counts, grouped by enterprise
- **Sessions** — create, switch, rename and delete AI chat sessions (each keeps its own context)
- **Pending Actions** — AI recommendations awaiting review, with **Approve & Execute** / **Reject**

> **Warning:** Approve & Execute performs real operations (e.g. removing Copilot seats). Review carefully.

---

## Chat View

A natural-language interface to the AI FinOps assistant. Four quick prompts appear on an empty conversation: **Overview**, **Inactive Users**, **Cost Optimization**, **ROI Analysis**.

### Conversation examples

```
Show me the current Copilot usage and costs across all organizations
Which users haven't used Copilot in over 30 days? How much money is wasted?
How is Copilot utilization in the contoso organization? Who uses it most?
Show me AI credit usage — which models cost the most?
List all inactive users and create suggestions to remove their seats
List the cost centers in my enterprise and who belongs to each
Create a $200 individual AI credit budget for user alice
Compare Copilot utilization across organizations — which has the most waste?
```

Multi-turn context is preserved within a session:

```
You: Show me inactive users in contoso
AI:  Found 5 inactive users... Should I create removal recommendations?
You: Yes, create them
AI:  Recommendations created, estimated savings of $285/month
You: Actually, skip user alice — she's on parental leave
```

### Saved prompts

Keep the questions you ask every week in the prompt library instead of retyping them.

1. Type the question in the chat box and click **Save** next to it, or hover one of your sent messages and click its **Save** tag.
2. Give it a title (optional) and tick **Share with other admins** if the whole admin team should be able to use it.

![Save Prompt dialog with title, prompt text and the share option](../images/saved_prompts_save_en.png)

3. Next time, click **Prompts** left of the chat box. Click a prompt to put it in the input box and adjust it before sending, or click **Run** to send it immediately. Use the search box when the list grows.

![Saved Prompts library with Run, Edit and Delete actions; a prompt shared by another admin only offers Run](../images/saved_prompts_library_en.png)

Saved prompts also appear as chips on the empty-chat welcome screen, ordered by most recent use. **Edit** and **Delete** (click twice to confirm) are only offered on your own prompts.

![A saved prompt that was run, with the Save tag shown when hovering the sent message](../images/saved_prompts_run_en.png)

### Tool indicators

Tool calls appear inline as tags — spinning while running, green check when complete. You'll commonly see `get_all_seats`, `find_inactive_users`, `get_cost_overview`, `calculate_roi`, `get_usage_report`, `list_cost_centers`, `get_all_budgets`, `record_recommendation`.

### Controls

| Control | Action |
|---------|--------|
| **Send** (Enter) | Send message |
| **Model** | Pick the model for the next message. The list is fetched live from the Copilot SDK, so it only shows models your account can actually use. **Auto** (the default) lets Copilot choose; switching back to Auto resets a session that had an explicit model |
| **Prompts** | Open the saved prompt library (insert, run, edit, delete, search) |
| **Save** | Save the text in the chat box as a reusable prompt |
| **Clear** | Clear conversation history |
| **Stop** | Abort the response in progress |

---

## Dashboard View

Nine tabs, each with its own filters. Sections are collapsible.

> **Enterprise Team filter** — Usage Metrics, AI Usage and Usage Report each have an **Enterprise Team** dropdown next to the Organizations filter, listing every synced team plus a **(No enterprise team)** option for users that belong to none. Since GitHub does not tag any Copilot data with a team, the filter matches on the user login using the synced team rosters; on Usage Metrics the charts are then recomputed from user-level records so they stay accurate. Run a sync (or `Sync` on the Enterprise Teams tab) first to populate the list.

### 1. Usage Metrics

| Section | Visualizations |
|---------|---------------|
| **Active User Trends** | MAU / WAU / DAU area chart, Chat & Agent overlay |
| **Code Productivity** | LOC suggested/accepted trend, acceptance rate |
| **Feature Usage** | Per-feature interactions, code generation, acceptance |
| **Language Distribution** | Horizontal bar chart + code completions by language |
| **Model & AI Credits** | Model usage pie + per-model table: interactions (client telemetry, also counts BYOK prompts), hosted requests (through GitHub) and AI credits; `Auto:` / `Fusion (…):` billing rows are joined to their model |
| **IDE Distribution** | IDE interaction bar chart + detail table |
| **Seat Management** | Seat table with status, team, activity, plan badges |
| **Top Active Users** | Ranked table of the most active users |

### 2. Model Routing & BYOK

Built from the synced usage metrics reports (fields present from late 2026; run **Sync Data**). Same filters as Usage Metrics, shared between the two tabs. With several organizations selected, both sections count each user-day once, so a user in several organizations is not counted several times.

| Section | Visualizations |
|---------|---------------|
| **Model Routing (Auto / Copilot Fusion)** | KPIs (hosted requests, Fusion share, Auto share, enterprise custom model requests); daily requests stacked by routing mode (Manual, Product selected, Auto, Fusion Standard/High/Max/Fast); per-mode requests, tokens and AI credits; Fusion share per client; the models behind Auto and Fusion |
| **Bring Your Own Key (BYOK)** | KPIs (BYOK requests, BYOK users, share of CLI + app requests); daily requests and users; requests by BYOK kind and surface; per-user BYOK share |

AI credits per routing mode come from the billing API (`Fusion (High): <model>`, `Auto: <model>`, plain names for manually selected models) and cover the billing month, not the exact date range. BYOK comes from client telemetry in Copilot CLI and the Copilot app only (not IDEs): it is a lower bound, has no model names, and is not billed by GitHub.

### 3. AI Usage · 4. Usage Report

Built from fetched or uploaded CSVs. Daily trend, model / product / SKU / org / cost-center breakdowns, and a per-user table with quota bars. Filter by org, cost center, product, SKU and date range.

AI Usage also includes an **Input, Output & Cache** section with four summary values and daily trend lines. Its model and user tables include the same four fields as sortable columns. See [Input, output and cache metrics](#input-output-and-cache-metrics) for field names, role visibility and missing-value handling.

### 5. Cost Centers

Cost centers with members and resources, plus a user → cost center mapping.

- **AI credit cap** — a per-cost-center switch for GitHub's *included usage cap*: with it on, the cost center stops at the AI credits its members' licenses already include instead of drawing from the shared enterprise pool. When on, the column also shows `consumed / included allowance`. The switch flips immediately and rolls back with an error if GitHub rejects it, and every change is streamed to the Console panel and written to the audit log. GitHub only allows the cap on cost centers whose resources are users or teams, so rows containing an organization or repository are disabled
- **Download Report** — standalone HTML report for a cost center
- **Share** — publish a tokenized link (`/share/cc/{token}`) that needs no OctoFinance account. Choose **Public** or **Password protected**; update or disable it at any time

### 6. Unassigned Users

Copilot seat holders who belong to no active cost center. Select users, pick a target cost center, and assign them in bulk after a confirmation step.

### 7. Enterprise Teams

Enterprise-level teams and how they actually use Copilot. The **Sync** button refreshes just this dataset.

- **KPI cards** — teams, unique members, members with/without a seat, seat holders outside any team, seat coverage %, monthly seat cost and AI credit cost
- **Teams table** — per team: assigned organizations, members, seats, members without a seat, active members, interactions, AI cost and estimated seat cost. Expand a row to see each member's seat status, organizations, interactions, active days, AI spend and last activity
- **Seat Holders Outside Enterprise Teams** — users holding a Copilot seat that no team covers, so team-based reporting does not silently miss them

> A team's member count can legitimately exceed the seats matched to it: enterprise teams may include unaffiliated users who belong to no organization, and those users never appear in org seat data.
>
> Enterprise team endpoints require a **classic** PAT (`read:enterprise`; `admin:enterprise` for writes) — fine-grained and GitHub App tokens are rejected by GitHub.

### 8. Budgets

All enterprise budgets by scope (enterprise / universal / individual user / cost center / org / repo), showing amount, **used**, **remaining**, usage %, hard-vs-soft limit and alerting. In Current Month mode the numbers come live from GitHub — a **Live from GitHub** badge and a **Refresh live** button confirm it.

### 9. Requests

Two sub-tabs:

- **Review** — pending and historical requests of both types. A **Type** column distinguishes Budget from Cost Center, and **Details** shows either the monthly amount or the `current → requested` move. For budget requests the approved amount is editable inline. Two switches control the write-back:
  - *Apply the change to GitHub on approve* (default on) — untick to record an approval without touching GitHub
  - *Hard limit* (default on, budgets only) — block usage once the budget is exhausted
  Approved requests show a badge (Created / Updated / Applied / Partially applied / Failed / Not synced). Failures show the error and offer a **⟳** retry.
- **History** — a flat, newest-first audit trail of every submission, approval, rejection, amount change and re-sync, with who did it and the GitHub outcome.

> Approving writes to GitHub for real — either a `budget_scope: "user"` AI-credit budget, or a cost center assignment. The PAT needs the **`manage_billing:copilot`** scope, otherwise the approval is recorded but flagged **GitHub sync failed**.

---

## PAT Settings

Open **Settings** in the StatusBar.

### Add a PAT

1. Enter a label (e.g. "Production PAT")
2. Paste your GitHub Personal Access Token
3. Optionally set an **Ent Slug** (required for cost center management — find it in `github.com/enterprises/YOUR-SLUG`)
4. Leave **Include Organizations** ticked unless this enterprise has no organizations and grants Copilot via Enterprise Teams
5. Click **Add PAT** — the user, organizations and Copilot plans are discovered automatically

### Required PAT permissions

These are the scopes for the **data-sync PAT** you add here — the token that reads seats, billing, usage and budgets from the GitHub API.

| Scope | Purpose |
|-------|---------|
| `read:org` | Discover organizations |
| `admin:org` | Read Copilot billing and seats |
| `copilot` | Access Copilot usage metrics |
| `manage_billing:copilot` | AI credit usage, cost centers, and budget writes |
| `read:enterprise` | Enterprise teams (reads). `admin:enterprise` is required to create/modify teams |

> **Enterprise teams need a classic PAT.** GitHub rejects fine-grained and GitHub App tokens on the `/enterprises/{ent}/teams` endpoints, so the Enterprise Teams tab and its filters stay empty unless the data-sync PAT is a classic token with `read:enterprise`.

> **This is not the same token that powers the AI chat.** The Copilot CLI / SDK authenticates separately via the `COPILOT_GITHUB_TOKEN` environment variable (or an interactive `copilot` login), and that one must be a **fine-grained PAT** (`github_pat_…`) owned by a **personal account** with an active Copilot subscription and the **Copilot Requests: Read** account permission. Classic PATs (`ghp_…`) are rejected by Copilot CLI. See [Authenticating GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli).

### Sync configuration

- **Auto Sync on Startup** — sync automatically when the backend starts
- **Sync Cron Schedule** — presets (30min, 1h, 6h, 24h, Off) or a custom cron expression

### When a sync fails

Every sync first checks each PAT with GitHub. If a token was rejected (expired or revoked, HTTP 401), is blocked (HTTP 403), cannot reach GitHub, or a sync ended with errors, a red notice appears under the StatusBar. It shows which PAT failed, which run failed (scheduled, manual, startup…), and when the data was **last synced successfully**, so you know how stale the dashboards are.

![Red notice: a PAT rejected by GitHub and a failed scheduled sync, with the last successful sync time](../images/sync_alert_failed_en.png)

1. Click **Fix in Settings**. The affected PAT carries a badge such as **Expired or revoked** (hover it for the HTTP status and when it was checked).
2. Click **Replace token**, paste a new token and click **Save token**. The token is checked first: if GitHub rejects it too, nothing changes and the error is shown. Label, host, enterprise slugs and settings are kept.
3. A sync starts right away. The notice disappears once a sync finishes without errors.

![Settings: the PAT flagged Expired or revoked, with the Replace token field open](../images/sync_alert_settings_en.png)

**View Console** shows the full log of the failed run. **Dismiss** hides the notice until the next failed check or run.

A PAT that expires within 7 days raises an amber notice so you can renew it before scheduled syncs start failing:

![Amber notice: a PAT expiring in a few days](../images/sync_alert_expiring_en.png)

**Unattended syncs also fetch the billing report CSVs.** Startup and scheduled runs do the JSON sync and then run the same job as the **Fetch CSV** button, so per-user AI credit and spend data stays current without anyone clicking. That adds roughly 5-7 minutes per run.

| Trigger | JSON datasets | Billing report CSVs |
|---|---|---|
| **Sync Data** button | yes | no — kept fast and interactive |
| **Auto Sync on Startup** | yes | yes |
| **Sync Cron Schedule** | yes | yes |
| **Fetch CSV** button | no | yes |

A CSV failure is logged but does not fail the scheduled sync. Because a run can outlast a short cron interval, ticks that arrive while one is still running are skipped rather than queued, so jobs never stack.

> Every sync also checks GitHub for a newer OctoFinance release. If one exists, the **Source Code** button in the top bar turns into a highlighted **New version vX.Y.Z** button that links to that release. The check is detached from the sync and gives up after **30 seconds**, so an offline deployment is unaffected — it only needs outbound access to `github.com` to work.

### GitHub SSO

Client ID, Client Secret, callback URL, admin allow-list, and whether any GitHub user may sign in. See "Enabling GitHub SSO" above.

---

## Console Panel

Toggle via **Console**. Shows tool execution logs with timestamps and real-time sync progress (SSE). Auto-opens when a sync begins.

---

## AI Usage CSV

Per-user AI credit and billed-spend data lives in GitHub's *detailed* billing report CSVs, not in the regular Copilot APIs. There are two ways to get it in, and both feed the same store and merge by date against each other.

### Fetch it automatically (recommended)

Click **Fetch CSV** in the StatusBar. This calls GitHub's billing reports API to request the `detailed` and `ai_credit` reports for the last 31 days, waits for them to generate, downloads them and ingests them. Progress streams into the Console and the button shows a step counter; reloading the page reattaches to a run that is still going.

You usually will not need the button at all: **startup and scheduled syncs run this same job automatically** (see [Sync configuration](#sync-configuration)). The button is there for an on-demand refresh.

A full run takes roughly 5-7 minutes — each report takes 2-4 minutes to generate and GitHub only allows one export in flight per enterprise, so the two are fetched one after the other.

Requires a PAT belonging to an enterprise admin or billing manager with the `manage_billing:enterprise` scope.

Two knobs under **Settings → CSV Fetch** (they affect only the CSV fetch — whether triggered by the button or by a scheduled sync — not the JSON sync):

| Setting | Default | Range |
|---|---|---|
| Poll interval | 60 seconds | 10-600 |
| Give up after | 120 minutes | 5-1440 |

> The billing report CSV API is still in [public preview](https://github.com/orgs/community/discussions/186162) and exports have been reported stalling in `processing`. That is why the timeout exists, and why manual upload is still supported.

### Upload it by hand

1. GitHub.com → Organization/Enterprise Settings → Billing → export the usage report as CSV
2. Click **Upload CSV** in the StatusBar and pick the file
3. The type (AI Usage vs. Usage Report) is auto-detected and the data appears in the matching dashboard tab

### Input, output and cache metrics

The detailed AI Usage CSV can include four additional numeric fields:

| CSV field | Interface label |
|-----------|-----------------|
| `input` | Input |
| `output` | Output |
| `cache_read` | Cache Read |
| `cache_write` | Cache Write |

![Input, output, cache read and cache write summary values and daily trends](../images/ai_usage_tokens.png)

*Illustrative data shown in the shared metrics section used by administrator, personal and cost center owner views.*

These values are summed directly from the matching CSV records. They are displayed separately from AI credits and monetary amounts, without conversion into credits or cost.

| View | Visible data and where to find it |
|------|----------------------------------|
| Administrator | **Dashboard > AI Usage**: totals, daily trends, and model/user table columns, respecting the selected organization, cost center, enterprise team, user and date filters |
| Regular user | Personal dashboard: own totals, daily trends and model details within the selected period |
| Cost center owner | Select an authorized cost center in the role selector, then open its usage view: center totals, daily trends, model details and member table columns within the selected period |

The section is shown when the view has AI Usage CSV records. Missing columns, blank cells and invalid values are not treated as zero. A metric with no valid values displays **Not reported** (localized in the selected interface language), while a reported zero displays **0**. Trend lines are drawn only for fields with reported daily values.

If a period combines older exports without these fields and newer exports with them, only the reported values contribute to each metric. The four totals may therefore cover fewer records than the AI credit or cost totals.

Existing CSVs containing these columns do not need to be imported again: refresh the page after deploying the update. Fetch or upload a newer detailed export only if the stored data lacks the fields. On narrow screens, scroll the detail tables horizontally to see all columns.

### How the data is stored and merged

Each CSV flavour is kept in a **single** file, mirroring the `{org}_latest.json` convention of the other datasets:

| Flavour | File |
|---|---|
| AI credit, per user per model | `data/ai_usage_csv/ai_usage_latest.csv` |
| Billed usage, per user per SKU | `data/usage_report_csv/usage_report_latest.csv` |

Merging uses **the date as the primary key, and a date is atomic**. A billing export is authoritative for every day it covers, so ingesting one *replaces every stored row for those days* rather than merging row by row. A day can therefore gain or lose rows.

Concretely, suppose the store holds:

```
2026-08-01   alice, bob, carol      (3 rows)
2026-08-02   alice, bob             (2 rows)
2026-08-03   alice, bob, dave       (3 rows)
```

and you ingest an export that contains **only 2026-08-02**, with four rows:

```
2026-08-02   alice, bob, erin, frank
```

The result is:

```
2026-08-01   alice, bob, carol           unchanged — the export said nothing about this day
2026-08-02   alice, bob, erin, frank     all 2 old rows dropped, all 4 new rows kept
2026-08-03   alice, bob, dave            unchanged
```

The same rule shrinks a day: if the next export has a single row for 2026-08-01, that day ends up with exactly one row and `alice`/`bob`/`carol` are gone. This is what makes restatements self-correcting — when GitHub revises a day's usage after the fact, the correction fully replaces the old figures instead of piling up alongside them.

Re-fetching a range you already have is therefore safe and idempotent: every row comes back, every row is replaced, and the totals do not move.

Two consequences worth knowing:

- **A day absent from the export is never touched.** If a day legitimately becomes empty upstream, its old rows stay until an export covering that day includes it again.
- **Upload the file as GitHub delivers it.** Excel rewrites dates such as `2026-09-01` to `2026/9/1` when it saves a CSV. Such dates are converted on import, and days imported that way by earlier versions are corrected automatically. A date whose day and month cannot be told apart (`9/1/2026`) is refused with a message instead of being guessed.
- **Ingest whole exports, not filtered slices.** Because a day is replaced wholesale, uploading a CSV hand-filtered to one organization will drop the other organizations' rows for the days it covers. The enterprise-level exports that **Fetch CSV** pulls always contain every organization, so this only affects manual uploads.

### Migrating from older versions

Earlier versions wrote one timestamped file per upload. On startup any such files are merged into the single `_latest.csv` — oldest first, so newer exports win per date — and then removed. Nothing is lost: the column set is widened to the union of all files, so the extra `input`/`output`/`cache_read`/`cache_write` columns the API export carries survive alongside older uploads that lack them.

---

## Troubleshooting

> **A red "Data sync is failing" notice** means the last sync or token check failed; see [When a sync fails](#when-a-sync-fails).

| Symptom | Fix |
|---------|-----|
| GitHub authorized you but you land back on the login page | Browse OctoFinance on exactly the host in the OAuth callback URL — the cookie is stored on the callback origin. Leave **Callback URL** blank to auto-detect |
| Behind a reverse proxy, SSO or cookies misbehave | Start uvicorn with `--proxy-headers --forwarded-allow-ips="*"` so scheme/host are detected and cookies are marked `Secure` on HTTPS |
| `Session cookie presented but not found` in the log | Multiple workers are not sharing the same `data/` directory |
| Budget approval shows **GitHub sync failed** | The data-sync PAT lacks `manage_billing:copilot`, or no enterprise/org is reachable. Fix the PAT and hit the **⟳** retry |
| AI chat never becomes ready / `AI Starting...` forever | The Copilot CLI token is missing or the wrong type. It must be a fine-grained PAT with **Copilot Requests: Read**, owned by a personal account with an active Copilot subscription — classic `ghp_…` tokens are not supported. Dashboards and sync are unaffected |
| Budgets look stale | Switch to **Current Month** (always live) or press **Refresh live** on the Budgets tab |

---

## Demo Mode

When presenting to people outside the company, turn on **Demo mode** in the user menu (top right). Every GitHub user name is replaced by an alias such as *Humble Fox*, and avatars are hidden, on every dashboard, in filters, in AI chat replies and in the Console. A **Demo mode** badge appears in the status bar.

![User menu with Demo mode turned on](../images/demo_mode_menu_en.png)

![Cost centers in demo mode: members and the user to cost center mapping show aliases](../images/demo_mode_cost_centers_en.png)

You can keep working normally: pick an alias in the user filter, or ask the AI about one, and the real user is queried behind the scenes.

![AI chat in demo mode: a follow-up question about an alias](../images/demo_mode_chat_en.png)

- It only affects your browser; other admins and the server are unchanged. Turn it off the same way.
- The cost center report ZIP download is disabled while it is on, because those reports contain real names.
- Names you typed yourself (cost center or team names) are shown as written, so avoid personal names there if you present often.

## UI Tips

| Feature | How |
|---------|-----|
| Resize sidebar | Drag the divider between sidebar and main content |
| Collapse a panel or section | Click its header |
| Switch view | Chat / Dashboard in the StatusBar |
| Send a message | Press Enter |
| Persistence | Theme, language, period mode, sidebar width, filters and panel states are saved in your browser |
