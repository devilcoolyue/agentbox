import type { Account } from "../../types.js";

export function claudeCredentialState(
  account: Account,
  t: (text: string, vars?: Record<string, string>) => string,
  formatTime: (ms: number) => string,
  formatRefreshTime: (ms: number) => string,
  now = Date.now(),
): [string, string, string] {
  const expiry = account.refresh_token_expires_at || 0;
  const reason = account.reauth_reason;
  if (account.cred_status === "reauth_required" || (expiry > 0 && expiry <= now)) {
    if (reason === "invalid_grant") {
      return ["warn", t("刷新授权已失效，请重新登录"), t("刷新授权已失效（invalid_grant）")];
    }
    const detail = expiry > 0 ? t("刷新令牌到期时间：{time}", { time: formatRefreshTime(expiry) }) : "";
    return ["warn", t("刷新令牌已过期，请重新登录"), detail];
  }
  if (account.cred_status === "ok") {
    if (expiry > now && account.expires_at && expiry < account.expires_at) {
      return ["warn", t("刷新授权即将到期"), t("刷新授权将于 {time} 到期，届时需重新登录", { time: formatRefreshTime(expiry) })];
    }
    const detail = account.expires_at
      ? t("令牌 ") + formatTime(account.expires_at) + (account.auto_refresh === false ? t(" 到期") : t(" 到期（自动续期）"))
      : "";
    return ["ok", t("凭证正常"), detail];
  }
  if (account.cred_status === "norefresh") return ["warn", t("需重新登录"), t("refresh token 已失效")];
  return ["", t("未登录"), t("凭证目录已就绪，等待授权")];
}
