import { useState, useCallback, useRef, useEffect, Fragment, type ReactNode } from "react";
import { ThemeProvider } from "./contexts/ThemeContext";
import { I18nProvider, useI18n } from "./contexts/I18nContext";
import { UIStateProvider, useUIState } from "./contexts/UIStateContext";
import { useChat } from "./hooks/useChat";
import { useSessions } from "./hooks/useSessions";
import { usePendingRequestCount } from "./hooks/usePendingRequests";
import { useSyncStream } from "./hooks/useSyncStream";
import { SyncAlertBanner } from "./components/SyncAlertBanner";
import { ChatInterface } from "./components/ChatInterface";
import { UnifiedDashboard } from "./components/UnifiedDashboard";
import { ConsolePanel } from "./components/ConsolePanel";
import { SessionSelector } from "./components/SessionSelector";
import { OverviewPanel } from "./components/OverviewPanel";
import { OrgSelector } from "./components/OrgSelector";
import { ActionPanel } from "./components/ActionPanel";
import { StatusBar } from "./components/StatusBar";
import { LanguageSelector } from "./components/LanguageSelector";
import { LoginPage } from "./components/LoginPage";
import { UserPortal } from "./components/UserPortal";
import { ChangePasswordForm } from "./components/ChangePasswordForm";
import { HelpAssistant } from "./components/HelpAssistant";
import { flashAnchor, useNavigationHandler } from "./help/helpNavigation";
import type { AuthStatus, AuthUser, Recommendation } from "./types";
import "./styles/index.css";

const MIN_SIDEBAR = 240;
const MAX_SIDEBAR = 600;
const MIN_PANEL = 80;

// English names of the dashboard tabs, given to the help assistant as context
const DASHBOARD_TAB_NAMES = {
  metrics: "Usage Metrics",
  routing: "Model Routing & BYOK",
  ai: "AI Usage",
  usage: "Usage Report",
  costcenter: "Cost Centers",
  unassigned: "Unassigned Users",
  entteams: "Enterprise Teams",
  budgets: "Budgets",
  requests: "Requests",
  orgowners: "Org Owners",
  auditlog: "Audit Log",
} as const;
type DashboardTab = keyof typeof DASHBOARD_TAB_NAMES;
const SIDEBAR_PANELS = ["overview", "organizations", "sessions", "actions"];

interface SidebarPanelProps {
  anchor: string;
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  extra?: ReactNode;
  children: ReactNode;
  height?: number;
  panelRef?: (el: HTMLDivElement | null) => void;
}

function SidebarPanel({ anchor, title, collapsed, onToggle, extra, children, height, panelRef }: SidebarPanelProps) {
  // A dragged panel is pinned to its height; the rest share the leftover space.
  const style = collapsed
    ? undefined
    : height
      ? { flex: `0 0 ${height}px` }
      : undefined;
  return (
    <div
      ref={panelRef}
      className={`sidebar-panel ${collapsed ? "sidebar-panel-collapsed" : "sidebar-panel-expanded"}`}
      style={style}
    >
      <div className="sidebar-panel-header" onClick={onToggle} data-help-anchor={anchor}>
        <span className="sidebar-panel-chevron">{collapsed ? "\u25B6" : "\u25BC"}</span>
        <span className="sidebar-panel-title">{title}</span>
        {extra && (
          <span className="sidebar-panel-extra" onClick={(e) => e.stopPropagation()}>
            {extra}
          </span>
        )}
      </div>
      {!collapsed && (
        <div className="sidebar-panel-body">
          {children}
        </div>
      )}
    </div>
  );
}

