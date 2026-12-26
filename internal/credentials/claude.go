package credentials

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"agentbox/internal/config"
)

type ClaudeCred struct {
	AccessToken           string `json:"accessToken"`
	RefreshToken          string `json:"refreshToken"`
	ExpiresAt             int64  `json:"expiresAt"`
	RefreshTokenExpiresAt int64  `json:"refreshTokenExpiresAt,omitempty"`
	SubscriptionType      string `json:"subscriptionType"`
}

// EffectiveExpiresAt is the earlier known access and refresh expiry.
func (c ClaudeCred) EffectiveExpiresAt() int64 {
	if c.RefreshTokenExpiresAt > 0 && (c.ExpiresAt <= 0 || c.RefreshTokenExpiresAt < c.ExpiresAt) {
		return c.RefreshTokenExpiresAt
	}
	return c.ExpiresAt
}

func (c ClaudeCred) RefreshExpired(nowMs int64) bool {
	return c.RefreshTokenExpiresAt > 0 && nowMs >= c.RefreshTokenExpiresAt
}

func (c ClaudeCred) Expiring() bool {
	return c.accessExpiringAt(time.Now().Add(credRefreshSkew).UnixMilli())
}

func (c ClaudeCred) accessExpiringAt(cutoffMs int64) bool {
	return c.ExpiresAt > 0 && c.ExpiresAt <= cutoffMs
}

// Only a change to the effective credential resets a terminal failure.
func (c ClaudeCred) fingerprint() string {
	fields := struct {
		Access, Refresh             string
		AccessExpiry, RefreshExpiry int64
	}{c.AccessToken, c.RefreshToken, c.ExpiresAt, c.RefreshTokenExpiresAt}
	raw, _ := json.Marshal(fields)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// ReadClaude 从账号池读出当前 OAuth 凭证。
//
// 只管文件读不读得出来、字段齐不齐；到期与否交给 ensureClaudeCred 判断并自动
// 续期（见 credrefresh.go）。这里返回错误的三种情况都得人来管：账号没配
// credentials_dir、从没登录过、凭证被清空。
func ReadClaude(a config.Account) (ClaudeCred, error) {
	if a.CredentialsDir == "" {
		return ClaudeCred{}, fmt.Errorf("账号未配置 credentials_dir")
	}
	raw, err := readPoolFile(a, ".credentials.json")
	if err != nil {
		return ClaudeCred{}, fmt.Errorf("账号还没登录，读不到凭证")
	}
	c, err := decodeClaude(raw)
	if err != nil || c.AccessToken == "" {
		return c, fmt.Errorf("凭证文件里没有访问令牌，请重新登录该账号")
	}
	return c, nil
}

func decodeClaude(raw []byte) (ClaudeCred, error) {
	var c struct {
		ClaudeAiOauth ClaudeCred `json:"claudeAiOauth"`
	}
	err := json.Unmarshal(raw, &c)
	return c.ClaudeAiOauth, err
}
