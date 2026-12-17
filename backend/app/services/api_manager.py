"""
API Manager - manages multiple GitHubAPI instances (one per PAT)
and provides aggregated org discovery with enterprise grouping.

Organizations a PAT discovered before but no longer sees (deleted, renamed or
membership removed) are kept as *archived* orgs: they stay listed so their
cached data remains visible as history, but syncs skip them.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from . import credential_health
from .github_api import GitHubAPI
from .github_host import DEFAULT_HOST, api_base_url, web_base_url
from .pat_manager import pat_manager


def _merge_discovery(
    all_orgs: list[dict],
    org_to_pat: dict[str, str],
    all_enterprises: list[dict],
    orgs: list[dict],
    enterprises: list[dict],
) -> None:
    """Fold one PAT's discovery into the aggregate (first PAT wins, live beats archived)."""
    for entry in orgs:
        login = entry["login"]
        index = next((i for i, o in enumerate(all_orgs) if o["login"] == login), None)
        if index is None:
            all_orgs.append(entry)
            org_to_pat[login] = entry["pat_id"]
        elif all_orgs[index].get("archived") and not entry.get("archived"):
            all_orgs[index] = entry
            org_to_pat[login] = entry["pat_id"]
    for ent in enterprises:
        if not any(e["slug"] == ent["slug"] for e in all_enterprises):
            all_enterprises.append(ent)


