package credentials

import (
	"encoding/json"
	"strings"
	"time"

	"agentbox/internal/config"
)

// ConfigurationPresent is a local, bounded presence check, not authentication
// or model authorization. It never refreshes, syncs or contacts a provider.
func ConfigurationPresent(a config.Account) bool {
	if a.Type == config.AgentClaude {
		if strings.TrimSpace(a.Env["ANTHROPIC_AUTH_TOKEN"]) != "" || strings.TrimSpace(a.Env["ANTHROPIC_API_KEY"]) != "" {
			return true
		}
		raw, err := readPoolFile(a, ".credentials.json")
		if err != nil {
			return false
		}
		var c struct {
			OAuth struct {
				Access  string `json:"accessToken"`
				Refresh string `json:"refreshToken"`
			} `json:"claudeAiOauth"`
		}
		return json.Unmarshal(raw, &c) == nil && (strings.TrimSpace(c.OAuth.Access) != "" || strings.TrimSpace(c.OAuth.Refresh) != "")
	}
	if a.Type == config.AgentCodex {
		if strings.TrimSpace(a.Env["OPENAI_API_KEY"]) != "" {
			return true
		}
		auth, err := readCodexAuth(a)
		return err == nil && (strings.TrimSpace(auth.APIKey) != "" || strings.TrimSpace(auth.Tokens.AccessToken) != "" || strings.TrimSpace(auth.Tokens.RefreshToken) != "")
	}
	return false
}

type CredentialStatus struct {
	Status                string
	ExpiresAt             int64
	RefreshTokenExpiresAt int64
	AutoRefresh           bool
	ReauthReason          string
}

func Status(a config.Account) (status string, expiresAt int64) {
	view := (*Service)(nil).StatusAt(a, time.Now())
	return view.Status, view.ExpiresAt
}

// StatusAt uses the current pool file, including changes from an external login.
// It never syncs credentials or sends provider requests.
func (s *Service) StatusAt(a config.Account, now time.Time) CredentialStatus {
	if a.CredentialsDir == "" {
		return CredentialStatus{Status: "missing"}
	}
	switch a.Type {
	case config.AgentClaude:
		raw, err := readPoolFile(a, ".credentials.json")
		if err != nil {
			return CredentialStatus{Status: "missing"}
		}
		cred, err := decodeClaude(raw)
		if err != nil {
			return CredentialStatus{Status: "norefresh"}
		}
		var sched refreshSchedule
		if s != nil {
			sched = s.currentClaudeSchedule(a, cred)
		} else {
			sched = readSavedClaudeRefresh(a, cred.fingerprint())
		}
		view := CredentialStatus{Status: "norefresh", ExpiresAt: cred.ExpiresAt, RefreshTokenExpiresAt: cred.RefreshTokenExpiresAt}
		if reason := sched.reauthReason(cred, now.UnixMilli()); reason != "" {
			view.Status, view.ReauthReason = "reauth_required", reason
		} else if cred.AccessToken != "" && cred.RefreshToken != "" {
			view.Status, view.AutoRefresh = "ok", true
		}
		return view
	case config.AgentCodex:
		auth, err := readCodexAuth(a)
		if err != nil {
			return CredentialStatus{Status: "missing"}
		}
		if auth.APIKey != "" {
			return CredentialStatus{Status: "ok"}
		}
		if auth.Tokens.AccessToken == "" {
			return CredentialStatus{Status: "missing"}
		}
		if auth.Tokens.RefreshToken == "" {
			return CredentialStatus{Status: "norefresh"}
		}
		return CredentialStatus{Status: "ok"}
	}
	return CredentialStatus{Status: "missing"}
}
