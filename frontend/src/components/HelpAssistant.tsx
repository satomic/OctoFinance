import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useI18n } from "../contexts/I18nContext";
import { useUIState } from "../contexts/UIStateContext";
import { navigateTo, parseNavTarget } from "../help/helpNavigation";

interface Props {
  isAdmin: boolean;
  /** Where the user is right now, in English, so answers can refer to it */
  page: string;
}

interface HelpMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  error?: boolean;
}

interface StoredConversation {
  sessionId: string;
  messages: HelpMessage[];
}

const STORAGE_KEY = "octofinance-help-assistant";
const MAX_STORED_MESSAGES = 40;

function newSessionId(): string {
  // crypto.randomUUID needs a secure context, which a plain-http LAN deployment is not
  const rand = () => Math.random().toString(36).slice(2, 10);
  return `h${Date.now().toString(36)}${rand()}${rand()}`;
}

function loadConversation(): StoredConversation {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved.sessionId === "string" && Array.isArray(saved.messages)) {
      return { sessionId: saved.sessionId, messages: saved.messages.filter((m: HelpMessage) => m.content) };
    }
  } catch {
    // ignore unreadable or blocked storage
  }
  return { sessionId: newSessionId(), messages: [] };
}

function saveConversation(conv: StoredConversation) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      sessionId: conv.sessionId,
      messages: conv.messages.slice(-MAX_STORED_MESSAGES),
    }));
  } catch {
    // storage full or blocked: the conversation just won't survive a reload
  }
}

/**
 * Floating "how do I use OctoFinance" assistant in the bottom-right corner.
 * It runs on the same Copilot engine as the AI chat but only knows the product
 * guide, and its answers link straight to the pages they describe.
 */
