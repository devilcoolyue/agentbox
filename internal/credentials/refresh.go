package credentials

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"agentbox/internal/agent"
	"agentbox/internal/config"
	"agentbox/internal/safefs"
)

// Claude OAuth 访问令牌的服务端自动续期。
//
// 令牌寿命只有几小时，而账号池里的这份是不是新鲜的，取决于容器里的 CLI 最近
// 有没有跑过——挂了一夜的账号，第二天点「查额度」必然是过期的。以前这里如实
// 报错让用户「先发一轮对话让 CLI 续一下」，现在服务端自己拿刷新令牌续。
//
// 之所以以前不敢续：刷新令牌是轮换制，一份用掉另一份就作废，服务端擅自刷新会
// 把容器里 CLI 手上那份变成废纸（下一轮对话直接掉登录）。解法不是不刷，而是
// 把刷新也纳入 credSync 那套「谁新用谁」的收敛里——刷之前先把各会话 home 里
// 可能更新的凭证收回池子，刷完立刻反向播发，全程对同一个账号串行。

// 令牌剩余寿命低于这个值就先续再用。取值刻意小：提前量越大，越容易和正在跑
// 的 CLI 抢同一个刷新令牌。一分钟只用来盖住「查到一半正好过期」。
const credRefreshSkew = time.Minute

// OAuthTokenResponse 是 /v1/oauth/token 的响应，授权码换令牌与刷新续期共用。
// 订阅档位有时在顶层、有时在 account 里，两处都收。
type OAuthTokenResponse struct {
	AccessToken           string `json:"access_token"`
	RefreshToken          string `json:"refresh_token"`
	ExpiresIn             int64  `json:"expires_in"`
	RefreshTokenExpiresIn int64  `json:"refresh_token_expires_in"`
	Scope                 string `json:"scope"`
	SubscriptionType      string `json:"subscription_type"`
	RateLimitTier         string `json:"rate_limit_tier"`
	Account               struct {
		SubscriptionType string `json:"subscription_type"`
		RateLimitTier    string `json:"rate_limit_tier"`
	} `json:"account"`
}

// EnsureClaude 返回一份当下可用的访问令牌：池子里的还没到期就直接用，
// 过期（或 force）就用刷新令牌续一份，写回账号池并立刻播发到各会话容器。
//
// 顺序是有讲究的，三步都不能省：
//  1. 先跑一遍 credSync 把各会话 home 里可能更新的凭证收回池子——容器里的 CLI
//     刚续过的话，池子里这份已经是废的，拿它去刷只会白挨一个 invalid_grant，
//     而正确答案就躺在会话 home 里；
//  2. 收敛完再判断是否真的需要续；
//  3. 续完立刻反向播发，不等 credSyncLoop 那趟 45 秒的兜底——这段空窗里 CLI
//     手上还是老链条，一发对话就会拿作废的刷新令牌去换，换回一次要重新登录。
func (s *Service) EnsureClaude(ctx context.Context, acct config.Account, force bool) (ClaudeCred, error) {
	release, err := s.Lock(ctx, acct.ID)
	if err != nil {
		return ClaudeCred{}, err
	}
	defer release()
	current, ok := s.cfg.Account(acct.ID)
	if !ok {
		return ClaudeCred{}, fmt.Errorf("account no longer exists")
	}
	acct = current

	s.syncAcctCreds(acct)

	cred, err := ReadClaude(acct)
	if err != nil {
		return cred, err
	}
	now := time.Now()
	sched := s.currentClaudeSchedule(acct, cred)
	if !force && !cred.accessExpiringAt(now.Add(credRefreshSkew).UnixMilli()) {
		return cred, nil
	}
	if cred.RefreshToken == "" {
		return cred, fmt.Errorf("凭证里没有刷新令牌，请到「系统设置 → 账号」重新登录该账号")
	}

	if reason := sched.reauthReason(cred, now.UnixMilli()); reason != "" {
		return cred, claudeReauthError(reason)
	}
	alreadyTried := sched.lastWindowUntil > 0 && cred.RefreshTokenExpiresAt == sched.lastWindowUntil
	shortAccessWithoutRefreshDeadline := cred.RefreshTokenExpiresAt <= 0 &&
		cred.accessExpiringAt(now.Add(credRefreshSkew).UnixMilli())
	if now.Before(sched.next) && (sched.backoff > 0 || alreadyTried || shortAccessWithoutRefreshDeadline) {
		return cred, fmt.Errorf("%w (%s)", errClaudeRefreshRetryLater, sched.next.Sub(now).Round(time.Second))
	}
	if alreadyTried && !cred.accessExpiringAt(now.Add(serverRefreshLead).UnixMilli()) {
		return cred, fmt.Errorf("已在刷新授权到期前尝试续期，请到「系统设置 → 账号」重新登录该账号")
	}
	fresh, err := s.refreshClaudeCred(ctx, acct, cred)
	if err != nil {
		if errors.Is(err, errClaudeInvalidGrant) {
			s.markInvalidGrant(acct, cred)
		} else if ctx.Err() == nil {
			s.recordClaudeRefreshFailure(acct, sched, now)
		}
		return cred, err
	}
	s.recordClaudeRefresh(acct, cred, fresh, now)
	s.broadcast(acct)
	return fresh, nil
}

