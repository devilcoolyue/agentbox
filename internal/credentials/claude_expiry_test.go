package credentials

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"agentbox/internal/config"
)

func writeClaudeExpiry(t *testing.T, acct config.Account, cred ClaudeCred) {
	t.Helper()
	raw, err := json.Marshal(map[string]ClaudeCred{"claudeAiOauth": cred})
	if err != nil {
		t.Fatal(err)
	}
	put(t, filepath.Join(acct.CredentialsDir, ".credentials.json"), string(raw))
}

func expiryAccount(t *testing.T) config.Account {
	return config.Account{ID: "expiry", Type: config.AgentClaude, CredentialsDir: t.TempDir()}
}

func TestClaudeEffectiveExpiresAt(t *testing.T) {
	for _, tc := range []struct {
		name                       string
		access, refresh, effective int64
		expired                    bool
	}{
		{"legacy", 40, 0, 40, false},
		{"no access expiry", 0, 30, 30, false},
		{"invalid negative refresh expiry", 40, -10, 40, false},
		{"access first", 30, 40, 30, false},
		{"refresh first", 40, 30, 30, false},
		{"refresh at exact expiry", 40, 20, 20, true},
		{"refresh already expired", 40, 19, 19, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := ClaudeCred{ExpiresAt: tc.access, RefreshTokenExpiresAt: tc.refresh}
			if c.EffectiveExpiresAt() != tc.effective || c.RefreshExpired(20) != tc.expired {
				t.Fatalf("effective=%d expired=%t", c.EffectiveExpiresAt(), c.RefreshExpired(20))
			}
		})
	}
}

func TestClaudeRefreshLastWindow(t *testing.T) {
	const oldRefreshToken = "old-refresh"
	for _, tc := range []struct {
		name           string
		refreshToken   string
		refreshSeconds int
	}{
		{name: "rotated without refresh deadline", refreshToken: "rotated"},
		{name: "same token without refresh deadline", refreshToken: oldRefreshToken},
		{name: "omitted token and refresh deadline"},
		{name: "rotated with refresh deadline still within lead", refreshToken: "rotated", refreshSeconds: 14 * 60},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				_ = json.NewEncoder(w).Encode(OAuthTokenResponse{AccessToken: "fresh", RefreshToken: tc.refreshToken,
					ExpiresIn: 42 * 60, RefreshTokenExpiresIn: int64(tc.refreshSeconds)})
			}))
			defer upstream.Close()
			acct := expiryAccount(t)
			svc, _ := testService(t, upstream.URL, acct)
			markPool(t, acct)
			now := time.Now()
			cred := ClaudeCred{AccessToken: "old", RefreshToken: oldRefreshToken,
				ExpiresAt: now.Add(4 * time.Hour).UnixMilli(), RefreshTokenExpiresAt: now.Add(serverRefreshLead).UnixMilli()}
			writeClaudeExpiry(t, acct, cred)
			svc.refreshAheadAt(t.Context(), acct, now.Add(-time.Millisecond))
			if calls.Load() != 0 {
				t.Fatal("refreshed outside the 30-minute window")
			}
			svc.refreshes.Store(acct.ID, refreshSchedule{fingerprint: cred.fingerprint(), next: now.Add(9 * time.Minute)})
			svc.refreshAheadAt(t.Context(), acct, now)
			if calls.Load() != 1 {
				t.Fatal("minimum interval blocked the last refresh window")
			}
			fresh, err := ReadClaude(acct)
			wantToken := tc.refreshToken
			if wantToken == "" {
				wantToken = oldRefreshToken
			}
			if err != nil || fresh.AccessToken != "fresh" || fresh.RefreshToken != wantToken {
				t.Fatalf("fresh credential incomplete: %v", err)
			}
			wantDeadline := cred.RefreshTokenExpiresAt
			switch {
			case tc.refreshSeconds > 0:
				wantDeadline = fresh.RefreshTokenExpiresAt
				if wantDeadline <= now.UnixMilli() || wantDeadline >= cred.RefreshTokenExpiresAt {
					t.Fatalf("invalid replacement deadline: %d", wantDeadline)
				}
			case wantToken != oldRefreshToken:
				wantDeadline = 0
			}
			if fresh.RefreshTokenExpiresAt != wantDeadline {
				t.Fatalf("refresh deadline = %d, want %d", fresh.RefreshTokenExpiresAt, wantDeadline)
			}
			svc.refreshes.Delete(acct.ID) // Reload persisted last-window state as a restarted process would.
			if got := svc.currentClaudeSchedule(acct, fresh).lastWindowUntil; got != wantDeadline {
				t.Fatalf("persisted last-window deadline = %d, want %d", got, wantDeadline)
			}
			pastOldDeadline := time.UnixMilli(cred.RefreshTokenExpiresAt).Add(time.Millisecond)
			got := svc.StatusAt(acct, pastOldDeadline)
			if wantDeadline == 0 {
				if got.Status != "ok" || got.ReauthReason != "" || !got.AutoRefresh {
					t.Fatalf("old deadline invalidated the replacement token: %+v", got)
				}
			} else if got.Status != "reauth_required" || got.ReauthReason != refreshExpiredReason {
				t.Fatalf("expired refresh deadline did not require reauth: %+v", got)
			}
			for _, offset := range []time.Duration{45 * time.Second, 10 * time.Minute, 10*time.Minute + 50*time.Microsecond} {
				svc.refreshAheadAt(t.Context(), acct, now.Add(offset))
			}
			if calls.Load() != 1 {
				t.Fatalf("last-window refresh repeated %d times", calls.Load())
			}
			svc.refreshAheadAt(t.Context(), acct, now.Add(13*time.Minute))
			if calls.Load() != 2 {
				t.Fatal("access expiry should now allow refresh")
			}
		})
	}
}

