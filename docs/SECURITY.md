# OctoFinance — Responsible AI & Security

> Applies to **v2.5.0**.

## Responsible AI (RAI) Notes

### Human-in-the-Loop Design

OctoFinance implements a strict human-in-the-loop pattern for all destructive or financially material operations:

1. **AI recommends, human decides** — the AI agent can identify inactive users and calculate potential savings, but it cannot remove seats autonomously. All seat removals go through **recommendation → review → approval**.

2. **Explicit confirmation** — recommendations are stored in the Action Panel showing affected users, organization and estimated savings. An administrator must click "Approve & Execute" or "Reject".

3. **Budget changes require authorization**: regular users can only request budgets. Administrators approve these requests. A cost center owner may directly create or update a current member's individual Copilot AI credits budget only while that center's AI Credit Cap is verified as enabled on GitHub. An organization owner may do the same for current org members only after an administrator enables it for that org, and only while the org has an AI credits budget on GitHub. A budget manager account needs an administrator's assignment to the org or cost center with *Can edit* access, under the same conditions.

4. **Audit trail** — changes are logged in `data/audit_log.json` with time, action and the signed-in user: sign-ins (including failures), SSO/PAT/sync/AI chat settings, manual syncs and CSV imports, report sharing, cost center and organization owner changes, owner budget writes, budget requests, recommendation decisions, and every write made by an AI Chat tool (tool name, arguments and outcome). Values under secret-looking keys (token, password, secret) are masked before writing. Only administrators can read it, in **Dashboard › Audit Log** (`GET /api/data/audit-log`). Budget decisions carry their own append-only history in `data/budget_requests.json` (who, when, amount, comment, and the GitHub sync outcome), surfaced in the **Approval History** tab.

### Data Privacy

- **No PII collection** — the platform accesses GitHub profile information (username, avatar) and Copilot usage metrics available through the GitHub API. GitHub SSO requests only the `read:user user:email` scopes and stores just the login, display name, avatar URL and numeric ID in the session.
- **Local data storage** — all data is stored locally as JSON under `data/`. Nothing is sent to third parties beyond the GitHub API and the Copilot SDK.
- **Least-privilege visibility**: regular users see their own data. Administrators may additionally grant cost center ownership or enable organization owners per org. Owner endpoints check the requested enterprise and cost center against the current authorization file on every request; ownership does not grant administrator access.
- **PAT security** — PATs live in `data/pats.json` and are masked in the UI (last 4 characters only). The OAuth client secret in `data/oauth.json` is likewise never returned in full by the API. The AI chat (Copilot CLI) token saved in Settings lives in `data/copilot_chat.json`; the admin-only `/api/chat/auth` endpoint only ever returns it masked.
- **Session security** — httpOnly cookies with `SameSite=Lax`, automatically marked `Secure` when the request is served over HTTPS. Local passwords are hashed with PBKDF2-SHA256 (100,000 iterations) and verified in constant time.

### Transparency

- **Tool execution visibility** — the UI shows in real time which tools are being called and their results.
- **Data source attribution** — the personal dashboard states whether consumption came from the GitHub API (live) or from usage data, and the Budgets tab badges live data explicitly.
- **Honest write-back status** — an approved budget request always shows whether the amount actually reached GitHub (Created / Updated / Failed / Not synced). Failures surface the API error rather than silently appearing successful.
- **Reasoning display** — the agent's tool calls and progress can be observed in the console panel.

### Limitations & Responsible Use

- **Scope of authority** — the agent operates within the permissions of the configured PATs. Budget writes additionally require `manage_billing:copilot`.
- **Rate limiting** — GitHub API rate limits apply; errors are handled gracefully and reported.
- **Data freshness** — cached data may lag reality. Use manual sync, cron scheduling, or the **Current Month** switch (which reads budgets live) when accuracy matters.
- **Recommendation quality** — recommendations are based on usage patterns and configurable thresholds (e.g. 30-day inactivity). Administrators should weigh business context (parental leave, sabbaticals, contractors) before executing them.

---

## Security Considerations