// refreshClaudeCred 用刷新令牌换一份新令牌并落回账号池。
func (s *Service) refreshClaudeCred(ctx context.Context, acct config.Account, previous ClaudeCred) (ClaudeCred, error) {
	var out ClaudeCred
	// 必须走账号自己的出口 IP：续期来源与后续推理请求的 IP 对不上，正是订阅
	// 账号被判风控的典型形状（与登录换令牌同理，见 handleOAuthFinish）。
	client, err := s.client(acct, 30*time.Second)
	if err != nil {
		return out, err
	}
	payload, _ := json.Marshal(map[string]string{
		"grant_type":    "refresh_token",
		"refresh_token": previous.RefreshToken,
		"client_id":     s.clientID,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.tokenURL(), bytes.NewReader(payload))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return out, fmt.Errorf("令牌自动续期失败: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnauthorized {
			var oauthErr struct {
				Error string `json:"error"`
			}
			if json.Unmarshal(raw, &oauthErr) == nil &&
				strings.EqualFold(strings.TrimSpace(oauthErr.Error), "invalid_grant") {
				return out, errClaudeInvalidGrant
			}
		}
		return out, fmt.Errorf("令牌自动续期失败 (HTTP %d)", resp.StatusCode)
	}
	var tok OAuthTokenResponse
	if err := json.Unmarshal(raw, &tok); err != nil || tok.AccessToken == "" {
		return out, fmt.Errorf("令牌自动续期响应解析失败")
	}
	out, err = mergeClaude(filepath.Join(acct.CredentialsDir, ".credentials.json"), tok, &previous)
	if err != nil {
		return out, err
	}
	// 服务端亲手续成一次，池子里这条链就是它的了：此后会话 home 只拿访问令牌。
	// 标记写失败只是推迟切换，下一趟续期再写。
	if err := markServerRefresh(acct); err != nil {
		log.Printf("credsync %s: 标记服务端续期失败: %v", acct.ID, err)
	}
	return out, nil
}

func markServerRefresh(acct config.Account) error {
	return writePoolFile(acct, agent.ServerRefreshMarker, []byte(time.Now().UTC().Format(time.RFC3339)+"\n"))
}

// 服务端是刷新令牌唯一的持有者之后，续期必须赶在 CLI 自己判定过期之前完成：
// CLI 在剩余不足 5 分钟时就想续，而 home 里没有刷新令牌，续不了。提前量取
// 30 分钟，配合 45 秒一趟的 credSync，失败了也还有多次重试机会。
var (
	serverRefreshLead     = 30 * time.Minute
	serverRefreshInterval = 10 * time.Minute // 同一账号两次主动续期的最小间隔，防有效期异常短时空转
	serverRetryMin        = 2 * time.Minute
	serverRetryMax        = 30 * time.Minute
)

const (
	claudeRefreshStateFile = ".agentbox/claude-refresh.json"
	refreshExpiredReason   = "refresh_token_expired"
	invalidGrantReason     = "invalid_grant"
)

var (
	errClaudeInvalidGrant      = claudeReauthError(invalidGrantReason)
	errClaudeRefreshRetryLater = errors.New("令牌暂时无法自动续期，请稍后重试")
)

func claudeReauthError(reason string) error {
	if reason == invalidGrantReason {
		return fmt.Errorf("刷新授权已失效，请重新登录 (%s)", reason)
	}
	return fmt.Errorf("刷新令牌已过期，请重新登录 (%s)", reason)
}

type savedClaudeRefresh struct {
	Fingerprint     string `json:"fingerprint"`
	InvalidGrant    bool   `json:"invalid_grant,omitempty"`
	LastWindowUntil int64  `json:"last_window_until,omitempty"`
}

type refreshSchedule struct {
	next            time.Time
	backoff         time.Duration
	fingerprint     string
	invalidGrant    bool
	lastWindowUntil int64
}