func TestClaudeRefreshTerminalAndRelogin(t *testing.T) {
	for _, tc := range []struct {
		name, reason string
		initialCalls int32
	}{
		{"invalid grant", invalidGrantReason, 1},
		{"refresh expires now", refreshExpiredReason, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var req map[string]string
				_ = json.NewDecoder(r.Body).Decode(&req)
				if req["refresh_token"] == "old" {
					w.WriteHeader(http.StatusBadRequest)
					fmt.Fprint(w, "{\"error\":\"invalid_grant\"}")
					return
				}
				_ = json.NewEncoder(w).Encode(OAuthTokenResponse{AccessToken: "restored", RefreshToken: "rotated",
					ExpiresIn: 3600, RefreshTokenExpiresIn: 7200})
			}))
			defer upstream.Close()
			acct := expiryAccount(t)
			svc, _ := testService(t, upstream.URL, acct)
			markPool(t, acct)
			now := time.Now()
			cred := ClaudeCred{AccessToken: "usable", RefreshToken: "old", ExpiresAt: now.Add(2 * time.Hour).UnixMilli(),
				RefreshTokenExpiresAt: now.Add(20 * time.Minute).UnixMilli()}
			if tc.initialCalls == 0 {
				cred.RefreshTokenExpiresAt = now.UnixMilli()
			}
			writeClaudeExpiry(t, acct, cred)
			svc.refreshAheadAt(t.Context(), acct, now)
			svc.refreshes.Delete(acct.ID)
			svc.refreshAheadAt(t.Context(), acct, now.Add(time.Minute))
			if _, err := svc.EnsureClaude(t.Context(), acct, true); err == nil {
				t.Fatal("forced refresh bypassed terminal failure")
			}
			got := svc.StatusAt(acct, now)
			if got.Status != "reauth_required" || got.AutoRefresh || got.ReauthReason != tc.reason || calls.Load() != tc.initialCalls {
				t.Fatalf("terminal state %+v calls=%d", got, calls.Load())
			}
			cred.RefreshToken = "signed-in"
			cred.RefreshTokenExpiresAt = now.Add(20 * time.Minute).UnixMilli()
			writeClaudeExpiry(t, acct, cred)
			got = svc.StatusAt(acct, now)
			if got.Status != "ok" || !got.AutoRefresh || got.ReauthReason != "" {
				t.Fatalf("updated file did not clear failure: %+v", got)
			}
			svc.refreshAheadAt(t.Context(), acct, now)
			if calls.Load() != tc.initialCalls+1 {
				t.Fatalf("refresh not resumed, calls=%d", calls.Load())
			}
		})
	}
}