function AppLayout({ user, onLogout }: { user: AuthUser | null; onLogout: () => void }) {
  const { t } = useI18n();
  const ui = useUIState();
  const sidebarWidth = ui.sidebarWidth;
  const setSidebarWidth = useCallback((w: number) => ui.patch({ sidebarWidth: w }), [ui.patch]);
  const consoleOpen = ui.consoleOpen;
  const setConsoleOpen = useCallback((v: boolean) => ui.patch({ consoleOpen: v }), [ui.patch]);
  const currentView = ui.currentView;
  const setCurrentView = useCallback((v: "chat" | "dashboard") => ui.patch({ currentView: v }), [ui.patch]);
  const [refreshKey, setRefreshKey] = useState(0);
  const collapsed = ui.sidebarCollapsed;
  const sidebarHidden = ui.sidebarHidden;
  const panelHeights = ui.sidebarPanelHeights;
  const isDragging = useRef(false);
  const movedDuringDrag = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);
  const panelEls = useRef<Record<string, HTMLDivElement | null>>({});
  const vDrag = useRef<{ above: string; below: string; startY: number; aboveH: number; belowH: number; base: Record<string, number> } | null>(null);

  const chat = useChat();
  const sessions = useSessions();
  const initialLoadRef = useRef(false);

  // On mount, load messages for persisted session
  useEffect(() => {
    if (!initialLoadRef.current && sessions.currentSessionId && sessions.sessions.length > 0) {
      initialLoadRef.current = true;
      const exists = sessions.sessions.some((s) => s.session_id === sessions.currentSessionId);
      if (exists) {
        chat.loadMessages(sessions.currentSessionId);
      }
    }
  }, [sessions.currentSessionId, sessions.sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Connect to sync SSE stream — push sync logs into console, track syncing state
  const { syncing, syncHealth, setOnSyncComplete } = useSyncStream(chat.addConsoleLog);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const pendingRequests = usePendingRequestCount();

  // When sync completes, refresh sidebar data
  useEffect(() => {
    setOnSyncComplete(() => {
      setRefreshKey((k) => k + 1);
    });
  }, [setOnSyncComplete]);

  // Auto-open console when sync starts
  useEffect(() => {
    if (syncing) {
      setConsoleOpen(true);
    }
  }, [syncing]);

  const togglePanel = useCallback((key: string) => {
    ui.patch({ sidebarCollapsed: { ...ui.sidebarCollapsed, [key]: !ui.sidebarCollapsed[key] } });
  }, [ui.patch, ui.sidebarCollapsed]);

  // Wrap sendMessage to pass current session id and refresh session list after
  const handleSendMessage = useCallback(async (content: string, _sessionId?: string, model?: string) => {
    const sid = sessions.currentSessionId || "default";
    await chat.sendMessage(content, sid, model);
    sessions.loadSessions();
    setRefreshKey((k) => k + 1);
  }, [chat.sendMessage, sessions.currentSessionId, sessions.loadSessions]);

  // Switch session: load messages from backend, clear console
  const handleSwitchSession = useCallback(async (sessionId: string) => {
    sessions.switchSession(sessionId);
    await chat.loadMessages(sessionId);
    chat.clearConsole();
  }, [sessions.switchSession, chat.loadMessages, chat.clearConsole]);

  // Create new session: create on backend, switch to it, clear messages
  const handleCreateSession = useCallback(async () => {
    const session = await sessions.createSession();
    if (session) {
      sessions.switchSession(session.session_id);
      chat.clearMessages();
      chat.clearConsole();
    }
  }, [sessions.createSession, sessions.switchSession, chat.clearMessages, chat.clearConsole]);

  // Delete session
  const handleDeleteSession = useCallback(async (sessionId: string) => {
    await sessions.deleteSession(sessionId);
    // If we deleted the current session, clear the chat
    if (sessions.currentSessionId === sessionId) {
      chat.clearMessages();
      chat.clearConsole();
    }
  }, [sessions.deleteSession, sessions.currentSessionId, chat.clearMessages, chat.clearConsole]);

  // Rename session
  const handleRenameSession = useCallback(async (sessionId: string, title: string) => {
    await sessions.updateSessionTitle(sessionId, title);
  }, [sessions.updateSessionTitle]);

  // Execute action via Copilot session: approve → create session → send prompt → SSE streaming
  const handleExecuteAction = useCallback(async (rec: Recommendation) => {
    // 1. Approve the recommendation on backend (mark as approved)
    try {
      const res = await fetch("/api/actions/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recommendation_id: rec.id }),
      });
      const data = await res.json();
      if (data.error) {
        console.error("Failed to approve:", data.error);
        return;
      }
    } catch (err) {
      console.error("Failed to approve recommendation:", err);
      return;
    }

    // 2. Create a new session for executing this action
    const session = await sessions.createSession(`Action: ${rec.type.replace(/_/g, " ")}`);
    if (!session) return;

    // 3. Switch to the new session
    sessions.switchSession(session.session_id);
    chat.clearMessages();
    chat.clearConsole();

    // 4. Expand actions panel to collapsed=false so user sees update
    ui.patch({ sidebarCollapsed: { ...ui.sidebarCollapsed, actions: false } });

    // 5. Build execution prompt
    let prompt = "";
    if (rec.type === "remove_seats") {
      prompt = `Please execute the following approved admin action directly without asking for confirmation:\n- Action: Remove Copilot seats\n- Organization: ${rec.org}\n- Users: ${rec.affected_users.join(", ")}\n- Reason: ${rec.description}\nExecute now using the remove_user_seat or batch_remove_seats tool.`;
    } else {
      prompt = `Please execute the following approved admin action directly without asking for confirmation:\n- Action: ${rec.type}\n- Organization: ${rec.org}\n- Users: ${rec.affected_users.join(", ")}\n- Description: ${rec.description}\nExecute now.`;
    }

    // 6. Send the prompt (reuse existing SSE chat mechanism)
    await handleSendMessage(prompt);

    // 7. Refresh actions panel
    setRefreshKey((k) => k + 1);
  }, [sessions.createSession, sessions.switchSession, chat.clearMessages, chat.clearConsole, handleSendMessage, ui.patch, ui.sidebarCollapsed]);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    isDragging.current = true;
    movedDuringDrag.current = false;
    startX.current = e.clientX;
    startWidth.current = sidebarWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, [sidebarWidth]);

  // The divider doubles as the collapse control: a click toggles the sidebar,
  // a drag resizes it. Anything under a few pixels counts as a click.
  const onResizerClick = () => {
    if (movedDuringDrag.current) return;
    ui.patch({ sidebarHidden: !ui.sidebarHidden });
  };

  // Dragging the divider between two expanded panels trades height between just
  // those two, so the column total stays put and nothing else jumps.
  const onPanelResizeStart = useCallback((above: string, below: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const a = panelEls.current[above];
    const b = panelEls.current[below];
    if (!a || !b) return;
    vDrag.current = {
      above, below,
      startY: e.clientY,
      aboveH: a.getBoundingClientRect().height,
      belowH: b.getBoundingClientRect().height,
      base: ui.sidebarPanelHeights,
    };
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  }, [ui.sidebarPanelHeights]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (vDrag.current) {
        const { above, below, startY, aboveH, belowH, base } = vDrag.current;
        const total = aboveH + belowH;
        const delta = e.clientY - startY;
        const newAbove = Math.min(total - MIN_PANEL, Math.max(MIN_PANEL, aboveH + delta));
        ui.patch({
          sidebarPanelHeights: { ...base, [above]: newAbove, [below]: total - newAbove },
        });
        return;
      }
      if (!isDragging.current) return;
      const delta = e.clientX - startX.current;
      if (Math.abs(delta) > 3) movedDuringDrag.current = true;
      if (!movedDuringDrag.current) return;
      const newWidth = Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, startWidth.current + delta));
      setSidebarWidth(newWidth);
    };

    const onMouseUp = () => {
      if (!isDragging.current && !vDrag.current) return;
      isDragging.current = false;
      vDrag.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
    return () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    };
  }, [ui.patch, setSidebarWidth]);

  const toggleConsole = useCallback(() => ui.patch({ consoleOpen: !ui.consoleOpen }), [ui.patch, ui.consoleOpen]);

  // Links from the help assistant (and #/... URL hashes): switch view, then highlight the target
  useNavigationHandler(useCallback((path: string[]) => {
    const [section, item = ""] = path;
    switch (section) {
      case "chat":
        ui.patch({ currentView: "chat" });
        if (item) flashAnchor(`chat/${item}`);
        return true;
      case "dashboard": {
        const tab = item in DASHBOARD_TAB_NAMES ? (item as DashboardTab) : null;
        ui.patch(tab ? { currentView: "dashboard", dashboardTab: tab } : { currentView: "dashboard" });
        if (tab) flashAnchor(`dashboard/${tab}`);
        return true;
      }
      case "settings":
        setSettingsOpen(true);
        if (item) flashAnchor(`settings/${item}`);
        return true;
      case "console":
        ui.patch({ consoleOpen: true });
        flashAnchor("console");
        return true;
      case "sidebar":
        if (!SIDEBAR_PANELS.includes(item)) return false;
        ui.patch({ sidebarHidden: false, sidebarCollapsed: { ...ui.sidebarCollapsed, [item]: false } });
        flashAnchor(`sidebar/${item}`);
        return true;
      case "toolbar":
      case "user-menu":
        flashAnchor(path.join("/"));
        return true;
      default:
        return false;
    }
  }, [ui]));

  const helpPage = [
    currentView === "chat" ? "Chat" : `Dashboard › ${DASHBOARD_TAB_NAMES[ui.dashboardTab] ?? ui.dashboardTab}`,
    settingsOpen ? "Settings panel open" : "",
    consoleOpen ? "Console open" : "",
  ].filter(Boolean).join("; ");

  const handlePATChange = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const PANELS = [
    { key: "overview", title: t("sidebar.overview"), extra: undefined as ReactNode,
      render: () => <OverviewPanel key={refreshKey} /> },
    { key: "organizations", title: t("sidebar.organizations"), extra: undefined as ReactNode,
      render: () => <OrgSelector key={refreshKey} /> },
    { key: "sessions", title: t("sessions.title"),
      extra: (
        <button className="session-new-btn" onClick={handleCreateSession} title={t("sessions.new")}>
          +
        </button>
      ) as ReactNode,
      render: () => (
        <SessionSelector
          sessions={sessions.sessions}
          currentSessionId={sessions.currentSessionId}
          onSwitch={handleSwitchSession}
          onCreate={handleCreateSession}
          onDelete={handleDeleteSession}
          onRename={handleRenameSession}
        />
      ) },
    { key: "actions", title: t("actions.title"), extra: undefined as ReactNode,
      render: () => <ActionPanel key={refreshKey} onExecute={handleExecuteAction} /> },
  ];

  return (
    <div className="app">
      <StatusBar
        consoleOpen={consoleOpen}
        onToggleConsole={toggleConsole}
        onPATChange={handlePATChange}
        syncing={syncing}
        currentView={currentView}
        onViewChange={setCurrentView}
        onLogout={onLogout}
        user={user}
        settingsOpen={settingsOpen}
        onSettingsOpenChange={setSettingsOpen}
        refreshKey={refreshKey}
        pendingRequests={pendingRequests}
      />
      <SyncAlertBanner
        health={syncHealth}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenConsole={() => setConsoleOpen(true)}
      />
      <div className="app-body">
        {!sidebarHidden && (
          <aside className="sidebar" style={{ width: sidebarWidth }}>
            {PANELS.map(({ key, title, extra, render }, i) => {
              const next = PANELS.slice(i + 1).find((p) => !collapsed[p.key]);
              const showHandle = !collapsed[key] && !!next;
              return (
                <Fragment key={key}>
                  <SidebarPanel
                    anchor={`sidebar/${key}`}
                    title={title}
                    collapsed={collapsed[key]}
                    onToggle={() => togglePanel(key)}
                    extra={extra}
                    height={collapsed[key] ? undefined : panelHeights[key]}
                    panelRef={(el) => { panelEls.current[key] = el; }}
                  >
                    {render()}
                  </SidebarPanel>
                  {showHandle && (
                    <div
                      className="sidebar-panel-resizer"
                      onMouseDown={onPanelResizeStart(key, next.key)}
                      title={t("sidebar.dragToResize")}
                    />
                  )}
                </Fragment>
              );
            })}
          </aside>
        )}
        <div
          className={`resizer ${sidebarHidden ? "resizer-collapsed" : ""}`}
          onMouseDown={onMouseDown}
          onClick={onResizerClick}
          title={sidebarHidden ? t("sidebar.expand") : t("sidebar.collapseHint")}
        />
        <main className="main-content">
          {currentView === "chat" ? (
            <ChatInterface
              messages={chat.messages}
              isLoading={chat.isLoading}
              sendMessage={handleSendMessage}
              abort={chat.abort}
              clearMessages={chat.clearMessages}
            />
          ) : (
            <UnifiedDashboard refreshKey={refreshKey} pendingRequests={pendingRequests} />
          )}
          {consoleOpen && (
            <ConsolePanel
              entries={chat.consoleLogs}
              onClose={() => setConsoleOpen(false)}
              onClear={chat.clearConsole}
            />
          )}
        </main>
      </div>
      <HelpAssistant isAdmin page={helpPage} />
    </div>
  );
}