func (s refreshSchedule) reauthReason(cred ClaudeCred, nowMs int64) string {
	if cred.RefreshExpired(nowMs) {
		return refreshExpiredReason
	}
	if s.invalidGrant {
		return invalidGrantReason
	}
	return ""
}

func readSavedClaudeRefresh(acct config.Account, fingerprint string) refreshSchedule {
	raw, err := readPoolFile(acct, claudeRefreshStateFile)
	var saved savedClaudeRefresh
	if err != nil || json.Unmarshal(raw, &saved) != nil || saved.Fingerprint != fingerprint {
		return refreshSchedule{fingerprint: fingerprint}
	}
	return refreshSchedule{fingerprint: fingerprint, invalidGrant: saved.InvalidGrant, lastWindowUntil: saved.LastWindowUntil}
}

func (s *Service) currentClaudeSchedule(acct config.Account, cred ClaudeCred) refreshSchedule {
	fingerprint := cred.fingerprint()
	if v, ok := s.refreshes.Load(acct.ID); ok {
		sched := v.(refreshSchedule)
		if sched.fingerprint == fingerprint {
			return sched
		}
		replacement := readSavedClaudeRefresh(acct, fingerprint)
		if !sched.invalidGrant && sched.backoff == 0 {
			replacement.next = sched.next
		}
		return replacement
	}
	return readSavedClaudeRefresh(acct, fingerprint)
}

func (s *Service) saveClaudeSchedule(acct config.Account, sched refreshSchedule) {
	s.refreshes.Store(acct.ID, sched)
	if !sched.invalidGrant && sched.lastWindowUntil == 0 {
		return
	}
	raw, _ := json.Marshal(savedClaudeRefresh{
		Fingerprint: sched.fingerprint, InvalidGrant: sched.invalidGrant, LastWindowUntil: sched.lastWindowUntil,
	})
	if err := writeClaudeRefreshState(acct, raw); err != nil {
		log.Printf("credsync %s: 无法保存续期状态: %v", acct.ID, err)
	}
}

// Keeping this under a subdirectory prevents it from being seeded to sessions.
func writeClaudeRefreshState(acct config.Account, raw []byte) error {
	pool, err := safefs.Open(acct.CredentialsDir)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := pool.MkdirAll(filepath.Dir(claudeRefreshStateFile), 0700); err != nil {
		return err
	}
	_, err = pool.WriteFile(claudeRefreshStateFile, raw, safefs.WriteOptions{Mode: 0600})
	return err
}

func (s *Service) markInvalidGrant(acct config.Account, cred ClaudeCred) {
	s.saveClaudeSchedule(acct, refreshSchedule{fingerprint: cred.fingerprint(), invalidGrant: true})
}

func (s *Service) recordClaudeRefresh(acct config.Account, old, fresh ClaudeCred, now time.Time) {
	sched := refreshSchedule{fingerprint: fresh.fingerprint(), next: now.Add(serverRefreshInterval)}
	lead := now.Add(serverRefreshLead).UnixMilli()
	if old.RefreshTokenExpiresAt > now.UnixMilli() && old.RefreshTokenExpiresAt <= lead &&
		(fresh.RefreshTokenExpiresAt == old.RefreshTokenExpiresAt ||
			(fresh.RefreshTokenExpiresAt > 0 && fresh.RefreshTokenExpiresAt <= lead)) {
		sched.lastWindowUntil = fresh.RefreshTokenExpiresAt
	}
	s.saveClaudeSchedule(acct, sched)
}

func (s *Service) recordClaudeRefreshFailure(acct config.Account, sched refreshSchedule, now time.Time) time.Duration {
	sched.backoff = min(max(sched.backoff*2, serverRetryMin), serverRetryMax)
	sched.next = now.Add(sched.backoff)
	s.refreshes.Store(acct.ID, sched)
	return sched.backoff
}

// refreshAhead is run under the account lock, after credential convergence.
// An unmarked legacy account still migrates on its first successful refresh.
func (s *Service) refreshAhead(ctx context.Context, acct config.Account) {
	s.refreshAheadAt(ctx, acct, time.Now())
}

