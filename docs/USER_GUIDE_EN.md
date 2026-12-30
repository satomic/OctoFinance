# OctoFinance Complete User Guide

Applies to **v2.5.0**. [简体中文](USER_GUIDE_CN.md)

OctoFinance brings GitHub Copilot seats, adoption, AI credits, billing and budgets into one workspace, with an AI assistant for analysis and operational tasks. This guide is organized around the three user roles.

All screenshots use the **English interface and light theme**. Both language editions reuse the same images. A few older screenshots still show an earlier release, so tab counts and control positions may differ slightly from v2.5.0. Screenshots of role views and of tables that would otherwise contain real accounts use illustrative logins such as `alex-demo`; they are not actual users, budgets or grants.

**Contents**

1. [Administrators: Setup, Analysis and Governance](#admin)
2. [Cost Center Owners: Manage Your Assigned Centers](#owner)
3. [Regular Users: Personal Usage and Requests](#user)

| Capability | Administrator | Cost Center Owner | Regular User |
|------------|---------------|-------------------|--------------|
| Global dashboards, AI chat, sync and CSV import | Yes, within configured PAT permissions | No | No |
| Personal usage and requests | Uses the administrator workspace | Available through personal view | Yes |
| Center usage and member details | Yes | Assigned centers only | Own membership and related summaries only |
| Change AI Credit Cap | Yes, subject to GitHub restrictions | Read-only | No |
| Set member individual budgets directly | Yes | Eligible members only, with a verified enabled cap | Submit a request instead |
| Grant ownership, review requests, configure PAT/SSO | Yes (enabled organization owners and budget managers also review their members' budget requests, see 2.6) | No | No |
| Audit log | Yes | No | No |

> **Keep the units separate.** A seat grants access. AI credits measure model consumption. A budget controls monetary spending. The CSV fields `input`, `output`, `cache_read` and `cache_write` are additional usage measures, not interchangeable with credits or dollars. Displayed data depends on permissions, the last sync and imported report coverage; it is not necessarily a live final invoice.

<a id="admin"></a>
## Chapter 1: Administrators

### 1.1 Identity and First Use

Administrators include the local administrator account, GitHub accounts in the SSO administrator allow-list, and owners of configured PATs. Other GitHub users normally enter the personal portal; an ownership grant adds access to specific cost center views.

Recommended setup order:

1. Open the deployment URL. Development commonly uses `http://localhost:5173`; use the published domain in production.
2. Create the local administrator account on first access and store the credentials securely.
3. Add a data-sync PAT in **Settings**, then verify discovered organizations and enterprises.
4. Run **Sync Data** and inspect **Console** for results.
5. Run **Fetch CSV** or use **Upload CSV** for detailed billing data.
6. Configure GitHub SSO and test access with a regular user.
7. Assign cost center owners and verify their role selector and data scope.

See [README](../README.md) for installation and deployment. Regular users do not need to add PATs or install Copilot CLI.

### 1.2 PATs and Enterprise Scope

Open **Settings > GitHub Personal Access Tokens**.

![English light-theme Settings panel with the PAT list, the Add PAT form and sync settings](../images/settings_pat_en.png)

A saved token is shown masked (`ghp_***lOsO`), with its GitHub owner and the number of discovered organizations. The same panel also holds Sync Settings, CSV Fetch and GitHub SSO further down.

| Field | Purpose |
|-------|---------|
| Label | A recognizable token name. The saved label is displayed separately from the GitHub account owner |
| Token | The data-sync PAT. Never include it in screenshots, chat or shared documents |
| Host | Leave blank for github.com. For GHE.com (GitHub Enterprise Cloud with data residency) enter the tenant host, such as `acme.ghe.com`; the token is then used against `api.acme.ghe.com` |
| Ent Slug | The enterprise identifier from a URL such as `github.com/enterprises/example-enterprise`; specify it when automatic discovery is incomplete. You can paste the whole URL (for example `https://acme.ghe.com/enterprises/acme`): the slug is extracted and, when Host is blank, the host is taken from the URL |
| Include Organizations | Whether to scan organizations. Disable when the enterprise uses Enterprise Teams and organization scanning is not needed |

**Add PAT** validates and discovers the account scope; data sync runs in the background. Multiple PATs can cover different scopes. Discovering an organization does not prove that the token can read all its billing data or perform every operation.

**Organization scanning and enterprise seat collection are independent.** Enabling Include Organizations must not suppress enterprise seat sync. Enterprise seats already represented in organization data are excluded from the supplementary enterprise view on read, preventing double counting. An orgless enterprise can legitimately have an empty Organizations list and still have Copilot seats.

**GHE.com (data residency).** Each PAT belongs to one host, shown as a badge next to the PAT when it is not github.com. All data sync, CSV fetches, cost center, budget and Enterprise Teams operations for that PAT go to its host, and profile links in dashboards and cost center reports point to the same host. github.com and GHE.com PATs can be configured side by side, but an organization or enterprise slug that exists on both hosts would share one data file, so keep slugs distinct. Firewalled deployments must allow outbound HTTPS to `api.<tenant>.ghe.com`, `copilot-reports.<tenant>.ghe.com`, `<tenant>.ghe.com` and `*.blob.core.windows.net`. See [GHE.com compatibility](GHE_COMPATIBILITY.md).

Changing the organization toggle reruns discovery and sync. Removing a PAT affects future access but does not cancel GitHub seats or revoke the token on GitHub.

| Permission or credential | Main use and limits |
|--------------------------|---------------------|
| `read:org` and applicable organization administration permissions | Discovery, organization seats and billing, subject to account role and endpoint requirements |
| `copilot` or applicable Copilot permissions | Copilot usage data |
| `manage_billing:copilot` | Copilot budget writes and related cost center operations, with the required management role |
| `manage_billing:enterprise` | Automatic detailed billing CSV requests by an enterprise administrator or billing manager |
| Classic PAT with `read:enterprise` | Enterprise Teams reads |
| Classic PAT with `admin:enterprise` | Enterprise Teams creation and changes |
| Separate Copilot CLI authentication | AI chat; configuring a data-sync PAT alone does not guarantee chat authentication |

Enterprise Teams endpoints reject fine-grained PATs and GitHub App tokens. AI chat follows the Copilot CLI/SDK authentication requirements. For a GHE.com tenant, the chat token must be issued on that tenant. OctoFinance detects which configured GHE.com host (from your PATs or the SSO host) the token belongs to and points the CLI at it automatically, including when the GHE.com PAT is added after startup. The token is only checked against those configured hosts. To choose the host yourself, set `COPILOT_GH_HOST=<tenant>.ghe.com` (or `GH_HOST`), which always wins. Classic PATs are never used for chat because the CLI rejects them. When using a token, check the personal account, active Copilot subscription and Copilot Requests permission requirements in the [CLI authentication guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli).

### 1.3 GitHub SSO

1. Create an OAuth App in GitHub under **Settings > Developer settings > OAuth Apps**. For GHE.com, create it on your tenant (`https://<tenant>.ghe.com`) and enter that host in the **GitHub host** field; github.com OAuth Apps cannot sign in GHE.com users.
2. Set Homepage URL to the actual OctoFinance browsing URL.
3. Set Callback URL to `https://your-domain/api/auth/github/callback`.
4. Enter Client ID and Client Secret in OctoFinance **GitHub SSO** settings and verify the callback URL.
5. Configure administrator GitHub logins and **Allow any GitHub user to sign in**.
6. Test administrator and regular-user access in separate browser sessions.

![GitHub Register a new OAuth app form with the homepage and callback URL fields highlighted](../images/github-oauth.png)

Restricting regular-user sign-in can also prevent cost center owners from entering their portal. SSO does not automatically grant Copilot seats or cost center ownership.

The browsing origin and callback origin must match. Cookies are not shared between `localhost`, `127.0.0.1` and a production domain. A reverse proxy must forward the original host and protocol correctly; multiple workers must share the session store.

### 1.4 Navigation, Theme and Time Range

| Entry | Purpose |
|-------|---------|
| Chat / Dashboard | AI conversation or nine dashboard tabs |
| All Time / Current Month | Collected history or the current billing cycle |
| Settings | PATs, scheduling, CSV fetch parameters and SSO |
| Console | Tool activity, sync progress and failures |
| Sync Data / Fetch CSV / Upload CSV | API sync, automatic report retrieval and manual report import |
| User menu | Identity, language, theme, demo mode and sign-out |
| Help assistant (bottom-right button) | Ask where a feature is or how to configure it; links in its answers open the page and highlight the control. Answers from the product guide only, never your data. Also available to regular users and cost center owners |
| Overview / Organizations | Seat and cost summaries and discovered organization scope |
| Sessions / Pending Actions | Conversation management and AI recommendation review |

Eight languages are supported. Theme, language, filters and some collapsed states persist in the browser. Expand sections using their headings, scroll wide tables horizontally and resize the sidebar as needed.

**Demo mode** (user menu, administrators) replaces every GitHub user name with an alias such as *Humble Fox* and hides avatars on all pages, in filters, AI replies and the Console, for presenting to outsiders. It is a per-browser switch like the theme; a badge in the status bar shows it is on. Filtering by an alias or asking the AI about one still queries the real user. The cost center report ZIP download is disabled while it is on, and names typed into cost center or team names are not changed.

![User menu with Demo mode turned on and the Demo mode badge](../images/demo_mode_menu_en.png)

**Current Month does not make every dataset live.** CSV charts filter already imported records. Budget views and personal budgets support live reads, but check source labels and errors. Seats and memberships are snapshots from the latest sync; a date filter does not reconstruct historical access assignments.

### 1.5 Sync and CSV Maintenance

Sync Settings and CSV Fetch live in the same Settings panel shown in [1.2](#12-pats-and-enterprise-scope).

| Source | Contents |
|--------|----------|
| API cache | Seats, billing summaries, Copilot usage, cost centers, budgets and Enterprise Teams |
| AI Usage CSV | Per-user, per-model credits, amounts, quota and input/output/cache fields |
| Usage Report CSV | Detailed billed usage by product, SKU, user, organization and cost center |

| Trigger | API datasets | CSV reports |
|---------|--------------|-------------|
| Sync Data | Updated | Not fetched |
| Auto Sync on Startup | Updated | Fetched afterward |
| Sync Cron Schedule | Updated | Fetched afterward |
| Fetch CSV | No full API sync | Requested, downloaded and imported |
| Upload CSV | No full API sync | Selected file imported |

**Manual sync:** click Sync Data and inspect Console. One failed dataset does not mean the entire run failed. Identify the affected organization, endpoint and response, correct access, then retry.

**Scheduling:** enable startup sync or choose a preset/custom cron schedule. Scheduled ticks are skipped while a previous run remains active. CSV failures are logged separately and do not mean every API dataset is unavailable.

**Failure notice:** every sync, including scheduled ones, first checks each PAT with GitHub. A rejected (expired or revoked), blocked or unreachable token, or a run that logged errors, shows a red notice under the status bar with the failed run and the time data was **last synced successfully**. **Fix in Settings** opens the PAT list, where the affected PAT is flagged and **Replace token** swaps in a new token without re-adding the PAT. A PAT that expires within 7 days shows an amber notice. Dismiss hides a notice until the next failure. The outcome is saved in `data/sync_status.json` and survives restarts.

![Red notice for a PAT rejected by GitHub and a failed scheduled sync](../images/sync_alert_failed_en.png)

**Automatic reports:** Fetch CSV requests the latest 31 days of `ai_credit` and `detailed` reports. GitHub generation generally takes minutes and can take longer. Polling and timeout settings control the wait; Console shows progress. Reloading the page lets you observe an active job rather than requiring another export.

**Manual import:** export complete detailed reports from GitHub and choose Upload CSV. Type detection is automatic. Verify coverage dates and the matching tab afterward. Summarized exports cannot replace the per-user detail needed by these dashboards.

> **Replacement is atomic by date.** If a new export covers a day, all stored rows for that day are replaced. Dates not covered remain unchanged. Never upload a slice containing only one user or organization: it could remove other rows for those days. Reimporting the same complete data does not add duplicate consumption.

All Time means collected history, not every record GitHub has ever held. Missing columns in older exports are not invented; later imports preserve the expanded column set.

### 1.6 AI Chat and Recommendations

![English light-theme AI conversation showing a cost and ROI analysis](../images/chat.png)

This existing screenshot illustrates the conversation and sidebar layout; available models and figures depend on the current environment.

1. Create a session and select Auto or an available model.
2. Specify the enterprise or organization, time period and question.
3. Check tool calls, source dates and numerical evidence.
4. Before writes, verify targets, impact and required approval.
5. Review recorded recommendations in Pending Actions and approve execution or reject them.

**Chat credentials.** Configure the account chat signs in with under **Settings > AI Chat (Copilot)**: a fine-grained PAT of a user with an active Copilot seat and the Copilot Requests permission, plus an optional host (blank detects github.com or your GHE.com host automatically). A token saved here takes precedence over the `COPILOT_GITHUB_TOKEN` environment variable, and saving reconnects chat without a restart. The status line shows the source of the token and the account and host chat is signed in as. It also explains failures: a rejected token (chat then falls back to the local Copilot CLI login), or a seat or policy problem reported by Copilot (for example `403 not authorized to use this Copilot feature`).

```text
Compare Copilot utilization across organizations using the latest synced data.
Find users inactive for 30 days. Create recommendations only; do not remove seats.
Which models consumed the most AI credits this month? Include the source period.
List cost centers and budgets in example-enterprise without making changes.
Explain shared cost center budgets versus per-member budgets before creating one.
How is Copilot Fusion used, and how many AI credits does each Fusion level use?
Who uses BYOK, which kind, and how much of their CLI usage is it?
```

**Saved prompts.** Save routine questions instead of retyping them: click **Save** next to the chat box (or the **Save** tag when hovering one of your sent messages), give the prompt a title and optionally share it with the other admins. **Prompts** left of the chat box opens the library: click a prompt to insert it and adjust it before sending, or **Run** to send it right away. Shared prompts from other admins show *Shared by &lt;login&gt;* and can be used but not changed. Prompts are stored on the server (`data/saved_prompts.json`), so they follow you across browsers.

![Saved Prompts library above the chat box with Run, Edit and Delete actions](../images/saved_prompts_library_en.png)

Sessions can be created, switched, renamed and deleted. Send submits, Stop interrupts a response, and Clear clears the conversation. Sessions retain multi-turn context. Model selection affects subsequent messages, not business permissions.

Tools cover seats, usage, billing, cost centers, budgets and Enterprise Teams. Two of them answer questions about model routing and BYOK, `get_model_routing` and `get_byok_usage`, with the same numbers as the [Model Routing & BYOK](#18-model-routing--byok) tab. Some management operations are available through AI tools rather than dedicated forms. **Confirmation or approval can invoke real APIs.** Not every write necessarily creates the same pending-action entry. Confirm business authorization before removing seats, members, budgets or centers; audit logs are not a substitute for review.

### 1.7 Usage Metrics

![English light-theme Usage Metrics dashboard with seat KPIs and active-user trends](../images/usage_metrics_en.png)

This view uses API usage and seat data to answer whether Copilot is being used, which features are adopted and where seats may be idle.

| Section | Interpretation |
|---------|----------------|
| KPIs | Seats, active seats, utilization, estimated monthly cost and waste |
| Active User Trends | DAU, WAU, MAU, Chat and Agent adoption |
| Code Productivity | Generation and acceptance activity, lines of code and acceptance rate |
| Feature / Language / IDE / Model | Adoption across workflows and environments |
| Seat Management | Accounts, plans, teams, assignment dates, last activity and pending cancellation |
| Top Active Users | Highly active users within the collected scope |

The model table has three measures. **Interactions** come from client telemetry and also count BYOK prompts under the same model name. **Hosted requests** are the requests that went through GitHub. **AI credits** come from billing; rows billed as `Auto: <model>` or `Fusion (High): <model>` are added to their model. When BYOK was used in the selected range, a note above the table gives the approximate number of BYOK requests. How each request chose its model is on the [Model Routing & BYOK](#18-model-routing--byok) tab.

Filter by organization, enterprise team, user and date. Teams are joined by GitHub login against synced rosters. Some filtered aggregates are rebuilt from user-level reports and need not exactly match unfiltered organization summaries.

Seat cost and waste are estimates, not final invoices. Inactivity does not automatically justify removal: check onboarding, leave, responsibilities and assignment method. Code volume and acceptance rate should not be used alone to assess individual performance.

### 1.8 Model Routing & BYOK

This tab sits between Usage Metrics and AI Usage (`#/dashboard/routing`). It shows how Copilot chose the model for each request, and how much work goes to models that users bring themselves. It uses the same filters as Usage Metrics, and the two tabs share them. The data comes from Sync Data. The fields exist in Copilot usage metrics reports from late 2026, so run Sync Data after upgrading; for older periods each section explains that no data is available.

![English light-theme Model Routing section with requests and AI credits per routing mode](../images/model_routing_en.png)

**Model Routing (Auto / Copilot Fusion)** counts the requests that went through GitHub, split by how the model was chosen:

| Routing | Meaning |
|---------|---------|
| Manual (specific model) | The user picked a model |
| Product selected | Copilot code review and cloud agent chose the model |
| Auto | Auto picked the model |
| Fusion Standard / High / Max / Fast | Copilot Fusion effort levels; Fast is used only by VS Code inline chat |
| Unknown | The report gave no selection mode |

The section shows KPIs (hosted requests, Fusion share, Auto share, and enterprise custom model requests when there are any), a daily chart stacked by routing, a table per routing mode, the Fusion share per client, and the models Auto and Fusion used. Read it with these points in mind:

- Requests are successful model calls. One prompt can make several, especially in agent mode, so they are not a prompt count.
- **AI credits** per routing come from billing, where Fusion is billed as `Fusion (High): <model>` and Auto as `Auto: <model>`. Specifically requested models are billed under the plain model name; their credits, including code review and cloud agent, are on the Manual row. Credits cover the billing month shown above the table, not the exact date range. With a user or team filter, credits show `—`, because billing has no user dimension.
- Copilot CLI reports Auto as Copilot Fusion (Auto Balance as Fusion Standard, Auto Intelligence as Fusion High). Fusion Standard can also include Auto Balance requests from clients without Fusion support, so do not measure Fusion adoption from Fusion Standard alone.
- Fusion picks the model for each request, so one effort level often appears with several models. Fusion Max can cost many times more than Fusion Standard for the same prompt; the per-mode credits and the client table show who uses it.

![English light-theme BYOK section with requests by kind and per-user BYOK share](../images/byok_en.png)

**Bring Your Own Key (BYOK)** covers requests that Copilot CLI and the Copilot app sent straight to a provider the user configured:

| Kind | Meaning |
|------|---------|
| Local model (user-run, e.g. Ollama) | A model server the user runs, such as Ollama or LM Studio |
| Copilot-managed local model | A local model that Copilot installs and runs |
| Local model via Auto | A local model chosen by Auto |
| Own key (hosted provider) | The user's own key for a hosted model provider |

The section shows BYOK requests, BYOK users and the BYOK share of all CLI and app requests, a daily chart of requests and users, a table by kind and surface, and a per-user table with each user's BYOK share.

- BYOK is reported from client telemetry in Copilot CLI and the Copilot app only. IDEs are not covered, telemetry can be turned off, and some local providers report no tokens, so the numbers are a lower bound. No model names are reported.
- BYOK requests are part of the CLI and app totals, not extra usage. GitHub does not bill them, so they never appear in AI credits; the provider may still charge.
- Enterprise custom models are configured by enterprise or organization owners and go through GitHub. They are counted under Model Routing (the custom model requests KPI), not here.

**Counting across organizations.** A user who belongs to several organizations appears with their full activity in each organization's report. When more than one organization is selected, both sections count every user and day once, so a user's requests are not multiplied by their number of organizations. With a single organization, its own report is used and gives the same result.

### 1.9 AI Usage and Input/Output/Cache

This tab uses detailed AI credit CSV data. Check coverage first, then filter organizations, cost centers, teams, users and dates. Review credits, cost, daily trends and model/organization breakdowns. User tables include quota, active days and Auto / Fusion share. Models billed through Auto or Copilot Fusion carry a tag (**Auto**, **Fusion Standard**, **Fusion High**, **Fusion Max**), so a model used through Fusion and the same model picked by hand appear as separate rows. Sortable headings support comparisons.

![English light-theme AI Usage tab with credit KPIs and the daily credit trend](../images/ai_usage_en.png)

| Field | Display | Caution |
|-------|---------|---------|
| `input` | Input usage | Preserves the reported value, without credit conversion |
| `output` | Output usage | Not the same as accepted lines of code |
| `cache_read` | Cache reads | Not a direct monetary savings figure |
| `cache_write` | Cache writes | Shown separately from reads |

![English light-theme input, output and cache totals with daily trends](../images/ai_usage_tokens.png)

These metrics have totals, trends and model/user detail. Missing, blank or invalid values display **Not reported**; a reported zero displays `0`. Mixed old/new exports sum reported values only, so coverage may be smaller than for credits and cost. Missing does not mean zero consumption. Existing stored CSVs containing the columns need no reimport.

### 1.10 Usage Report

Usage Report focuses on products and SKUs, whereas AI Usage focuses on models. It shows daily amounts, product/SKU breakdowns, organization/center totals and user-level billed usage. Use the product, SKU, organization, center, team, user and date filters available on the tab.

![English light-theme Usage Report tab with gross, net and discount totals and the product and SKU breakdown](../images/usage_report_en.png)

| Amount | Meaning |
|--------|---------|
| Gross | Original reported amount |
| Discount | Reported discount |
| Net | Amount after discounts |

Reconcile using the same period, scope and gross/net basis. AI Usage gross, Usage Report net, estimated seat costs and consumed budgets may overlap; do not simply add them into a total invoice.

### 1.11 Cost Centers, Cap and Ownership

![English light-theme cost center list with resource tags, AI Credit Cap toggles and the user to cost center mapping](../images/cost_centers_en.png)

The cost center table carries the Cap toggle and the Share action per center. The mapping table below shows how each user reaches a center, either directly or through an organization or team resource.

Select the enterprise and centers, filter active/archived state and expand members and resource sources. Administrators can also use AI tools to create or rename centers and manage resources. New centers default to an enabled included usage cap, subject to GitHub's response.

**AI Credit Cap** is GitHub's included usage cap. When enabled, the center is constrained by credits included with its members' licenses rather than continuing into the shared enterprise pool. It is not an arbitrary dollar budget. Only administrators can change it. GitHub resource-type restrictions can disable the control. The UI updates optimistically, then rolls back with an error if GitHub rejects the change; Console records progress.

**Assign an owner:**

1. Expand an active center and locate the member.
2. Enable **Cost center owner** for that member.
3. Ask them to sign in with the matching GitHub account and select the center in the role dropdown.
4. Verify access is limited to the authorized scope.

Multiple owners and multiple centers per owner are supported. Revoking ownership does not remove membership or a Copilot seat. Center membership, ownership and administrator access are distinct.

**Download Report** produces standalone HTML. **Share** creates a public or password-protected link that can be updated or disabled. Recipients need not sign in and do not gain ownership. Handle links as financial/personnel data; disabling a link does not revoke files already downloaded.

![English light-theme Share Report dialog with the share link, public and password-protected access options](../images/cc_shares.png)

### 1.12 Unassigned Users

Candidates are collected Copilot seat holders who are not in an active cost center, not the full enterprise directory and not users without seats. Archived/deleted centers do not count as an active assignment.

![English light-theme Unassigned Users tab with seat holders that belong to no active cost center](../images/unassigned_users_en.png)

1. Select an enterprise, search users and verify sync coverage.
2. Select accounts and a target center.
3. Review the confirmation and perform the bulk assignment.
4. Inspect individual outcomes and refresh.

Direct enterprise-team seats can participate even without organization membership. An empty list can mean everyone is assigned or data is missing. Assignment changes real GitHub resources.

### 1.13 Enterprise Teams

Review team members, assigned organizations, matched seats, active users, usage and estimated cost. Expand members for detail; a separate section identifies seat holders outside every team. Dedicated Sync refreshes rosters used by Enterprise Team and No enterprise team filters elsewhere.

![English light-theme Enterprise Teams tab with coverage KPIs, the team table and seat holders outside every team](../images/enterprise_teams_en.png)

GitHub usage does not carry a native enterprise-team dimension; OctoFinance joins by login. Users can belong to multiple teams, so adding team totals can overcount unique users or usage. Membership counts larger than matched seat counts are not necessarily errors.

Creation, updates and member/organization assignment are available through administrator AI tools with write permissions. Team model availability policy management is not currently supported.

### 1.14 Budgets

Filter enterprise budgets by scope and search. Review amount, consumed, remaining, percentage and hard/soft limit; use live refresh where needed and inspect source status.

![English light-theme Budgets tab with budget KPIs, the scope chart and the budget table](../images/budgets_en.png)

| Scope | Meaning |
|-------|---------|
| Universal / `multi_user_customer` | A common personal budget rule for all users, not one shared total |
| Individual / `user` | A specific user's budget |
| `cost_center` | One shared center budget |
| `multi_user_cost_center` | The same personal budget rule for each member of the center |
| Enterprise, organization, repository and others | The scope returned by GitHub |

Each row ends with a **⋮** menu: **Edit** changes the amount, hard limit, alerts and alert recipients; **Delete** removes the budget after a confirmation. Both apply to GitHub immediately, show GitHub's error in the dialog when it refuses, and are recorded in the Audit Log. The scope cannot be edited.

AI tools support creation, updates, deletion and batch individual budgets; individual budgets can also be provisioned through request approvals. Specify scope, target, amount and hard limit. Updating an existing budget does not directly change its scope; evaluate overlapping rules before changing scope through new budgets.

**Scheduled budget changes**, below the table, change a budget at set times: once, every week or every month, with any number of steps up to 12, and back to the original amount if wanted. A typical use is raising a budget while many credits are left at the end of the month and restoring it on the 1st. Start with **New plan** or **⋮ > Schedule change**. The next change appears beside the amount, each plan lists what already ran, and plans can be paused, edited or deleted (with the option to restore the original amount first). The server runs them even when nobody is signed in and retries failures.

![Scheduling a month-end increase](../images/budget_schedule_dialog_en.png)

Copilot budgets use monthly cycles and dollar amounts. A hard limit blocks further applicable use at the limit; a soft limit is not equivalent to blocking. Personal budgets, included credits and center Cap settings do not replace one another.

### 1.15 Requests: Review and Provisioning

A red number on **Dashboard** and on the **Requests** tab shows how many requests are waiting. Budget requests may also be decided by the owners or budget managers of the member's organization; the first decision counts. Review contains budget and cost center requests. History records submissions, decisions, amount changes and retries.

![English light-theme Requests review tab with request KPIs, the approval controls and the request table](../images/requests_review_en.png)

1. Filter pending requests and verify requester, type, justification and target.
2. Adjust the approved budget amount if appropriate; for a center move, check both old and new centers.
3. Enter a review comment and set the budget hard-limit option.
4. Check **Apply the change to GitHub on approve**.
5. Approve or reject, then inspect the GitHub result.

| Result | Follow-up |
|--------|-----------|
| Created / Updated / Applied | A successful result was returned; verify the scope |
| Partially applied | Inspect successful and failed steps separately |
| Failed | Correct access or target errors and retry sync |
| Not synced / Skipped | Approval may exist only locally, without a GitHub write |

**Approved is not proof that GitHub changed.** Disabled write-back or provisioning failure can leave an approved local record. Direct user reassignment can move the user out of the previous center. Organization/team-inherited membership cannot simply be changed as a direct user assignment.

### 1.16 Console, Troubleshooting and Routine Checks

Console shows timestamped tool activity and sync progress. AI startup does not necessarily prevent viewing cached dashboards. Sync also triggers a release check; the source-code entry can indicate a newer version.

![English light-theme Console panel with timestamped INFO, WARN and ERROR sync lines](../images/console_en.png)

Each line carries a timestamp, a source tag and a level. An `[ERROR]` line names the affected organization, the HTTP status and the reason, which is normally enough to identify the missing permission or policy.

| Symptom | Check |
|---------|-------|
| Red "Data sync is failing" notice | The PAT named in it: replace an expired or revoked token in Settings; check SSO authorization for HTTP 403 |
| Empty seats | PAT, enterprise slug, organization/enterprise endpoint permissions and logs |
| Empty AI Usage | Detailed CSV availability, selected dates and username matching |
| Metrics not reported | Missing, blank or invalid original CSV values |
| Empty Enterprise Teams | Classic PAT, `read:enterprise` and roster sync |
| Budget unchanged | GitHub result, target entity, error and retry status |
| SSO returns to login | Origin, callback, proxy headers and shared sessions |
| AI never ready | CLI installation, separate authentication, subscription and model access |
| Current-month charts lag | Latest CSV date; a live budget does not refresh reports |
| Owner cannot find a center | Login, ownership grant, center state and sign-in policy |

Regularly check sync, unassigned users, model/team cost trends and pending requests before acting on idle-seat recommendations. Keep business approval for real writes. Never share PATs, OAuth secrets or session cookies in troubleshooting messages.

### 1.17 Audit Log

**Dashboard > Audit Log** records who changed what, for administrators only. Each change appears as one sentence in your language, grouped by day, with a category tag and a red **Failed** badge on failures. Click a row for labeled details; **Raw data** shows the stored entry. Filter by category, user, date range or text.

![Audit Log with readable entries grouped by day and one row expanded](../images/audit_log_en.png)

It covers sign-ins (including failures), sign-outs, SSO/PAT/sync/AI chat settings, manual syncs and CSV imports, report sharing, cost center owners and AI Credit Cap, assignments, org owner access and the budget limit, budgets set by owners, budget requests, recommendation decisions, and every write made by AI Chat tools with the signed-in user. Scheduled syncs are not recorded. Secrets are masked before writing. AI Credit Cap entries written before v2.3.0 have no user.

<a id="owner"></a>
## Chapter 2: Cost Center Owners

### 2.1 Authorization and Role Switching

An administrator grants ownership to a center member. Joining a center does not automatically make a user its owner or an enterprise administrator.

![English light-theme role selector with the Platform Engineering cost center owner view selected](../images/owner_role_view_en.png)

Use the top role dropdown to move between personal and owner views. Not reported in this example means additional metrics are unavailable, not that credit pool consumption is zero.

1. Sign in with the authorized GitHub account.
2. Use the top role selector, which defaults to personal view and lists owned centers.
3. Select a center and verify its enterprise, especially when names repeat.
4. Return to personal view for your own usage or personal requests.

Roles refresh periodically and when the window regains focus. Reload after a new grant if necessary. The backend rejects access after revocation even if an older page remains open.

### 2.2 Current Credits and Historical Usage

![English light-theme owner overview with read-only Cap, credit pool and usage](../images/cost_center_owner_usage.png)

| Information | Interpretation |
|-------------|----------------|
| AI Credit Cap | Read-only status; administrators alone can change it |
| Consumed / Included allowance / Remaining | Current-cycle credit pool consumption, allowance and balance |
| Live / Cached / Unavailable | Source and availability; unknown is not zero |
| AI credits / AI cost | Imported CSV consumption and amount for the selected period |
| Billed cost | Detailed billing net amount, potentially different from AI cost's gross basis |
| Members | Current membership count, not a guarantee of report records for everyone |

Selecting historical usage does not turn the current credit pool into a historical snapshot. Even with All Time selected, the pool describes current-cycle constraints. The screenshot uses illustrative data.

### 2.3 Model, Member and Input/Output/Cache Analysis

Confirm center and period, inspect CSV coverage, locate daily spikes, then compare models and members. Ranking charts support credits or amounts and can show only leading entries when many exist; use tables for full detail.

Input, Output & Cache provides four totals and trends, with model and member detail. Not reported means missing, while 0 means a reported zero. Missing fields in an older export do not prove inactivity. Cache volume is not a direct savings amount.

Only authorized center data is accessible. A billing-scope ambiguity warning means some records cannot be attributed reliably. Ask an administrator to reconcile scope instead of treating the displayed result as a complete bill.

**Download AI credits CSV** (top right) saves the rows behind the view (one per user, day and model, in GitHub's report format) for the selected period. It contains only authorized centers. To choose a single month or any dates, select **Custom** in the top bar; see 3.1.

If you manage more than one cost center, a dialog asks which ones to include. Tick **All cost centers** for everything. The result is one CSV file, and its `cost_center_name` column shows which cost center each row belongs to. Cost centers without usage in the period add no rows.

![Choosing the cost centers to combine in one AI credits CSV](../images/owner_multi_cost_center_download_en.png)

### 2.4 Member Individual Budgets

| Condition | Behavior |
|-----------|----------|
| Cap verified enabled, budgets readable, membership and budget match clear | Set/edit allowed |
| Cap disabled | Read-only to avoid expanding spending without the center cap |
| Cap unknown or live verification failed | Read-only until verification is restored |
| Budgets unavailable or multiple candidate budgets | Read-only; administrator investigation required |
| Member left or ownership revoked | Write rejected |
| Amount above **Maximum** (only with the *Organization budget + cost center credit pool* limit, see 2.6) | Write rejected |

1. Open the center's **Settings**.
2. Review the member's amount, consumed, remaining and hard limit.
3. Choose **Set budget** or **Edit budget**.
4. Enter a monthly dollar amount and select the hard-limit behavior.
5. Verify user and center, then choose **Confirm and save**.
6. Check the result and refreshed values.

![English light-theme member individual budget confirmation dialog](../images/cost_center_owner_budget.png)

The screenshot stops before saving. Saving performs a real GitHub individual-budget write and rechecks ownership, membership and Cap. An enabled editor when opened does not guarantee that saving later will still be allowed.

This does not add shared credit to the center or guarantee that the user can consume the entire amount. Other limits may apply first. Follow the amount validation; do not use negative values or zero as an undocumented disable operation.

### 2.5 Boundaries and Troubleshooting

Owners cannot configure PAT/SSO, perform global sync/imports, use administrator AI tools, approve global requests, grant ownership, change Cap or manage unauthorized centers. Report sharing and ownership are independent.

| Problem | Action |
|---------|--------|
| No role selector | Verify the grant and signed-in account |
| Only some centers appear | Only authorized centers are listed, not every membership |
| Members visible but budgets disabled | Check Cap, verification, budget availability and uniqueness |
| Missing member metrics | Inspect report coverage and fields; do not infer inactivity |
| Save returns an authorization error | Refresh ownership, membership and Cap; contact the administrator |

Ask administrators to change center allowances, resources or fix sync failures. Submit your own budget or membership requests through personal view as described in Chapter 3.

### 2.6 Organization Owners

Owners (`admin` role) of each GitHub organization are read on every **Sync Data**. They get no access until an administrator enables them for that organization:

1. Create an organization-scope AI credits budget for the org on GitHub.
2. Open **Dashboard > Org Owners**, select **Sync org owners**, and turn on **Owners may set member budgets** for the org. The switch is disabled for orgs without an organization budget, outside any enterprise, or not yet synced; enabling re-checks the budget on GitHub.
3. Choose the global **Budget limit** for the budgets owners set:
   - **No limit**: any amount.
   - **Individual budgets cannot exceed the organization budget** (default): applies to organization owners only.
   - **Organization budget + cost center credit pool**: applies to organization owners and cost center owners. GitHub counts included credits against an individual budget, while an organization budget only covers paid usage after them, so the limit adds the credit pool of the member's cost center at $0.01 per credit. Example: a $2,000 organization budget and an 11,700-credit pool allow up to $2,117 for that member. The pool is shared by the whole cost center and only counts while its AI Credit Cap is on; otherwise the organization budget alone is the limit. In a cost center owner's view the organization budget is the one of the organization that grants the member's Copilot seat; when there is none, the pool alone is the limit.

![Org Owners tab with the budget limit options and per-organization access](../images/org_budget_access_en.png)

The org owner then selects `Organization owner: <org> (<enterprise>)` in the same role selector used for cost centers. The view shows the organization budget, an **Organization usage** tab with a scope switch (**Billed to this org**, matching the bill and the org budget, or **All usage by members**, whichever org is billed), and a **Settings** tab with member individual budgets. The **Maximum** column shows each member's limit. Saving re-checks the owner role, the member's org membership, the organization budget and, when it counts, the cost center credit pool on GitHub. A member's individual budget is shared across the enterprise, so another owner or an administrator may change it later; the latest save applies.

**Download AI credits CSV** at the top right saves one row per user, day and model for the selected period and scope. With **All usage by members** it also contains rows billed to other organizations, without their repository names. The data comes from the report the administrator fetched for the whole enterprise.

If you manage more than one organization, a dialog asks which ones to include. Tick **All organizations** for everything. The result is one CSV file, and its `organization` column shows which organization each row is billed to. Organizations without usage in the period add no rows.

![Choosing the organizations to combine in one AI credits CSV](../images/owner_multi_org_download_en.png)

![Organization owner usage with the Download AI credits CSV button](../images/owner_download_toolbar_en.png)

![Organization owner view: organization budget and all usage by members](../images/org_owner_usage_en.png)

![Member budget confirmation with the organization budget limit](../images/budget_limit_editor_en.png)

A red number on **Review requests** in the top bar shows how many budget requests of your members are waiting; the role selector shows it per organization. The **Requests** tab lists them with the current budget and maximum. **Approve** saves the budget to GitHub under the same checks as a direct change; a refused change leaves the request pending.

![Requests tab of the organization view](../images/org_budget_requests_en.png)

Under **Settings**, the ⏱ button beside a member and the section **Scheduled budget changes** set up changes for later, for example a higher budget for the last days of every month that goes back on the 1st (see 1.14). The budget limit applies when saving and again when a plan raises a budget. Plans made by an administrator can only be viewed.

![A plan with its next change and history](../images/budget_schedule_list_en.png)

An administrator can also turn on **May change the org budget** per organization (off by default). Owners and budget managers with *Can edit* access then see **Edit organization budget** and can change its amount. As this budget can be the limit for member budgets, it lets them raise that limit too.

![Edit organization budget dialog](../images/org_budget_edit_en.png)

### 2.7 Budget Managers without a GitHub Account

An assistant or finance colleague can manage budgets without a GitHub account. The administrator opens **Dashboard > Org Owners > Budget manager accounts**, selects **Add account**, chooses **Can edit** or **View only**, and assigns organizations and cost centers. The initial password is shown only once and must be replaced at the first sign-in.

![Budget manager accounts in the Org Owners tab](../images/budget_manager_accounts_en.png)

The person signs in with username and password and sees only the assigned scopes, in the same views as owners. The rules in 2.4 and 2.6 apply unchanged, including reviewing budget requests and scheduling changes with **Can edit** access; the organization budget itself can only be changed if an administrator turns on **May change the org budget** for that organization. Changing assignments takes effect immediately; disabling, deleting or resetting the password signs the account out. The Audit Log shows the account as `local:<username>`.

![View of a budget manager without a GitHub account](../images/budget_manager_view_en.png)

<a id="user"></a>
## Chapter 3: Regular Users

### 3.1 Sign-In and Personal Portal

Choose **Sign in with GitHub** using your own account. Non-admins enter a personal portal with **My Usage** and requests. All Time / Current Month / Custom is available at the top; the user menu contains language, theme and sign-out.

**Custom** shows one of the last 24 months, or any dates: enter a start and end date and select **Apply**. It applies to My Usage, the owner views and their CSV download. Budgets and credit pools always show their current state, and a month without an imported report stays empty.

![Custom period with a month selected in the organization owner view](../images/owner_custom_period_en.png)

Personal data is matched by GitHub login against administrator-collected records. You do not need to supply a PAT. Ask the administrator to investigate account renames, missing sync or report coverage. Center membership does not grant access to colleagues' usage.

### 3.2 Reading My Usage

![English light-theme personal portal showing a personal budget, cost center membership and input/output/cache metrics](../images/user_portal_en.png)

This example shows the sections with available data. Use My Usage and Budget Requests in the top bar to switch between consumption and requests.

| Section | Contents |
|---------|----------|
| KPIs | Budget, consumed, remaining, seats and estimated monthly seat cost, credits, cost, interactions and acceptance |
| My GitHub Budget | Effective individual or universal budget with consumption source |
| My Cost Centers | Membership, direct/inherited source, Cap and related summaries |
| AI Credit Quota | Reported plan allowance and usage percentage |
| My Copilot Seats | Plan, team, assignment date and last activity |
| Activity / Feature | Daily interactions, acceptance and feature adoption |
| AI Credit Usage / Models | Your daily credits, costs and models |
| Input, Output & Cache | Four totals, trends and model detail |
| Billed Usage | Personal SKU-level billing |

Some sections only appear when data exists. An empty view does not prove you lack Copilot access; records may be unavailable for the period or not yet collected. Acceptance and code volume are usage observations, not stand-alone performance evaluations.

### 3.3 Budgets, Quotas and Membership

A budget is a spending control, not payment or prepaid credit. Select Current Month when reviewing current remaining funds, refresh where offered, and check whether consumption is from GitHub or a usage estimate. Changing the period does not fetch missing CSV data.

Do not add individual and universal amounts into a personal total. The page identifies the effective source. Included credits, CSV quota, dollar budgets and center Cap are different constraints. One progress bar below its limit does not override the others.

Direct membership can be changed by request. Organization/team-inherited membership needs administrator changes to the parent resource, not a workaround through the personal form. Viewing a center summary does not reveal other members' usage.

### 3.4 Input, Output and Cache

The four fields aggregate only your records; supported model-table headings can be sorted. Not reported means no valid value, while 0 is an actual reported zero. If old exports lack columns, an administrator can import newer complete detailed reports; no personal reconfiguration is required.

Output volume is not completed task count, and cache reads are not a direct discount. Review credits, costs and remaining budget together when estimating your needs.

### 3.5 Requesting a Personal Budget

![English light-theme budget request form with a monthly target amount and a previous request's GitHub outcome](../images/user_budget_request_en.png)

The new request in the screenshot has not been submitted. History entries are illustrative.

1. Open requests and choose **Budget**.
2. Enter the desired total monthly personal budget and an organization if needed.
3. Explain the work, why the current limit is insufficient and expected demand.
4. Review and submit, then follow **My Request History**.

The amount is the requested budget level, not an automatic increment. To move from 50 to 100, clearly request a target of 100 rather than assuming a request for 50 is added. Budgets follow a monthly cycle, not arbitrary start/end dates.

Submission creates a request only. An administrator or a budget manager of your organization can approve a different amount, reject it or encounter provisioning failure. Do not submit repeated identical requests instead of checking status.

### 3.6 Requesting a Cost Center Change

![English light-theme cost center request showing current membership, destination and the move preview](../images/user_cost_center_request_en.png)

1. Choose the **Cost Center** request type.
2. Verify your current center and membership source.
3. Choose the destination, or **Unassigned** to leave a direct assignment.
4. Review the old-to-new preview, provide a reason and submit.
5. Wait for review and inspect the GitHub result.

Direct assignment normally moves you out of the previous center rather than creating another direct membership. Inherited membership cannot be changed as a direct user assignment. A move can affect cost attribution and limits, but it neither grants ownership nor automatically increases your personal budget.

### 3.7 Tracking and Confirming Changes

| State | Meaning |
|-------|---------|
| Pending | Awaiting review; withdraw using the available control |
| Approved | Approved locally; still inspect GitHub status |
| Rejected | Read the comment and submit a revised justification if appropriate |
| Failed / Not synced | GitHub change is not confirmed; ask an administrator to investigate or retry |
| Created / Updated / Applied | GitHub returned success; refresh budget or membership to verify |

Personal history contains your own requests only. Approved is not the same as provisioned, and an approval notice is not an invoice. Use the latest record and source information after subsequent amount changes.

### 3.8 Common Problems

| Symptom | Action |
|---------|--------|
| Sign-in denied | Ask whether regular-user SSO is allowed |
| No global dashboards or AI chat | Expected role restriction |
| No role selector | No owner grant; membership alone is insufficient |
| Copilot works but personal usage is empty | Verify sync, CSV dates and login matching |
| Only part of this month is shown | Wait for an administrator to retrieve newer reports |
| Usage blocked before budget is exhausted | Check Cap, included allowance, hard limits and GitHub policies |
| Approved request has no visible effect | Inspect provisioning status and ask for refresh/retry |

When reporting a problem, provide your login, time, selected period, request reference and error. Do not send PATs, OAuth secrets, cookies or unredacted billing exports.

Further reading: [Chinese complete guide](USER_GUIDE_CN.md), [features and API](FEATURES.md), [architecture](ARCHITECTURE.md), and [security](SECURITY.md).