class APIManager:
    """Manages GitHubAPI instances for all configured PATs."""

    def __init__(self):
        self._instances: dict[str, GitHubAPI] = {}  # pat_id -> GitHubAPI
        self._org_to_pat: dict[str, str] = {}  # org_login -> pat_id
        self._all_orgs: list[dict] = []  # aggregated org list with enterprise info (live + archived)
        self._discovered_users: dict[str, dict] = {}  # pat_id -> user info
        self._all_enterprises: list[dict] = []  # aggregated enterprise list (slug, name, role, pat_id)
        self._rebuild_lock = asyncio.Lock()
        self._last_rebuild_at = 0.0

    async def rebuild(self):
        """Reload all PATs and rerun discovery for each.

        The new state is built aside and swapped in at the end, so readers never
        see an empty org list while discovery runs. A PAT whose discovery fails
        keeps what it discovered last time instead of dropping its orgs.
        """
        async with self._rebuild_lock:
            await self._rebuild()
            self._last_rebuild_at = asyncio.get_running_loop().time()

    async def refresh(self, max_age_seconds: float = 60.0) -> None:
        """Rediscover orgs unless a rebuild finished within ``max_age_seconds``."""
        if self._last_rebuild_at and asyncio.get_running_loop().time() - self._last_rebuild_at < max_age_seconds:
            return
        await self.rebuild()

    async def _rebuild(self):
        previous_instances = self._instances
        previous_orgs = list(self._all_orgs)
        previous_users = dict(self._discovered_users)
        previous_enterprises = list(self._all_enterprises)

        instances: dict[str, GitHubAPI] = {}
        org_to_pat: dict[str, str] = {}
        all_orgs: list[dict] = []
        users: dict[str, dict] = {}
        all_enterprises: list[dict] = []

        pats = pat_manager.get_all()
        if not pats:
            print("[APIManager] No PATs configured, skipping discovery.")

        for pat in pats:
            pat_id = pat["id"]
            host = pat.get("host") or DEFAULT_HOST
            base_url = api_base_url(host)
            api = previous_instances.get(pat_id)
            # Reuse the client when nothing changed so in-flight requests survive
            if api is None or api._token != pat["token"] or api._base_url != base_url:
                api = GitHubAPI(token=pat["token"], base_url=base_url)
            instances[pat_id] = api

            try:
                user, orgs, enterprises = await self._discover_pat(pat, api, previous_orgs, verbose=True)
            except Exception as e:
                print(f"[APIManager] Failed to discover for PAT '{pat['label']}': {type(e).__name__}: {e}")
                credential_health.record_failure(pat_id, e)
                if pat_id not in previous_users:
                    continue
                print(f"[APIManager] PAT '{pat['label']}' keeps its previously discovered orgs and enterprises")
                user = previous_users[pat_id]
                orgs = [o for o in previous_orgs if o.get("pat_id") == pat_id]
                enterprises = [e for e in previous_enterprises if e.get("pat_id") == pat_id]

            users[pat_id] = user
            _merge_discovery(all_orgs, org_to_pat, all_enterprises, orgs, enterprises)

        self._instances = instances
        self._org_to_pat = org_to_pat
        self._all_orgs = all_orgs
        self._discovered_users = users
        self._all_enterprises = all_enterprises

        for pat_id, api in previous_instances.items():
            if instances.get(pat_id) is not api:
                await api.close()

    async def _discover_pat(
        self,
        pat: dict,
        api: GitHubAPI,
        previous_orgs: list[dict],
        verbose: bool = False,
    ) -> tuple[dict, list[dict], list[dict]]:
        """Discover one PAT's user, orgs (live + archived) and enterprises.

        Raises when the PAT cannot authenticate.
        """
        pat_id = pat["id"]
        label = pat["label"]
        host = pat.get("host") or DEFAULT_HOST

        user = await api.discover_user()
        if verbose:
            print(f"[APIManager] PAT '{label}' authenticated as: {user.get('login', 'unknown')}")
        pat_manager.update(
            pat_id,
            user_login=user.get("login", ""),
            user_avatar=user.get("avatar_url", ""),
        )
        pat_fields = {
            "pat_id": pat_id,
            "pat_label": label,
            "pat_user": user.get("login", ""),
            "host": host,
        }

        # Discover orgs (unless this PAT opted out of organization scanning,
        # e.g. an enterprise that grants Copilot access via enterprise teams
        # rather than organizations)
        org_entries: list[dict] = []
        if pat.get("include_organizations", True):
            try:
                orgs = await api.discover_orgs()
            except Exception as e:
                orgs = None
                print(f"[APIManager] Failed to discover organizations for PAT '{label}': {e}")

            if orgs is None:
                # Not knowing the org list is no reason to drop or archive orgs
                org_entries = [o for o in previous_orgs if o.get("pat_id") == pat_id]
            else:
                org_logins = [o["login"] for o in orgs]
                if verbose:
                    print(f"[APIManager] PAT '{label}' has {len(orgs)} orgs: {org_logins}")
                roles = await self._record_org_roles(api, pat_id, org_logins)

                for org_info in orgs:
                    org_login = org_info["login"]
                    try:
                        detail = await api.get_org_detail(org_login)
                        enterprise_name = (detail.get("company") or "").strip() or "Independent"
                    except Exception as e:
                        if verbose:
                            print(f"[APIManager] Failed to get detail for {org_login}: {e}")
                        enterprise_name = "Unknown"
                    org_entries.append({
                        **org_info,
                        **pat_fields,
                        "enterprise": enterprise_name,
                        "membership_role": (roles or {}).get(org_login.lower()),
                    })

                archived = self._archive_missing_orgs(pat, org_logins, previous_orgs)
                pat_manager.update(
                    pat_id,
                    orgs=org_logins,
                    org_enterprises={o["login"]: o["enterprise"] for o in org_entries},
                    archived_orgs=archived,
                )
                org_entries += [
                    {**a, **pat_fields, "archived": True, "membership_role": None} for a in archived
                ]
        else:
            pat_manager.update(pat_id, orgs=[])
            await self._record_org_roles(api, pat_id, [])
            if verbose:
                print(f"[APIManager] PAT '{label}' has organization scanning disabled, skipping org discovery")

        # Discover enterprises: manual slugs take priority, then auto-discovery
        manual_slugs = pat.get("enterprise_slugs") or []
        discovered: list[dict] = []
        if manual_slugs:
            discovered = [{"slug": s, "name": s, "id": None, "role": "member"} for s in manual_slugs]
            if verbose:
                print(f"[APIManager] PAT '{label}' using {len(discovered)} manually specified enterprise(s): {manual_slugs}")
        else:
            try:
                discovered = await api.discover_enterprises()
                if verbose:
                    print(f"[APIManager] PAT '{label}' auto-discovered {len(discovered)} enterprise(s): {[e['slug'] for e in discovered]}")
            except Exception as e:
                print(f"[APIManager] Failed to auto-discover enterprises for PAT '{label}': {e}")
        enterprises = [{**ent, **pat_fields} for ent in discovered]

        pat_manager.update(pat_id, last_synced_at=datetime.now(timezone.utc).isoformat())
        return user, org_entries, enterprises

    @staticmethod
    def _archive_missing_orgs(pat: dict, live_logins: list[str], previous_orgs: list[dict]) -> list[dict]:
        """Archived orgs of a PAT after a successful org discovery.

        Orgs the PAT listed last time but GitHub no longer returns become
        archived; archived orgs that are visible again are restored.
        """
        live = set(live_logins)
        known = {o["login"]: o for o in previous_orgs if o.get("pat_id") == pat["id"]}
        enterprises = pat.get("org_enterprises") or {}
        archived = {
            a["login"]: a for a in (pat.get("archived_orgs") or [])
            if a.get("login") and a["login"] not in live
        }
        now = datetime.now(timezone.utc).isoformat()
        for login in pat.get("orgs") or []:
            if login in live or login in archived:
                continue
            previous = known.get(login, {})
            archived[login] = {
                "login": login,
                "avatar_url": previous.get("avatar_url"),
                "description": previous.get("description"),
                "enterprise": previous.get("enterprise") or enterprises.get(login) or "Unknown",
                "archived_at": now,
            }
            print(f"[APIManager] Organization '{login}' is no longer accessible to PAT '{pat['label']}'; keeping it as history")
        return list(archived.values())

    async def add_and_discover(self, pat_id: str) -> dict:
        """Add a single PAT's API instance and run discovery. Returns user info."""
        pat = pat_manager.find_by_id(pat_id)
        if not pat:
            raise ValueError(f"PAT {pat_id} not found")

        host = pat.get("host") or DEFAULT_HOST
        api = GitHubAPI(token=pat["token"], base_url=api_base_url(host))

        try:
            user, orgs, enterprises = await self._discover_pat(pat, api, list(self._all_orgs))
        except Exception:
            await api.close()
            raise ValueError(f"Invalid token: could not authenticate with {host}")

        self._instances[pat_id] = api
        self._discovered_users[pat_id] = user
        _merge_discovery(self._all_orgs, self._org_to_pat, self._all_enterprises, orgs, enterprises)
        return user

    @staticmethod
    async def _record_org_roles(api: GitHubAPI, pat_id: str, org_logins: list[str]) -> dict[str, str] | None:
        """Look up the PAT owner's role in each org and store it on the PAT.

        Copilot data needs an organization owner (or a role with Copilot
        access), so a 403 in an org where the owner is only a ``member`` is
        expected rather than a broken PAT. Returns None when roles are unknown.
        """
        if not org_logins:
            pat_manager.update(pat_id, org_roles={})
            return {}
        roles = await api.get_org_memberships()
        api.consume_failure()  # a failed role lookup is not a sync problem
        if roles is None:
            pat_manager.update(pat_id, org_roles={})
            return None
        pat_manager.update(pat_id, org_roles={
            login: roles[login.lower()] for login in org_logins if login.lower() in roles
        })
        return roles

    def get_org_role(self, org: str) -> str | None:
        """The PAT owner's role in an org (``admin``/``member``), or None when unknown."""
        for o in self._all_orgs:
            if o["login"] == org:
                return o.get("membership_role")
        return None

    async def remove_api(self, pat_id: str):
        """Remove a PAT's API instance and clean up org mappings."""
        api = self._instances.pop(pat_id, None)
        if api:
            await api.close()

        self._discovered_users.pop(pat_id, None)

        # Remove orgs belonging to this PAT
        self._all_orgs = [o for o in self._all_orgs if o.get("pat_id") != pat_id]

        # Rebuild org_to_pat mapping
        self._org_to_pat = {
            o["login"]: o["pat_id"] for o in self._all_orgs
        }

        # Remove enterprises belonging to this PAT
        self._all_enterprises = [e for e in self._all_enterprises if e.get("pat_id") != pat_id]

    def get_api_for_org(self, org: str) -> GitHubAPI | None:
        """Get the API client that has access to this org."""
        pat_id = self._org_to_pat.get(org)
        if pat_id:
            return self._instances.get(pat_id)
        # Fallback: return first available API
        if self._instances:
            return next(iter(self._instances.values()))
        return None

    def get_all_orgs(self) -> list[dict]:
        """Return all discovered orgs with enterprise grouping info.

        Includes archived orgs (``"archived": True``) whose data is kept as history.
        """
        return list(self._all_orgs)

    def get_live_orgs(self) -> list[dict]:
        """Orgs the PATs can still access — the ones a sync refreshes."""
        return [o for o in self._all_orgs if not o.get("archived")]

    def get_live_org_logins(self) -> list[str]:
        return [o["login"] for o in self.get_live_orgs()]

    def get_archived_org_logins(self) -> list[str]:
        return [o["login"] for o in self._all_orgs if o.get("archived")]

    def is_org_archived(self, org: str) -> bool:
        return any(o["login"] == org and o.get("archived") for o in self._all_orgs)

    def get_all_enterprises(self) -> list[dict]:
        """Return all discovered enterprises (slug, name, role, pat_id)."""
        return list(self._all_enterprises)

    def get_enterprise_pseudo_orgs(self) -> list[dict]:
        """Return enterprises eligible for enterprise-level usage aggregation.

        This covers both cases: the PAT owner unchecked "include organizations"
        when configuring the PAT, or the enterprise genuinely has no orgs and
        grants Copilot access purely through enterprise teams. Seat sync is
        independent of this selection and always includes all enterprises.
        """
        orgs_per_pat: dict[str, int] = {}
        for o in self.get_live_orgs():
            pat_id = o.get("pat_id")
            if pat_id:
                orgs_per_pat[pat_id] = orgs_per_pat.get(pat_id, 0) + 1
        return [
            ent for ent in self._all_enterprises
            if orgs_per_pat.get(ent.get("pat_id"), 0) == 0
        ]

    def get_api_for_enterprise(self, enterprise_slug: str) -> GitHubAPI | None:
        """Get the API client that has access to this enterprise."""
        for ent in self._all_enterprises:
            if ent["slug"] == enterprise_slug:
                pat_id = ent.get("pat_id")
                if pat_id and pat_id in self._instances:
                    return self._instances[pat_id]
        # Fallback: first available instance
        if self._instances:
            return next(iter(self._instances.values()))
        return None

    def host_for_org(self, org: str) -> str:
        """GitHub host (github.com or <sub>.ghe.com) the org was discovered on."""
        for o in self._all_orgs:
            if o["login"] == org:
                return o.get("host") or DEFAULT_HOST
        # Enterprise-level data is stored under a "<slug>-enterprise" pseudo org
        if org.endswith("-enterprise"):
            return self.host_for_enterprise(org[: -len("-enterprise")])
        return self._default_host()

    def host_for_enterprise(self, enterprise_slug: str) -> str:
        """GitHub host (github.com or <sub>.ghe.com) the enterprise belongs to."""
        for ent in self._all_enterprises:
            if ent["slug"] == enterprise_slug:
                return ent.get("host") or DEFAULT_HOST
        return self._default_host()

    def web_base_for_org(self, org: str) -> str:
        return web_base_url(self.host_for_org(org))

    def web_base_for_enterprise(self, enterprise_slug: str) -> str:
        return web_base_url(self.host_for_enterprise(enterprise_slug))

    def _default_host(self) -> str:
        """Host of the first PAT, mirroring the first-instance fallback of get_api_for_*."""
        pats = pat_manager.get_all()
        return (pats[0].get("host") or DEFAULT_HOST) if pats else DEFAULT_HOST

    def get_discovered_users(self) -> dict[str, dict]:
        """Return all discovered users keyed by pat_id."""
        return dict(self._discovered_users)

    def get_all_org_logins(self) -> list[str]:
        """Return flat list of all org logins, archived ones included."""
        return [o["login"] for o in self._all_orgs]

    async def close_all(self):
        """Close all API clients."""
        for api in self._instances.values():
            await api.close()
        self._instances.clear()


# Global instance
api_manager = APIManager()
