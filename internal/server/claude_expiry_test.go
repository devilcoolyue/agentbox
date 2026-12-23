package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentbox/internal/credentials"
	"agentbox/internal/store"
)

func TestAccountsClaudeOAuthExpiry(t *testing.T) {
	s, sess := newTestServer(t)
	parse := func(clock string) time.Time {
		t.Helper()
		value, err := time.Parse(time.RFC3339, "2026-06-01T"+clock+"Z")
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	acct := seedClaudeAccount(t, s, &sess, parse("12:42:00").UnixMilli())
	write := func(c credentials.ClaudeCred) {
		t.Helper()
		raw, err := json.Marshal(map[string]credentials.ClaudeCred{"claudeAiOauth": c})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(acct.CredentialsDir, ".credentials.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	base := credentials.ClaudeCred{AccessToken: "synthetic-access", RefreshToken: "synthetic-refresh",
		ExpiresAt: parse("12:42:00").UnixMilli(), RefreshTokenExpiresAt: parse("12:00:00").UnixMilli()}
	viewAt := func(at time.Time) acctView {
		t.Helper()
		admin := store.User{Name: "admin", Role: store.RoleAdmin}
		req := httptest.NewRequest(http.MethodGet, "/api/accounts", nil)
		req = req.WithContext(context.WithValue(req.Context(), ctxUser, admin))
		w := httptest.NewRecorder()
		s.handleAccountsAt(w, req, at)
		var views []acctView
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &views) != nil || len(views) != 1 {
			t.Fatalf("bad account response: %d %s", w.Code, w.Body.String())
		}
		return views[0]
	}
	write(base)
	for _, tc := range []struct {
		clock, status, reason string
		auto                  bool
	}{
		{"11:59:59", "ok", "", true},
		{"12:05:00", "reauth_required", "refresh_token_expired", false},
		{"12:45:00", "reauth_required", "refresh_token_expired", false},
	} {
		t.Run(tc.clock, func(t *testing.T) {
			v := viewAt(parse(tc.clock))
			if v.AuthMode != "oauth" || v.CredStatus != tc.status || v.ReauthReason != tc.reason ||
				v.AutoRefresh != tc.auto || v.ExpiresAt != base.ExpiresAt || v.RefreshTokenExpiresAt != base.RefreshTokenExpiresAt {
				t.Fatalf("unexpected API response: %+v", v)
			}
		})
	}
	t.Run("invalid grant and relogin", func(t *testing.T) {
		now := time.Now()
		cred := credentials.ClaudeCred{AccessToken: "usable", RefreshToken: "revoked", ExpiresAt: now.Add(time.Hour).UnixMilli(),
			RefreshTokenExpiresAt: now.Add(30 * time.Minute).UnixMilli()}
		write(cred)
		hits, _ := fakeOAuth(t, "", "{\"error\":\"invalid_grant\"}", http.StatusBadRequest)
		for i := 0; i < 2; i++ {
			if _, err := s.ensureClaudeCred(t.Context(), acct, true); err == nil {
				t.Fatal("invalid grant unexpectedly usable")
			}
		}
		v := viewAt(now)
		if *hits != 1 || v.CredStatus != "reauth_required" || v.AutoRefresh || v.ReauthReason != "invalid_grant" {
			t.Fatalf("invalid grant API status %+v hits=%d", v, *hits)
		}
		cred.RefreshToken = "external-login"
		write(cred)
		v = viewAt(now)
		if v.CredStatus != "ok" || !v.AutoRefresh || v.ReauthReason != "" {
			t.Fatalf("relogin API state: %+v", v)
		}
	})
}