func (s *Service) refreshAheadAt(ctx context.Context, acct config.Account, now time.Time) {
	if acct.Type != config.AgentClaude || acct.CredentialsDir == "" {
		return
	}
	cred, err := ReadClaude(acct)
	if err != nil || cred.RefreshToken == "" {
		return
	}
	sched := s.currentClaudeSchedule(acct, cred)
	if reason := sched.reauthReason(cred, now.UnixMilli()); reason != "" {
		return
	}
	lead := now.Add(serverRefreshLead).UnixMilli()
	inLastWindow := cred.RefreshTokenExpiresAt > now.UnixMilli() && cred.RefreshTokenExpiresAt <= lead
	alreadyTried := inLastWindow && sched.lastWindowUntil == cred.RefreshTokenExpiresAt
	if alreadyTried && !cred.accessExpiringAt(lead) {
		return
	}
	if now.Before(sched.next) && (!inLastWindow || alreadyTried || sched.backoff > 0) {
		return
	}
	pool, err := safefs.Open(acct.CredentialsDir)
	if err != nil {
		return
	}
	marked := agent.ServerRefreshes(pool)
	pool.Close()
	if expires := cred.EffectiveExpiresAt(); marked && (expires <= 0 || expires > lead) {
		return
	}
	fresh, err := s.refreshClaudeCred(ctx, acct, cred)
	if errors.Is(err, errClaudeInvalidGrant) {
		s.markInvalidGrant(acct, cred)
		return
	}
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		backoff := s.recordClaudeRefreshFailure(acct, sched, now)
		log.Printf("credsync %s: 服务端主动续期失败，%s 后重试: %v", acct.ID, backoff, err)
		return
	}
	s.recordClaudeRefresh(acct, cred, fresh, now)
	s.broadcast(acct)
}

// mergeClaude 把新令牌并回凭证文件，返回并进去之后的那份。
//
// 刻意做「读旧的 → 改字段 → 写回」而不是整份重建：subscriptionType /
// rateLimitTier / scopes 这些是登录时才拿得到的，刷新响应里不一定回，覆盖没了
// 会被容器里的 Claude Code 当成 API 账号。同理，响应里没给的字段一律留原值。
func mergeClaude(path string, tok OAuthTokenResponse, previous *ClaudeCred) (ClaudeCred, error) {
	var out ClaudeCred
	area, err := safefs.Open(filepath.Dir(path))
	if err != nil {
		return out, err
	}
	defer area.Close()
	root := map[string]any{}
	raw, _, err := readCredential(area, filepath.Base(path))
	if err != nil && !os.IsNotExist(err) {
		return out, err
	}
	if previous != nil {
		current, decodeErr := decodeClaude(raw)
		if err != nil || decodeErr != nil || current != *previous {
			return out, fmt.Errorf("续期期间凭证已更新")
		}
	}
	if err == nil {
		if err := json.Unmarshal(raw, &root); err != nil {
			return out, fmt.Errorf("读取旧凭证失败: %w", err)
		}
		if root == nil {
			root = map[string]any{}
		}
	}
	cur, _ := root["claudeAiOauth"].(map[string]any)
	if cur == nil {
		cur = map[string]any{}
	}

	now := time.Now().UnixMilli()
	cur["accessToken"] = tok.AccessToken
	oldRefreshToken, _ := cur["refreshToken"].(string)
	if tok.RefreshToken != "" {
		cur["refreshToken"] = tok.RefreshToken
	}
	if tok.ExpiresIn > 0 {
		cur["expiresAt"] = now + tok.ExpiresIn*1000
	}
	if tok.RefreshTokenExpiresIn > 0 {
		cur["refreshTokenExpiresAt"] = now + tok.RefreshTokenExpiresIn*1000
	} else if tok.RefreshToken != "" && tok.RefreshToken != oldRefreshToken {
		delete(cur, "refreshTokenExpiresAt")
	}
	if tok.Scope != "" {
		cur["scopes"] = strings.Fields(tok.Scope)
	}
	if v := firstNonEmpty(tok.SubscriptionType, tok.Account.SubscriptionType); v != "" {
		cur["subscriptionType"] = v
	}
	if v := firstNonEmpty(tok.RateLimitTier, tok.Account.RateLimitTier); v != "" {
		cur["rateLimitTier"] = v
	}
	root["claudeAiOauth"] = cur

	blob, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return out, fmt.Errorf("续期凭证序列化失败: %v", err)
	}
	if _, err := area.WriteFile(filepath.Base(path), blob, safefs.WriteOptions{Mode: 0o600}); err != nil {
		return out, fmt.Errorf("写入续期凭证失败: %w", err)
	}

	return decodeClaude(blob)
}

// syncAcctCreds 让账号池与该账号名下所有会话 home 的轮换凭证就地收敛一次。
// credSyncLoop 每 45 秒做同样的事，这里只是不想等下一趟。
func (s *Service) syncAcctCreds(acct config.Account) {
	if acct.CredentialsDir == "" {
		return
	}
	for _, sess := range s.sessions.All() {
		if sess.AccountID == acct.ID {
			s.syncRotatingCred(acct, sess)
		}
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