type expiryTransport func(*http.Request) (*http.Response, error)

func (fn expiryTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestClaudeLastWindowPreservesTransientBackoff(t *testing.T) {
	for _, tc := range []struct {
		name string
		code int
	}{
		{"network failure", 0}, {"rate limited", 429}, {"unavailable", 503},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.WriteHeader(tc.code)
			}))
			defer upstream.Close()
			acct := expiryAccount(t)
			svc, _ := testService(t, upstream.URL, acct)
			markPool(t, acct)
			if tc.code == 0 {
				svc.client = func(config.Account, time.Duration) (*http.Client, error) {
					return &http.Client{Transport: expiryTransport(func(*http.Request) (*http.Response, error) {
						calls.Add(1)
						return nil, errors.New("synthetic network failure")
					})}, nil
				}
			}
			now := time.Now()
			writeClaudeExpiry(t, acct, ClaudeCred{AccessToken: "a", RefreshToken: "r", ExpiresAt: now.Add(3 * time.Hour).UnixMilli(),
				RefreshTokenExpiresAt: now.Add(30 * time.Minute).UnixMilli()})
			svc.refreshAheadAt(t.Context(), acct, now)
			svc.refreshAheadAt(t.Context(), acct, now.Add(45*time.Second))
			if calls.Load() != 1 {
				t.Fatalf("temporarily unavailable endpoint retried early: %d", calls.Load())
			}
			svc.refreshAheadAt(t.Context(), acct, now.Add(2*time.Minute))
			v, _ := svc.refreshes.Load(acct.ID)
			sched := v.(refreshSchedule)
			if calls.Load() != 2 || sched.backoff != 4*time.Minute || !sched.next.Equal(now.Add(6*time.Minute)) || sched.invalidGrant {
				t.Fatalf("retry state %+v calls=%d", sched, calls.Load())
			}
			if got := svc.StatusAt(acct, now); got.Status != "ok" || !got.AutoRefresh {
				t.Fatalf("transient failure became terminal: %+v", got)
			}
		})
	}
}