| Aspect | Implementation |
|--------|---------------|
| Authentication | Local username/password (PBKDF2-SHA256, 100k iterations) and GitHub OAuth App SSO |
| OAuth CSRF | Single-use `state` parameter, persisted with a 10-minute TTL and consumed on callback |
| Authorization | Role middleware on every `/api/*` route: unauthenticated → 401; non-admin → only `/api/me/*` and `/api/budget-requests`; admin → everything |
| Admin determination | Local account, explicit GitHub allow-list, or PAT owner. Re-evaluated on every request so allow-list changes take effect without re-login |
| Session tokens | `secrets.token_hex(32)`, JSON-persisted with a 7-day TTL, re-read from disk so multi-worker deployments stay consistent |
| Cookies | httpOnly, `SameSite=Lax`, `Secure` when served over HTTPS, `Path=/` |
| Reverse proxy | `X-Forwarded-Proto` / `X-Forwarded-Host` honoured for callback URL derivation and the Secure-cookie decision |
| Secret storage | PATs and the OAuth client secret stored locally, masked in all API responses |
| Public share links | Unguessable tokens; optional PBKDF2-hashed password; revocable at any time |
| API security | CORS restricted to configured origins |
| Audit logging | Destructive operations and every budget decision logged with timestamps |
| Input validation | Pydantic models for all API request bodies |
| Data integrity | Synced files written via temp file + atomic replace, so readers never see a partial write |
| Dependency security | Minimal dependencies, all from trusted sources |

### Cost Center Owners

Administrators expand a cost center in the Cost Centers dashboard and toggle
**Cost center owner** beside a member. Multiple members can own a center, and
one member can own multiple centers. Grants are stored in `data/cc_owners.json`,
independently of GitHub sync snapshots, and assignment changes are audited.

Owners sign in normally and initially see their personal dashboard. The role
selector in the top bar offers their owned centers. Each center view contains
attributed billing consumption, model and user breakdowns, and current credit
pool amounts. AI Credit Cap is clearly displayed but is read-only for owners;
only administrators can change it. When the cap is enabled, owners can create or
update current members' individual Copilot AI credits budgets in that enterprise,
with an explicit confirmation. When the cap is off, budgets remain visible but
editing is disabled with a waste-prevention notice. Owners cannot assign other
owners, manage public shares, change shared budgets, or access administrator endpoints.

Every budget write checks the cap and membership against GitHub, rechecks local
ownership, applies the budget limit when it counts the credit pool, and resolves the matching user-scope AI credits budget on the server.
The client cannot supply an arbitrary budget ID, scope, product, or enterprise
outside its ownership. Incomplete budget reads and unverified cap or membership
states block writes. Amounts are positive USD values per monthly billing cycle;
the hard-limit option determines whether further usage is blocked on exhaustion.
Changes are audited. These are enterprise-level individual budgets, not new
cost-center-scope budgets. GitHub does not offer an atomic cap-check-and-budget-write
transaction, so an external administrator change after the final check cannot be
eliminated entirely.

Authorization is rechecked for reads and writes. Revoked grants, archived centers,
and users absent from the latest synced member roster are denied access. The
role selector refreshes on window focus and every minute. Removing membership
does not erase the stored grant; an administrator should revoke ownership when
permanently removing a person's responsibility.

Historical consumption follows the cost center attribution in billing records,
not a member's total consumption across other centers. Legacy CSVs without an
enterprise column are used only when the cost center name is unambiguous across
synced enterprises. Ambiguous rows are hidden. The current credit pool is read
from GitHub separately from historical consumption; a failed live read is labeled
as cached, and missing amounts are not displayed as zero. Refreshing the view
does not pull a new billing CSV.

### Organization Owners

Organization owners (GitHub `admin` role) and members are read from GitHub on
every Sync Data into `data/org_owners/{org}_latest.json`; a failed owner lookup
keeps the previous snapshot. They have no access by default. In the Org Owners
dashboard an administrator turns on owner budget access per organization; the
choice is stored in `data/org_owner_settings.json` and audited. Enabling is
refused unless the org belongs to an enterprise and GitHub currently reports an
organization-scope AI credits budget for it. The same file holds the global
limit for budgets set by owners: none, the organization budget (default, the
smallest one when several apply), or the organization budget plus the credit pool
of the member's cost center. Only the last one also binds cost center owners.

