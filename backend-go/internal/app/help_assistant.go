package app

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	copilot "github.com/github/copilot-sdk/go"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

// In-app help assistant: answers "where is / how do I" questions about OctoFinance.
// It runs on the same Copilot engine as the FinOps chat, in sessions whose id starts
// with helpSessionPrefix. Those sessions get the product guide as their system prompt
// and no tools at all, so the assistant cannot read Copilot data, call GitHub or run
// commands. The guide (docs/assistant/octofinance-help-guide.md) is shared with the
// Python backend.

const helpSessionPrefix = "help:"

const helpMaxMessageChars = 4000

const helpFallbackPrompt = `You are the OctoFinance in-app help assistant. Answer questions about how to use
OctoFinance (where features are, how to configure them). The detailed product guide could not be loaded,
so answer only what you are sure about and suggest the docs at https://github.com/satomic/OctoFinance.
Respond in the same language as the user's message.`

// Client-generated conversation id: kept short and path-safe.
var helpIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

var helpContextStrip = regexp.MustCompile(`[\r\n\[\]]+`)

func isHelpSession(id string) bool { return strings.HasPrefix(id, helpSessionPrefix) }

func helpSessionsDir() string { return dataPath("help_sessions") }

func helpGuidePath() string {
	return filepath.Join(ProjectRoot, "docs", "assistant", "octofinance-help-guide.md")
}

// helpSystemPrompt reads the guide on every session start so edits apply without a restart.
func helpSystemPrompt() string {
	b, err := os.ReadFile(helpGuidePath())
	if err != nil {
		Logger.Warn("Help assistant guide not found at " + helpGuidePath() + "; using the fallback prompt")
		return helpFallbackPrompt
	}
	return string(b)
}

func helpClip(v string, limit int) string {
	v = strings.TrimSpace(helpContextStrip.ReplaceAllString(v, " "))
	if r := []rune(v); len(r) > limit {
		v = string(r[:limit])
	}
	return v
}

// buildHelpPrompt prefixes the question with where the user is. The role comes from
// the server session, never the client.
func buildHelpPrompt(message string, user jx.M, page, lang string) string {
	role := "regular user (personal portal; may also own cost centers)"
	switch {
	case jx.GetBool(user, "is_admin"):
		role = "administrator"
	case isAccount(user):
		role = "budget manager account (no GitHub account; only assigned organizations and cost centers)"
	}
	lines := []string{
		"[Context from the OctoFinance UI, not written by the user]",
		"Signed-in role: " + role,
	}
	if page != "" {
		lines = append(lines, "Current screen: "+helpClip(page, 120))
	}
	if lang != "" {
		lines = append(lines, "UI language: "+helpClip(lang, 16))
	}
	lines = append(lines, "[End of context]")
	return strings.Join(lines, "\n") + "\n\n" + message
}

// sessionConfig returns the create options: FinOps tools and prompt, or the tool-less help assistant.
func sessionConfig(id, wd string) *copilot.SessionConfig {
	cfg := &copilot.SessionConfig{
		OnPermissionRequest: copilot.PermissionHandler.ApproveAll,
		WorkingDirectory:    wd,
		Streaming:           copilot.Bool(true),
	}
	if isHelpSession(id) {
		// Product Q&A only: the guide replaces the CLI prompt and every tool
		// (built-in ones included) is switched off, so regular users can use it too.
		cfg.SystemMessage = &copilot.SystemMessageConfig{Mode: "replace", Content: helpSystemPrompt()}
		cfg.AvailableTools = []string{}
		cfg.SkipCustomInstructions = copilot.Bool(true)
		cfg.EnableSkills = copilot.Bool(false)
		cfg.EnableConfigDiscovery = copilot.Bool(false)
	} else {
		cfg.Tools = BuildTools(wd)
		cfg.SystemMessage = systemMessage()
	}
	return cfg
}

// resumeConfig mirrors sessionConfig for resuming a persisted session.
func resumeConfig(id, wd string) *copilot.ResumeSessionConfig {
	c := sessionConfig(id, wd)
	return &copilot.ResumeSessionConfig{
		Tools:                  c.Tools,
		SystemMessage:          c.SystemMessage,
		OnPermissionRequest:    c.OnPermissionRequest,
		WorkingDirectory:       c.WorkingDirectory,
		Streaming:              c.Streaming,
		AvailableTools:         c.AvailableTools,
		SkipCustomInstructions: c.SkipCustomInstructions,
		EnableSkills:           c.EnableSkills,
		EnableConfigDiscovery:  c.EnableConfigDiscovery,
	}
}

// ---------------------------------------------------------------------------
// Routes: reachable by every signed-in user (see nonAdminPathPrefixes)
// ---------------------------------------------------------------------------

func init() { registerRoutes(registerHelpRoutes) }

func registerHelpRoutes(r *Router) {
	r.Handle("POST /api/help/chat", helpChat)
	r.Handle("DELETE /api/help/sessions/{session_id}", func(c *Ctx) any {
		id := c.Path("session_id")
		if !helpIDRe.MatchString(id) {
			return JSONStatus(400, jx.M{"error": "Invalid session id"})
		}
		Engine.DestroySession(helpSessionPrefix + id)
		_ = os.RemoveAll(filepath.Join(helpSessionsDir(), id))
		return jx.M{"status": "deleted"}
	})
}

// The help chat only needs the reply text; tool/usage events never occur here.
var helpForwardedEvents = map[string]bool{"delta": true, "message": true, "error": true}

func helpChat(c *Ctx) any {
	var body struct {
		Message   string `json:"message"`
		SessionID string `json:"session_id"`
		Model     string `json:"model"`
		Page      string `json:"page"`
		Lang      string `json:"lang"`
	}
	if r := c.Bind(&body); r != nil {
		return r
	}
	if !helpIDRe.MatchString(body.SessionID) {
		return JSONStatus(400, jx.M{"error": "Invalid session id"})
	}
	message := strings.TrimSpace(body.Message)
	if message == "" {
		return JSONStatus(400, jx.M{"error": "Message is required"})
	}
	if len([]rune(message)) > helpMaxMessageChars {
		return JSONStatus(400, jx.M{"error": "Message is too long"})
	}

	prompt := buildHelpPrompt(message, requestUser(c.R), body.Page, body.Lang)
	wd := filepath.Join(helpSessionsDir(), body.SessionID)
	_ = os.MkdirAll(wd, 0o755)

	send, comment := c.SSE()
	events := make(chan ChatEvent, 256)
	errCh := make(chan error, 1)
	go func() {
		defer close(events)
		errCh <- Engine.Chat(c.R.Context(), prompt, helpSessionPrefix+body.SessionID, wd, body.Model, func(ce ChatEvent) {
			events <- ce
		})
	}()

	// Keep proxies from closing the stream while the model is still thinking.
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-ping.C:
			_ = comment("ping - " + time.Now().UTC().Format("2006-01-02 15:04:05.000000+00:00"))
		case ce, ok := <-events:
			if !ok {
				if err := <-errCh; err != nil && c.R.Context().Err() == nil {
					_ = send("error", jx.Dumps(jx.M{"type": "error", "content": cleanError(err)}))
				}
				return nil
			}
			if typ := jx.Str(ce["type"]); helpForwardedEvents[typ] {
				_ = send(typ, jx.Dumps(ce))
			}
		}
	}
}