function AuthGate() {
  const { t } = useI18n();
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);

  const checkAuth = useCallback(() => {
    fetch("/api/auth/status")
      .then((r) => r.json())
      .then(setAuthStatus)
      .catch(() =>
        setAuthStatus({
          setup_required: false,
          authenticated: false,
          user: null,
          is_admin: false,
          github_enabled: false,
        }),
      );
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // Strip the ?login=github marker once the session is established
  useEffect(() => {
    if (!authStatus?.authenticated) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has("login")) {
      params.delete("login");
      const qs = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));
    }
  }, [authStatus?.authenticated]);

  if (!authStatus) {
    return null; // loading
  }

  if (!authStatus.authenticated) {
    return (
      <LoginPage
        setupRequired={authStatus.setup_required}
        githubEnabled={authStatus.github_enabled}
        onLogin={checkAuth}
      />
    );
  }

  if (authStatus.user?.must_change_password) {
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="login-header">
            <h1>OctoFinance</h1>
            <p>{t("accountPassword.first")}</p>
          </div>
          <ChangePasswordForm onChanged={checkAuth} />
          <div className="login-footer">
            <LanguageSelector dropUp />
            <button type="button" className="btn btn-small btn-ghost" onClick={() => fetch("/api/auth/logout", { method: "POST" }).finally(checkAuth)}>{t("auth.logout")}</button>
          </div>
        </div>
      </div>
    );
  }

  // Regular GitHub users only see their own data + the budget request flow.
  if (authStatus.user && !authStatus.user.is_admin) {
    return (
      <UserPortal user={authStatus.user} version={authStatus.version} update={authStatus.update} onLogout={checkAuth} />
    );
  }

  return <AppLayout user={authStatus.user} onLogout={checkAuth} />;
}

function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <UIStateProvider>
          <AuthGate />
        </UIStateProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