The org owner view shows the organization budget, billing records attributed to
that organization, and member individual budgets. Every budget write checks, on
GitHub, that the signed-in user is still an active org `admin`, that the target
user is an active org member, that the org budget still exists and that the
limit is not exceeded, reading the cost center credit pool live when it counts
(the write is refused if the pool cannot be read); it then rechecks the local enablement. The client
cannot supply a budget ID, scope, product or enterprise. Individual budgets are
enterprise-wide, so an org owner, a cost center owner and an administrator may
all change the same member's budget; the latest write applies and each write is
audited. Disabling an org removes the role on the next request.

The organization budget itself can only be changed through the owner view while an
administrator has turned on *May change the org budget* for that organization (off
by default). Because this budget can be the ceiling of member budgets, the switch
also lets its holders raise that ceiling. Only the amount is accepted; the budget
is looked up on the server, and the role, the switch and the budget are checked on
every write. Each change is audited with the previous amount.

Budget requests are visible to an enabled org owner or budget manager account only
when the requester is a synced member of one of their organizations, and only
budget requests, not cost center moves. An approval passes the same live checks
and limit as a direct budget write. A request is reserved while it is decided, so
two reviewers cannot both write a budget, and a decided request is refused.

### Scheduled Budget Changes

Plans in `data/budget_schedules.json` run on the server with the configured PATs,
without a signed-in user. Each plan stores whose rights it uses: an administrator,
or an org owner or budget manager account acting for one organization. For the
latter, the amounts are checked when the plan is saved, and before every increase
the assignment, *Can edit* access or live GitHub `admin` role, the member's live
membership and the budget limit are checked again; otherwise the step is skipped.
Lowering a budget and restoring its original amount need no check, so losing the
role never leaves a raised budget in place. Owners cannot change plans made by an
administrator or for another organization. Creating, changing, pausing and deleting
a plan and each run are audited.

### Budget Manager Accounts

Accounts for people without a GitHub account are created by administrators only
and stored in `data/budget_managers.json` (PBKDF2-SHA256 hash and salt, never the
password). Their session login is `local:<username>`; GitHub logins cannot contain
a colon, so an account never inherits the rights or data of a GitHub user of the
same name, nor the reverse.

- They reach only `/api/auth/*`, `/api/me/owned-*` and the help assistant. The
  assignment is read from disk on every request; budget writes also need the
  *Can edit* access, and check the target's membership and all limits on GitHub.
- The generated initial password is returned once and must be replaced before
  anything else is accessible. New passwords need at least 10 characters.
- Five failed attempts lock a username for five minutes, whether it exists or
  not. The administrator login is not locked, so nobody can shut the
  administrator out; choose a strong password for it.
- Disabling, deleting, or a new password ends every session of the account.
- These accounts are not covered by your GitHub SSO or offboarding process:
  disable them when someone leaves.

### Owner Report Downloads

Organization and cost center owners can download the AI credit rows behind their
view as CSV. The server applies the same ownership check and row filter as the
view on every request; the client only chooses the organizations or cost centers,
period and scope. A download that combines several of them is refused as a whole
when the user may not see one of them. In the *All usage by members* scope,
repository names are removed from rows billed to organizations outside the file.

### Deployment Notes

- **`data/` is sensitive.** It holds admin credentials, PATs, the OAuth client secret, active sessions and billing data. Mount it as a private volume, restrict filesystem permissions, and never bake it into a container image or commit it.
- **Serve over HTTPS.** Session cookies are only marked `Secure` when the effective scheme is HTTPS.
- **Behind a proxy**, run uvicorn with `--proxy-headers --forwarded-allow-ips="<trusted>"` so the scheme and host are detected correctly. Avoid a blanket `"*"` on untrusted networks.
- **Restrict who can sign in.** If OctoFinance is internet-reachable, turn **Allow any GitHub user to sign in** off so only listed admins and PAT owners can authenticate.
- **Scope PATs minimally.** Only grant `manage_billing:copilot` if budget write-back and cost center management are actually needed. The Copilot CLI token is separate and needs only the **Copilot Requests: Read** account permission on a fine-grained PAT — never reuse an org-admin PAT for it.
- **Multiple workers must share one `data/` directory**, otherwise sessions and synced data diverge.