export function HelpAssistant({ isAdmin, page }: Props) {
  const { t, lang } = useI18n();
  const ui = useUIState();
  const [open, setOpen] = useState(false);
  const [conv, setConv] = useState<StoredConversation>(loadConversation);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!loading) saveConversation(conv);
  }, [conv, loading]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end" });
  }, [open, conv.messages]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && panelRef.current?.contains(document.activeElement)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const updateLast = useCallback((patch: Partial<HelpMessage>) => {
    setConv((prev) => {
      const messages = [...prev.messages];
      const last = messages[messages.length - 1];
      if (last?.role === "assistant") messages[messages.length - 1] = { ...last, ...patch };
      return { ...prev, messages };
    });
  }, []);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || loading) return;
    setInput("");
    setNotice("");
    const now = Date.now();
    setConv((prev) => ({
      ...prev,
      messages: [
        ...prev.messages,
        { id: `u${now}`, role: "user", content: text },
        { id: `a${now}`, role: "assistant", content: "" },
      ],
    }));
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let content = "";
    try {
      const res = await fetch("/api/help/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          session_id: conv.sessionId,
          // Same model choice as the admin's AI chat; regular users get Copilot's auto pick
          model: isAdmin ? ui.chatModel : "",
          page,
          lang,
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || body?.detail || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          let event: { type: string; content?: string };
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          if (event.type === "delta") {
            content += event.content || "";
            updateLast({ content });
          } else if (event.type === "message" && event.content) {
            content = event.content;
            updateLast({ content });
          } else if (event.type === "error") {
            throw new Error(event.content || "Unknown error");
          }
        }
      }
      if (!content) updateLast({ content: t("help.noAnswer"), error: true });
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        if (!content) updateLast({ content: t("help.stopped"), error: true });
      } else {
        const detail = (err as Error).message;
        updateLast({ content: `${content ? `${content}\n\n` : ""}${t("help.error")}: ${detail}`, error: true });
      }
    } finally {
      setLoading(false);
      abortRef.current = null;
    }
  }, [loading, conv.sessionId, isAdmin, ui.chatModel, page, lang, t, updateLast]);

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    const old = conv.sessionId;
    fetch(`/api/help/sessions/${encodeURIComponent(old)}`, { method: "DELETE" }).catch(() => {});
    setConv({ sessionId: newSessionId(), messages: [] });
    setNotice("");
    inputRef.current?.focus();
  }, [conv.sessionId]);

  const markdownComponents: Components = {
    a: ({ href, children }) => {
      if (parseNavTarget(href)) {
        return (
          <a
            href={href}
            className="help-nav-link"
            title={t("help.goTo")}
            onClick={(e) => {
              e.preventDefault();
              if (!navigateTo(href!)) setNotice(t("help.linkUnavailable"));
            }}
          >
            {children}
            <span className="help-nav-link-icon" aria-hidden="true">↗</span>
          </a>
        );
      }
      return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
  };

  const suggestions = isAdmin
    ? [t("help.qAdmin1"), t("help.qAdmin2"), t("help.qAdmin3"), t("help.qAdmin4")]
    : [t("help.qUser1"), t("help.qUser2"), t("help.qUser3"), t("help.qUser4")];

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(input);
    }
  };

  let body: ReactNode;
  if (conv.messages.length === 0) {
    body = (
      <div className="help-empty">
        <p className="help-empty-title">{t("help.welcome")}</p>
        <p className="help-empty-text">{t("help.welcomeText")}</p>
        <div className="help-suggestions">
          {suggestions.map((q) => (
            <button key={q} type="button" className="help-suggestion" onClick={() => send(q)}>
              {q}
            </button>
          ))}
        </div>
      </div>
    );
  } else {
    body = conv.messages.map((m) => (
      <div key={m.id} className={`help-msg help-msg-${m.role} ${m.error ? "help-msg-error" : ""}`}>
        {m.role === "user" ? (
          m.content
        ) : m.content ? (
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {m.content}
          </ReactMarkdown>
        ) : (
          <span className="typing-indicator"><span></span><span></span><span></span></span>
        )}
      </div>
    ));
  }

  return (
    <>
      {open && (
        <div className="help-panel" ref={panelRef} role="dialog" aria-label={t("help.title")}>
          <div className="help-panel-header">
            <div className="help-panel-title">
              <HelpIcon />
              <span>{t("help.title")}</span>
            </div>
            <div className="help-panel-actions">
              {conv.messages.length > 0 && (
                <button type="button" className="help-header-btn" onClick={newConversation} title={t("help.newConversation")}>
                  {t("help.newConversation")}
                </button>
              )}
              <button type="button" className="help-header-btn help-close-btn" onClick={() => setOpen(false)} aria-label={t("help.close")} title={t("help.close")}>
                &times;
              </button>
            </div>
          </div>
          <div className="help-messages">
            {body}
            <div ref={endRef} />
          </div>
          {notice && <div className="help-notice" role="status">{notice}</div>}
          <div className="help-input-area">
            <textarea
              ref={inputRef}
              className="help-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t("help.placeholder")}
              rows={2}
              maxLength={4000}
            />
            {loading ? (
              <button type="button" className="send-btn stop-btn help-send-btn" onClick={() => abortRef.current?.abort()}>
                {t("chat.stop")}
              </button>
            ) : (
              <button type="button" className="send-btn help-send-btn" onClick={() => send(input)} disabled={!input.trim()}>
                {t("chat.send")}
              </button>
            )}
          </div>
          <div className="help-footnote">{t("help.footnote")}</div>
        </div>
      )}
      <button
        type="button"
        className={`help-launcher ${open ? "help-launcher-open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={t("help.launcher")}
        aria-label={t("help.launcher")}
        aria-expanded={open}
      >
        {open ? <span className="help-launcher-close" aria-hidden="true">&times;</span> : <HelpIcon size={24} />}
      </button>
    </>
  );
}

function HelpIcon({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v9a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 14.5z" />
      <path d="M9.6 8.4a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.8-.9 1.4v.3" />
      <circle cx="12" cy="14.6" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}