func TestClaudeRefreshExpirySample(t *testing.T) {
	parse := func(clock string) time.Time {
		value, err := time.Parse(time.RFC3339, "2026-06-01T"+clock+"Z")
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	acct := expiryAccount(t)
	cred := ClaudeCred{AccessToken: "a", RefreshToken: "r", ExpiresAt: parse("12:42:00").UnixMilli(),
		RefreshTokenExpiresAt: parse("12:00:00").UnixMilli()}
	writeClaudeExpiry(t, acct, cred)
	for _, tc := range []struct {
		clock, status, reason string
		auto                  bool
	}{
		{"11:59:59", "ok", "", true},
		{"12:00:00", "reauth_required", refreshExpiredReason, false},
		{"12:05:00", "reauth_required", refreshExpiredReason, false},
		{"12:45:00", "reauth_required", refreshExpiredReason, false},
	} {
		t.Run(tc.clock, func(t *testing.T) {
			got := (*Service)(nil).StatusAt(acct, parse(tc.clock))
			want := CredentialStatus{Status: tc.status, ExpiresAt: cred.ExpiresAt, RefreshTokenExpiresAt: cred.RefreshTokenExpiresAt,
				AutoRefresh: tc.auto, ReauthReason: tc.reason}
			if got != want {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		})
	}
}

func TestEnsureClaudeTransientBackoff(t *testing.T) {
	for _, tc := range []struct {
		name string
		code int
		body string
	}{
		{"network failure", 0, ""},
		{"rate limited", http.StatusTooManyRequests, ""},
		{"unavailable", http.StatusServiceUnavailable, ""},
		{"misleading error description", http.StatusBadRequest, `{"error":"temporarily_unavailable","error_description":"transient upstream check (not invalid_grant)"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.WriteHeader(tc.code)
				fmt.Fprint(w, tc.body)
			}))
			defer upstream.Close()
			acct := expiryAccount(t)
			svc, _ := testService(t, upstream.URL, acct)
			if tc.code == 0 {
				svc.client = func(config.Account, time.Duration) (*http.Client, error) {
					return &http.Client{Transport: expiryTransport(func(*http.Request) (*http.Response, error) {
						calls.Add(1)
						return nil, errors.New("synthetic network failure")
					})}, nil
				}
			}
			now := time.Now()
			cred := ClaudeCred{AccessToken: "a", RefreshToken: "r", ExpiresAt: now.Add(time.Hour).UnixMilli()}
			writeClaudeExpiry(t, acct, cred)
			for i, want := range []time.Duration{2, 4, 8, 16, 30, 30} {
				if _, err := svc.EnsureClaude(t.Context(), acct, true); err == nil || errors.Is(err, errClaudeInvalidGrant) || errors.Is(err, errClaudeRefreshRetryLater) {
					t.Fatalf("expected upstream transient failure, got %v", err)
				}
				if _, err := svc.EnsureClaude(t.Context(), acct, true); !errors.Is(err, errClaudeRefreshRetryLater) {
					t.Fatalf("expected retry-later error, got %v", err)
				}
				sched := svc.currentClaudeSchedule(acct, cred)
				if calls.Load() != int32(i+1) || sched.backoff != want*time.Minute || !time.Now().Before(sched.next) {
					t.Fatalf("unexpected schedule: %+v, calls=%d", sched, calls.Load())
				}
				if got := svc.StatusAt(acct, now); got.Status != "ok" || got.ReauthReason != "" {
					t.Fatalf("transient failure became terminal: %+v", got)
				}
				sched.next = time.Now().Add(-time.Second)
				svc.refreshes.Store(acct.ID, sched)
			}
		})
	}
}

func TestClaudeLastWindowShortAccessTokenRespectsMinimumInterval(t *testing.T) {
	for _, refreshToken := range []string{"r", "rotated"} {
		t.Run(refreshToken, func(t *testing.T) {
			testClaudeLastWindowShortAccessToken(t, refreshToken)
		})
	}
}

func testClaudeLastWindowShortAccessToken(t *testing.T, refreshToken string) {
	t.Helper()
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = json.NewEncoder(w).Encode(OAuthTokenResponse{
			AccessToken: "fresh", RefreshToken: refreshToken, ExpiresIn: 30,
		})
	}))
	defer upstream.Close()
	acct := expiryAccount(t)
	svc, _ := testService(t, upstream.URL, acct)
	now := time.Now()
	expiry := now.Add(20 * time.Minute).UnixMilli()
	writeClaudeExpiry(t, acct, ClaudeCred{AccessToken: "old", RefreshToken: "r",
		ExpiresAt: now.Add(5 * time.Minute).UnixMilli(), RefreshTokenExpiresAt: expiry})
	svc.refreshAheadAt(t.Context(), acct, now)
	fresh, err := ReadClaude(acct)
	if err != nil || fresh.AccessToken != "fresh" || !fresh.accessExpiringAt(now.Add(credRefreshSkew).UnixMilli()) {
		t.Fatalf("expected short-lived credential, got %+v and %v", fresh, err)
	}
	sched := svc.currentClaudeSchedule(acct, fresh)
	wantDeadline := expiry
	if refreshToken != "r" {
		wantDeadline = 0
	}
	if sched.lastWindowUntil != wantDeadline || !now.Before(sched.next) {
		t.Fatalf("missing last-window schedule: %+v", sched)
	}
	svc.refreshAheadAt(t.Context(), acct, sched.next.Add(-time.Second))
	for _, force := range []bool{false, true} {
		if _, err := svc.EnsureClaude(t.Context(), acct, force); !errors.Is(err, errClaudeRefreshRetryLater) {
			t.Fatalf("force=%t: expected retry-later error, got %v", force, err)
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("expected one upstream refresh, got %d", calls.Load())
	}
}
