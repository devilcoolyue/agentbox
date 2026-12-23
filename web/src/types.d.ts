/* types：服务端 API 与 WebSocket 报文的类型定义。
 *
 * 这里的每个接口都对应 Go 侧一个结构体（字段名即 json tag），改服务端报文时
 * 两边要一起改。故意只声明前端真正读到的字段：多写不会有编译期收益，少写会
 * 在用到时立刻报错，比写成 any 安全。
 *
 * 纯类型文件用 .d.ts，编译后不产生多余的 js —— 输出目录严格保持 22 个模块。 */

/* ---------------- 会话 / 账号 ---------------- */

/** GET /api/sessions、POST /api/sessions 等的会话视图（server.sessionView）。 */
export interface Session {
  id: string;
  user: string;
  name: string;
  /** "claude" | "codex"，服务端不保证只有这两个值，故留 string */
  agent: string;
  account_id: string;
  /** 创建空间时保存的默认模型。 */
  default_model: string;
  container_id?: string;
  status: string;
  chat_session?: string;
  /** "idle" = 空闲回收器停的（前端展示为「休眠」），"" = 用户手动停或从未运行 */
  stop_reason?: string;
  created_at: string;
  updated_at: string;
  /** sessionView 在 store.Session 之上补的账号展示名 */
  account_label: string;
  /** 作用于本空间的扩展：检查模型流量或接收本空间事件（服务端 sessionView.Extensions；旧服务端没有） */
  extensions?: SessionExtension[];
}

/** Localized manifest text keyed by locale (zh-CN / zh-TW / en). */
export type LocalText = Record<string, string>;

export interface SessionExtension {
  id: string;
  name: LocalText;
  /** 扩展看到本空间的哪些方面：model（模型流量）/ workspace（空间启停）/ chat（对话结果）；旧服务端没有，按 model 处理 */
  groups?: string[];
}

/** GET /api/extensions（server.extensionsResponse）。 */
export interface ExtensionsResponse {
  extensions: ExtensionView[];
}

/** 扩展钩子依赖的基础设施（server.extensionRequirement）；目前只有模型网关。 */
export interface ExtensionRequirement {
  id: "model_gateway";
  bind: string;
  active: boolean;
  error?: string;
}

/** 系统设置里的模型网关（server.modelGatewayView）。 */
export interface ModelGatewayView {
  bind: string;
  host: string;
  dedicated_connections: boolean;
  active: boolean;
  needed: boolean;
  error?: string;
}

export interface ExtensionSchemaProp {
  type: "boolean" | "integer" | "number" | "string" | "enum";
  title: LocalText;
  description?: LocalText;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  enum?: string[];
  default?: unknown;
}

export interface ExtensionSetting {
  enabled: boolean;
  version?: string;
  order: number;
  config?: Record<string, unknown>;
  permissions: string[];
  /** selected 时按账号或用户命中其一即生效；旧服务端可能仍回 accounts（同 selected） */
  bindings: { mode: "none" | "selected" | "all" | "accounts"; accounts?: string[]; users?: string[] };
  failure_policy?: "" | "fail_open" | "fail_closed";
  revision: number;
}

export interface ExtensionStatus {
  state: "disabled" | "invalid" | "starting" | "running" | "degraded" | "restarting" | "failed" | "stopped";
  error?: string;
  started_at?: string;
  restarts: number;
  hooks?: string[];
  metrics?: Record<string, number>;
  active_streams: number;
  dropped_logs?: number;
}

export interface ExtensionView {
  id: string;
  version: string;
  publisher: string;
  name: LocalText;
  description: LocalText;
  license?: string;
  homepage?: string;
  builtin: boolean;
  runtime: string;
  hooks: string[];
  permissions: string[];
  /** 可按哪些维度限定作用范围（account / user）；为空表示只有「不生效 / 全部」 */
  bindings: string[];
  failure_policy: "fail_open" | "fail_closed";
  config_schema: { type: "object"; properties?: Record<string, ExtensionSchemaProp> };
  errors: { code: string; message: LocalText }[];
  metrics: { name: string; title: LocalText }[];
  setting: ExtensionSetting;
  status: ExtensionStatus;
  accounts: { id: string; label: string; type: string; eligible: boolean }[];
  requires: ExtensionRequirement[];
}

export interface ExtensionLogLine { seq: number; time: string; level: string; message: string }

export interface ExtensionEvent {
  seq: number;
  time: string;
  extension: string;
  kind: "abort" | "reject" | "unavailable" | "overloaded";
  code: string;
  stream?: string;
  session?: string;
  account?: string;
  user?: string;
  detail?: Record<string, number>;
}

export interface AccountAccess {
  mode: "all" | "users" | "admin";
  users?: string[];
}

/** GET /api/accounts 的账号池条目（server.acctView）。 */
export interface Account {
  model_reasoning?: Record<string, ReasoningCapability>;
  /** 账号自己的可用模型（仅管理员可见）；缺省表示沿用系统模型列表。 */
  models?: ModelOption[];
  /** 账号默认模型，仅在配置了 models 时存在。 */
  default_model?: string;
  /** 仅管理员可见；缺省表示全体用户共享。 */
  access?: AccountAccess;
  id: string;
  /** "claude" | "codex" */
  type: string;
  label: string;
  /** 正在使用该账号的会话数 */
  sessions: number;
  /** "ok" | "norefresh" | "missing" | "reauth_required" */
  cred_status: string;
  /** claude access token 到期时间(ms) */
  expires_at?: number;
  refresh_token_expires_at?: number;
  auto_refresh?: boolean;
  reauth_reason?: string;
  /** Claude / Codex："oauth" | "apikey" */
  auth_mode?: string;
  base_url?: string;
  /** codex："responses" | "chat" */
  wire_api?: string;
  env?: Record<string, string>;
  /** 绑定的出口 IP 代理 id；空 = 直连（仅管理员可见） */
  proxy_id?: string;
  /** 绑定代理的展示名，如 "香港节点 · socks5://1.2.3.4:1080" */
  proxy_label?: string;
}

/** GET /api/proxies 的一行：IP 代理池里的一个出口。密码永不下发。 */
export interface Proxy {
  id: string;
  name: string;
  /** "socks5" | "http" | "https" */
  scheme: string;
  host: string;
  port: number;
  username?: string;
  /** 是否设过密码（用于弹窗里显示掩码占位） */
  has_pass: boolean;
  disabled: boolean;
  /** scheme://host:port，不含凭证 */
  url: string;
  /** 绑定该代理的账号数 */
  accounts: number;
}

/** GET /api/proxies */
export interface ProxyList {
  proxies: Proxy[];
  /** 桥接监听地址（host:port） */
  bridge_bind: string;
  /** 注入容器的地址（host:port） */
  bridge_host: string;
  /** 桥接是否真的在监听 */
  bridge_up: boolean;
  bridge_error?: string;
}

/** POST /api/proxies/test */
export interface ProxyTest {
  ok: boolean;
  latency_ms: number;
  /** 探测到的出口 IP */
  exit_ip?: string;
  /** 实际探通的回显地址 */
  endpoint?: string;
  error?: string;
}

/** POST /api/proxies/import */
export interface ProxyImport {
  added: number;
  /** 与已有条目 host:port 重复、被跳过的行数 */
  duplicates: number;
  /** 解析失败的行（最多 10 条） */
  errors: string[];
}

/** POST /api/accounts/{id}/oauth/start */
export interface OAuthStart {
  /** 让用户去浏览器打开的授权地址 */
  url: string;
}

/** POST /api/accounts/{id}/oauth/finish */
export interface OAuthFinish {
  ok: boolean;
  /** pro / max / …，查不到订阅身份时为空 */
  subscription_type?: string;
  /** Claude access token 到期时间(ms) */
  expires_at?: number;
}

/** POST /api/accounts/{id}/apikey/test：拉一次 /v1/models 探活。 */
export interface ApiKeyTest {
  ok: boolean;
  /** 实际探测到的接口地址 */
  endpoint: string;
  latency_ms: number;
  /** 已排序的模型 id 列表 */
  models: string[];
}

/* ---------------- 额度 ---------------- */

/** server.quotaView：/me 与 /users 下发的额度视图，金额一律微美元整数。 */
export interface Quota {
  user: string;
  /** false = 不限额，前端不显示余额 */
  metered: boolean;
  /** 余额见底是否真的拦截新回合 */
  enforced: boolean;
  /** 当前是否已被拦截 */
  blocked: boolean;
  balance_micro_usd: number;
  granted_micro_usd: number;
  spent_micro_usd: number;
  updated_at?: number;
}

/** server.ledgerView：额度流水的一条不可变记录。 */
export interface LedgerEntry {
  ts: number;
  ref: string;
  /** "spend" | "grant" | "adjust" */
  reason: string;
  delta_micro_usd: number;
  balance_after: number;
  note?: string;
  /** 充值/冲正的操作者 */
  actor?: string;
}

/** GET /api/users/{name}/quota */
export interface QuotaDetail {
  quota: Quota;
  ledger: LedgerEntry[];
}

/** POST /api/users/{name}/credits：applied=false 表示 ref 幂等键命中，未重复入账。 */
export interface CreditResult {
  quota: Quota;
  applied: boolean;
}

/** GET /api/usage 的按维度聚合行。 */
export interface UsageRow {
  key: string;
  turns: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_micro_usd: number;
}

/** GET /api/usage/events 的一行明细。
 *
 * 一行 = 一个回合 × 一个模型，**不是一次 API 调用**：容器里的 CLI 直接打
 * provider，我们不在链路上，只拿得到 CLI 在回合收尾汇总报的那份账。 */
export interface UsageEventRow {
  id: number;
  /** Unix 毫秒 */
  ts: number;
  user: string;
  session_name?: string;
  session_id: string;
  thread_id?: string;
  turn_id: string;
  agent: string;
  account_id?: string;
  account_label?: string;
  model?: string;
  /** "chat" 对话 | "delegation" 委派给跑腿模型 | "title" 起标题 | "terminal" 终端 | "decision" 决策插件调用 | "suggestion" 下一步提示 | "background" Codex 后台请求（遥测补记） | "keepalive" 离开期间的缓存保活 */
  kind: string;
  /** 跑腿模型或 Jev 路由的花费所属的委派。 */
  delegation_id?: string;
  /** provider 自报的服务方（claude 的 "firstParty"）；codex 不报 */
  provider?: string;
  /** "provider" provider 报价 | "table" 价目表折算 | "none" 未定价 */
  billing: string;
  /** 网页回合发送时选的思考强度（取自聊天回执）；终端、起标题和未指定强度的回合没有 */
  effort?: string;
  /** effort：原生档位；budget：Claude 思考预算 */
  effort_control?: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
  cost_micro_usd: number;
  /** provider 自报的模型侧耗时，不含 CLI 启动；回合级指标（同回合各行重复，跨行求和无意义） */
  duration_ms: number;
  /** 我们自己量的回合墙钟（容器就绪→进程退出，含 CLI 启动），与 ttft 同一块表；0 = 老数据没量过 */
  wall_ms: number;
  /** 首字延迟，同上；0 = 没量到 */
  ttft_ms: number;
  /** CLI 自己量的这一次请求（Claude Code 遥测）：发出请求 → 流的第一个事件；没收到遥测或没有首个事件时没有 */
  api_ttft_ms?: number;
  /** 同上：发出请求 → 流结束（重试只算最后一次）；没收到遥测时没有 */
  api_duration_ms?: number;
  /** 这一行的入账单价快照；旧数据回退当前参考单价，用来把费用逐项摊开；查不到价时没有这个字段 */
  rate?: UsageRate;
  /** 同回合、同类型的第几次请求（按时间，1 起）；回合只有一次请求时没有 */
  turn_seq?: number;
  /** 同回合、同类型共几次请求 */
  turn_requests?: number;
  /** 升级前按回合合并保存的旧行合并了几次请求；新记录没有 */
  merged_requests?: number;
}

/** 一行消耗对应的单价（已按档位选好），美元 / 百万 token。 */
export interface UsageRate extends TokenRates {
  per_request?: boolean;
  pricing_revision?: string;
  catalog_version?: string;
  source_url?: string;
  verified_at?: string;
  /** true 表示入账时保存的价目表快照；缺省为旧数据的当前参考价。 */
  snapshot?: boolean;
  /** 命中的价目表键：模型 ID，或作为兜底的 agent 名 */
  key: string;
  /** "table" 这行的钱就是它算出来的 | "reference" provider 自报了总额，这份只是照价目表推的参考拆分 */
  basis: string;
  /** 真时表示这个回合走的是长上下文档单价 */
  long?: boolean;
  long_context_over?: number;
}

/** 整个筛选范围的合计，不随翻页变化。turns 按 turn_id 去重。 */
export interface UsageTotals {
  rows: number;
  turns: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_micro_usd: number;
}

/** GET /api/usage/events。facets 是筛选下拉的可选值（服务端按可见范围裁过）。 */
export interface UsageEvents {
 sync?: { last_scan_at: number; last_success_at: number; scanning: boolean; errors: number };
  rows: UsageEventRow[];
  total: UsageTotals;
  facets: { users: string[]; agents: string[]; models: string[] };
  limit: number;
  offset: number;
  /** 这一页实际用的时间排序方向："desc" 最新在前（默认）| "asc" 最早在前 */
  order: string;
  /** "self" 只看得到自己（隐藏用户列）| "all" 管理员看全部 */
  scope: string;
  /** 服务端实际用于解析本次时间筛选的 IANA 时区 */
  timezone: string;
}

/** GET /api/usage/trend 的一根柱子。金额同样是微美元整数。 */
export interface UsageTrendBucket {
  /** 这一桶的起点：系统时区下的墙上时间 YYYY-MM-DDTHH:mm */
  start: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_micro_usd: number;
}

export interface UsageTrend {
  granularity: "hour" | "day" | "month";
  /** 连续的桶，没有消耗的时段也有一项；筛选范围内没有任何记录时为空 */
  buckets: UsageTrendBucket[];
  timezone: string;
}

/** GET /api/usage/live 推送的一条用量变更通知（usageLiveNotice）。只带空间 ID；
 *  sessions 为 null 表示变更太多、没有逐个列出。 */
export interface UsageLiveNotice {
  /** usage: 用量落库；announcement: 系统通告变了，内容另读 /api/announcement */
  type: "usage" | "announcement";
  sessions: string[] | null;
}

/* ---------------- 系统通告（GET/PUT /api/announcement）---------------- */
export type AnnouncementKind = "notice" | "release";
export interface Announcement {
  version: number;
  id: string;
  kind: AnnouncementKind;
  message: string;
  starts_at?: number;
  duration_min?: number;
  posted_at: number;
  posted_by: string;
  from_version?: string;
  completed_at?: number;
  completed_version?: string;
}
export interface AnnouncementView {
  announcement: Announcement | null;
  /** 服务端时钟（ms），倒计时按它校正本机时间 */
  now: number;
}
export interface AnnouncementInput {
  kind: AnnouncementKind;
  message: string;
  starts_at: number;
  duration_min: number;
}
export interface UserActivity {
  name: string;
  role: string;
  last_active_at: number;
  last_login_at: number;
  last_login_ip: string;
}
export interface LoginEvent {
  id: number;
  user: string;
  at: number;
  method: string;
  ip: string;
  user_agent: string;
}
export interface LoginEvents {
  events: LoginEvent[];
  has_more: boolean;
}
export interface AnnouncementActivity {
  online: { user: string; pages: number }[];
  workspaces: {
    id: string; name: string; user: string; agent: string;
    attached: number; active_turns: number; last_active: number;
  }[];
  now: number;
}

/* ---------------- Claude 订阅额度 ---------------- */

/** 一条限额窗口（5 小时 / 本周 / 本周 Opus…）。percent 是 0-100 的使用率。 */
export interface UsageWindow {
  key: string;
  label: string;
  percent: number;
  /** RFC3339；部分窗口上游不下发 */
  resets_at?: string;
}

/** 订阅额度用尽后继续走的「额外用量」信用金，金额已换算成货币单位。 */
export interface UsageExtra {
  enabled: boolean;
  percent: number;
  used: number;
  limit: number;
  currency?: string;
}

/** GET /api/sessions/{id}/account/usage */
export interface AccountUsage {
  account_id: string;
  account_label: string;
  /** 订阅档位："pro" | "max" | ... */
  plan?: string;
  windows: UsageWindow[];
  extra?: UsageExtra;
  /** 数据的时间；官方接口限流中、手上又没有数据时缺省 */
  fetched_at?: string;
  /** 较新那份数据的来源："responses"（对话响应附带）| "upstream"（官方额度接口） */
  source?: string;
  /** 官方额度接口在 429 冷却中，到这个时间（RFC3339）前刷新不会去查 */
  throttled_until?: string;
  /** 这次刷新官方接口失败（429 以外），显示的是已有数据 */
  refresh_error?: string;
}

/* ---------------- 用户 ---------------- */

/** server.userView：管理端用户列表条目。 */
export interface User {
  name: string;
  /** "admin" | "user" */
  role: string;
  sessions: number;
  /** 毫秒时间戳 */
  created_at: number;
  quota: Quota;
  /** 存储上限与已用；服务端未启用存储配额时缺省 */
  storage?: UserStorageLimits;
}

/** 用户的数据/缓存上限（字节）。custom=false 表示跟随默认值；used 还没读到时缺省。 */
export interface UserStorageLimits {
  data_bytes: number;
  /** 0 = 未启用共享工具目录，没有缓存配额 */
  cache_bytes: number;
  data_custom: boolean;
  cache_custom: boolean;
  data_used?: number;
  cache_used?: number;
}

/** GET /api/storage/quotas：存储配额是否启用、默认上限与总预算。 */
export interface StorageQuotaSummary {
  enabled: boolean;
  cache_enabled: boolean;
  default_data_bytes: number;
  default_cache_bytes: number;
  /** 0 = 不限 */
  budget_bytes: number;
  /** 计入预算的合计：各用户上限 + 已删除账号留下的文件 */
  allocated_bytes: number;
  error?: string;
}

/** GET/PUT /api/me/git：当前用户的网页 Git 提交身份。 */
export interface GitProfile {
  user: string;
  name: string;
  email: string;
  updated_at: string;
}

/** GET /api/me */
export interface Me {
  /** 仅管理员：低于预警线（保留值的两倍）的磁盘。 */
  storage_low?: { disks: { roles: string[]; available: number }[]; reserve_bytes: number };
  chat_history_timeout_sec?: number;
  draft_scope?:string;
  draft_protocol?:number;
  chat_protocol?:number;
  chat_scope?:string;
  /** 1：服务端支持对话中的委派（主 Agent 把子任务交给跑腿模型）。 */
  delegation_protocol?:number;
  /** 1：对话请求可带 suggestions，回合结束后预测下一句输入。 */
  prompt_suggestions?:number;
  /** 1：对话请求可带 questions，回合中 Agent 可以提问，在 chat/questions/{id} 作答。 */
  chat_questions?:number;
  /** 1：回合运行中可发跟进消息，请求带 delivery（queue 排队 / steer 引导）。 */
  chat_followups?:number;
  /** 1：对话请求可带 tasks，给 Claude 5 打开 Claude Code 的任务列表工具。 */
  chat_tasks?:number;
  user: string;
  /** "admin" | "user"：admin 才能进系统设置 */
  role: string;
  models: Record<string, ModelOption[]> | null;
  terminal_tips: TerminalTips | null;
  /** 控制台显示与使用记录筛选使用的 IANA 时区 */
  timezone: string;
  quota: Quota | null;
}

/* ---------------- 系统设置 ---------------- */

/** config.ModelOption：对话选择器里的一个可选模型。 */
export interface ReasoningCapability {
  support: "unknown" | "supported" | "unsupported";
  control?: "effort" | "budget";
  levels?: string[];
}
export interface SessionModels {
  models: ModelOption[];
  default_reasoning: ReasoningCapability;
  discovery: "available" | "unavailable" | "stopped";
  /** 账号配置了自己的模型列表：只能在 models 中选择，不能填写自定义 ID。 */
  restricted?: boolean;
  /** 不选模型时实际使用的模型（已按账号列表解析）。 */
  default_model?: string;
  /** 账号 CLI 配置里的默认推理强度（原生档位），作为档位已知模型的默认选择。 */
  client_effort?: string;
}

/** POST /api/accounts/{id}/models/discover 的一行。 */
export interface DiscoveredModel {
  id: string;
  label: string;
  reasoning?: ReasoningCapability;
  /** upstream：上游报告；account / global：沿用已配置的能力；official：官方模型目录；缺省：未知。 */
  reasoning_source?: "upstream" | "account" | "global" | "official";
  /** 仅官方目录列表：CLI 当前在用的模型，首次读取时预先勾选。 */
  recommended?: boolean;
}
/** 官方模型数据的来源：Agent 镜像里 CLI 自带的目录（cli），或随服务端发布的快照（builtin）。 */
export interface OfficialSource {
  kind: "cli" | "builtin";
  cli_version?: string;
  verified_at?: string;
  /** 读不了镜像里的 CLI 目录，改用快照；原因只记在服务端日志。 */
  cli_unavailable?: boolean;
}
export interface ModelDiscovery {
  /** official：列出的是官方模型目录，而不是账号上游的列表。 */
  source: "api" | "claude_subscription" | "codex_subscription" | "official";
  endpoint: string;
  latency_ms: number;
  models: DiscoveredModel[];
  /** CLI 无法安全使用的模型 ID（含 / 等字符），未列入 models。 */
  skipped?: string[];
  /** 中转站或 API 读不到模型列表时的原因；此时 models 是官方模型目录。 */
  upstream_error?: string;
  /** 用到了官方模型数据（列出模型或补全名称/强度）时才有。 */
  official?: OfficialSource;
}
export interface ModelOption {
  id: string;
  label: string;
  reasoning?: ReasoningCapability;
  /** 仅账号可用模型：不在对话下拉里显示，但仍属于账号、仍可使用。 */
  hidden?: boolean;
  /** 仅账号可用模型：作为跑腿模型时的能力标签。 */
  delegation?: ModelDelegation;
}

/** config.ModelDelegation：管理员对一个模型能接哪些子任务的标注。 */
export interface ModelDelegation {
  enabled: boolean;
  /** "economy" | "standard" */
  tier?: string;
  can?: string[];
  avoid?: string[];
  notes?: string;
}

/** GET /api/sessions/{id}/delegation/options 的一个可选跑腿模型。 */
export interface DelegationOption {
  account_id: string;
  account_label: string;
  agent: string;
  model: string;
  model_label: string;
  tags: ModelDelegation;
  priced: boolean;
  price_in?: number;
  price_out?: number;
}
export interface DelegationOptions {
  version: number;
  available: boolean;
  workers: DelegationOption[];
  jev: boolean;
  /** 「智能决策 → 默认决策方式」为 Jev 时，本空间第一次打开委派默认勾选 Jev。 */
  jev_default?: boolean;
  task_types: string[];
  risks: string[];
  max_calls: number;
  max_workers: number;
}
export interface DelegationChanges {
  known: boolean;
  added: string[];
  modified: string[];
  deleted: string[];
  total: number;
  truncated?: boolean;
}
export interface DelegationRoute {
  source: string;
  reason: string;
  confidence?: number;
  jev_model?: string;
  eligible?: string[];
  rejected?: Record<string, string>;
}
/** 一次委派（服务端 delegationView）。 */
export interface QuestionOption { label: string; description?: string; }
export interface QuestionItem { question: string; header?: string; options: QuestionOption[]; multi_select?: boolean; }
/** Agent 回合中的提问（Claude Code 的 AskUserQuestion）。服务端先记 pending（带问题与
 * 截止时间），结束时再记 answered / skipped / expired / cancelled（带回答，不重复问题）。 */
export interface QuestionView {
  id: string;
  state: string;
  questions?: QuestionItem[];
  answers?: Record<string, string>;
  expires_at?: string;
}

/** 插进运行中回合的跟进消息：applied＝CLI 在这个位置接收了它；dropped＝回合结束前没接收。 */
export interface SteerView { id: string; text: string; state: string; }

export interface DelegationView {
  id: string;
  session_id: string;
  thread_id: string;
  turn_id: string;
  seq: number;
  /** routing | running | completed | failed | declined | cancelled | uncertain */
  state: string;
  task_type: string;
  risks: string[];
  access: string;
  task: string;
  route?: DelegationRoute;
  agent?: string;
  account_id?: string;
  model?: string;
  continue_of?: string;
  report?: string;
  changes?: DelegationChanges;
  error_code?: string;
  feedback?: string;
  feedback_note?: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  worker_label?: string;
  account_label?: string;
  cost_micro_usd: number;
  duration_ms?: number;
  route_text?: string;
  confidence?: number;
}
export interface DelegationStat {
  account_id: string;
  model: string;
  task_type: string;
  total: number;
  ok: number;
  minor_fix: number;
  redo: number;
  abandoned: number;
  failed: number;
  cost_micro_usd: number;
}

/** config.TerminalTips：终端页顶栏轮播提示语。interval_sec <= 0 关闭轮播。 */
export interface TerminalTips {
  tips: string[];
  interval_sec: number;
  /** 目前只有 "scroll"（纵向滚动） */
  animation: string;
}

/** config.ContainerLimits：会话容器资源限额。 */
export interface ContainerLimits {
  memory_mb: number;
  cpus: number;
  pids_limit: number;
  network: string;
  /** "open"（缺省）或 "restricted"：受限出网。 */
  egress?: "open" | "restricted";
  /** 受限出网下未绑代理的账号："server"（缺省，服务器直连公网）或 "none"。 */
  unbound_egress?: "server" | "none";
  /** 受限出网下不加锁的用户名。 */
  egress_exempt_users?: string[];
}

/** config.TunnelConfig：反向隧道（容器经用户机器出网）配置。 */
export interface TunnelConfig {
 transparent?: boolean;
 network_bind?: string;
 network_image?: string;
  enabled: boolean;
  /** SOCKS5 代理监听的 host:port，需容器可达 */
  proxy_bind?: string;
  /** 注入给容器的代理地址主机名，默认取 proxy_bind 的 host */
  proxy_host?: string;
}

/** GET/PUT /api/settings（server.settingsView）。 */
export interface ImageUpdateSettings { enabled: boolean; channel: "stable" | "latest"; time: string; update_codex: boolean }

export interface DecisionSettings {
  revision: number;
  default_provider: "builtin" | "jev";
  fallback_policy: "workspace_default";
  plugins: {jev: {
    gateway?: "typesafe" | "mindshub";
    enabled: boolean; model: string; timeout_ms: number; max_request_bytes: number; max_concurrency: number;
    access: {mode: "all" | "admin" | "users"; users?: string[]}; key_configured: boolean;
  }};
}
export interface DecisionSettingsPatch {
  expected_revision: number;
  default_provider?: "builtin" | "jev";
  plugins?: {jev?: Partial<Omit<DecisionSettings["plugins"]["jev"], "key_configured">> & {
    api_key?: {action: "keep" | "set" | "clear"; value?: string};
  }};
}

export interface Settings {
  /** Absent on servers that do not support optional decision plugins. */
  decision?: DecisionSettings;
  image_updates: ImageUpdateSettings;
 resources: ResourceLimits;
  listen: string;
  agent_image: string;
  permission_mode: string;
  max_upload_mb: number;
  chat_history_timeout_sec?: number;
  /** 会话空闲自动停机的分钟数；0 = 关闭 */
  idle_timeout_min: number;
  /** 单轮对话的时长上限（分钟）；旧服务端没有这一项 */
  turn_timeout_min?: number;
  max_parallel_chats?: number;
  /** 控制台显示与使用记录筛选使用的 IANA 时区 */
  timezone: string;
  container: ContainerLimits;
  models: Record<string, ModelOption[]>;
  default_models: Record<string, string>;
  terminal_tips: TerminalTips;
  tunnel: TunnelConfig;
  /** SOCKS 代理是否真的在监听 */
  tunnel_active: boolean;
  /** 最近一次隧道启停失败的原因 */
  tunnel_error?: string;
  /** 账号出口代理的本地 HTTP 桥接监听配置 */
  proxy_bridge: ProxyBridgeConfig;
  /** 旧服务端没有 */
  model_gateway?: ModelGatewayView;
  /** 按 token 折算费用的价目表，键是模型 ID 或 agent 名 */
  pricing: Record<string, ModelPrice>;
  /** 缓存保活的全站设置（默认值已填好）；旧服务端没有 */
  cache_keepalive?: CacheKeepaliveSettings;
  /** listen 改过但未重启 */
  restart_required: boolean;
}

/** config.CacheKeepaliveConfig：是否允许、默认值、空间可设上限与间隔 */
export interface CacheKeepaliveSettings {
  disabled?: boolean;
  max_hours: number;
  max_hours_limit: number;
  min_context_tokens: number;
  interval_minutes: number;
  /** 开启保活的空间在 5 小时额度用到这个百分比时暂停对话（旧服务端没有） */
  pause_percent?: number;
}

/** server.quotaPauseView：5 小时额度达到暂停阈值、等待重置的空间 */
export interface QuotaPause {
  percent: number;
  threshold: number;
  /** Unix ms */
  resets_at: number;
}

/** server.keepaliveView：GET/PUT /api/sessions/{id}/keepalive */
export interface KeepaliveView {
  available: boolean;
  /** 不可用的原因：disabled（管理员关闭）/ agent / account（API Key、中转只写 5 分钟缓存） */
  reason?: string;
  enabled: boolean;
  terminal: boolean;
  /** 空间自己的值；0 = 跟随默认 */
  max_hours: number;
  min_context_tokens: number;
  defaults: { max_hours: number; min_context_tokens: number };
  effective: { max_hours: number; min_context_tokens: number };
  max_hours_limit: number;
  interval_minutes: number;
  /** 对话最近一次请求（缓存的一小时内） */
  chat?: { prompt_tokens: number; ttl: string; at: number; keep_micro_usd: number; rewrite_micro_usd: number };
  plans: KeepalivePlan[];
  /** 5 小时额度暂停阈值：空间自己的值（0 跟随 pause_default，-1 关闭）；旧服务端没有 */
  pause_percent?: number;
  pause_default?: number;
  /** 账号最近一次响应报告的 5 小时窗口（重置前） */
  five_hour?: { percent: number; resets_at: number };
  paused?: QuotaPause;
}

export interface KeepalivePlan {
  /** "chat" 或 "terminal:<目录>"，停止时原样传回 */
  id: string;
  source: "chat" | "terminal";
  thread?: string;
  title?: string;
  cwd?: string;
  model: string;
  prompt_tokens: number;
  next_at: number;
  until: number;
  runs: number;
  max_runs: number;
  last_read?: number;
  keep_micro_usd: number;
}

/** Admin price catalog API. Automatic application is explicitly opt-in. */
export interface PriceOrigin {
  version: string;
  source_url: string;
  verified_at?: string;
  catalog_url?: string;
}
export interface PricingCatalogConfig { url: string; auto_check: boolean; auto_apply?: boolean }
export interface PricingRevision {
  id: string; saved_at: number; reason: string;
  prices: Record<string, ModelPrice>; managed: Record<string, PriceOrigin>;
}
export interface PricingState {
  revision: string; prices: Record<string, ModelPrice>; managed: Record<string, PriceOrigin>;
  catalog: PricingCatalogConfig; history: PricingRevision[];
}
export interface PriceCatalogEntry {
  price: ModelPrice; source_url: string; verified_at?: string; notes?: string;
}
export interface PriceCatalog {
  schema: number; version: string; published_at: string; entries: Record<string, PriceCatalogEntry>;
  source?: string; issues?: { model: string; reason: string }[];
}
export interface PriceCatalogStatus {
  catalog: PriceCatalog; revision: string; url: string; bundled: boolean;
  checked_at: number; attempted_at: number; error: string;
}
export interface PriceChange {
  model: string; kind: "new" | "update" | "custom" | "current" | "removed";
  current?: ModelPrice; candidate?: PriceCatalogEntry; auto_block_reason?: string;
}
export interface PricingView {
  active: PricingState; candidate: PriceCatalogStatus; changes: PriceChange[];
  warnings: { agent: string; model: string; kind: "unpriced" | "fallback"; key: string }[];
  warnings_truncated: boolean; warning_error?: string;
  /** 在用模型（账号可用模型、默认模型、空间、最近使用）命中的价目表键；旧服务端没有。 */
  in_use?: string[];
}

/** 一档单价，美元 / 百万 token。0 表示这一桶免费。 */
export interface TokenRates {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

/** 一个模型（或一个 agent 兜底）的价。long 是长上下文档：
 * 提示词超过 long_context_over 个 token 时，**整个回合**按 long 计价——是台阶不是加价。 */
export interface ModelPrice extends TokenRates {
  long_context_over?: number;
  long?: TokenRates;
}

export interface ProxyBridgeConfig {
  /** 桥接监听地址 host:port，默认 172.17.0.1:1081 */
  bind: string;
  /** 注入容器时用的主机名，留空取 bind 的 host */
  host?: string;
}

/** GET /api/updates and POST /api/updates/check（管理员版本检查）。 */
export interface UpdateInfo {
  current_version: string; revision: string; built_at: string;
  latest_version: string; available: boolean; comparable: boolean;
  release_url: string; notes: string;
  checked_at: number; attempted_at: number; error: string;
}

export interface UpgradeInfo {
  supported: boolean; reason: string; current_version: string;
  job: { id: string; version: string; from_version: string; phase: string;
    message: string; error: string; started_at: number; updated_at: number;
    /** 下载发布包时已收到的字节数与包大小；旧版升级脚本不报 */
    downloaded?: number; total?: number; failed_phase?: string } | null;
}

/** GET /api/system（关于页）。 */
export interface SystemInfo {
 version?: string; revision?: string; built_at?: string; schema_version?: number;
  go_version: string;
  data_dir: string;
  config_path: string;
  /** 连不上 docker 时为空串 */
  docker_version: string;
  sessions_total: number;
  sessions_running: number;
  accounts: number;
  /** 用户数（含管理员） */
  users: number;
  /** 进程启动时间(ms) */
  started_at: number;
  /** 启动时实际绑定的监听地址 */
  listen: string;
}

/* ---------------- 监控 ---------------- */

export interface ProcessStat {
  /** 单核百分比，多核可超过 100 */
  cpu_percent: number;
  rss: number;
  heap_alloc: number;
  heap_sys: number;
  goroutines: number;
  uptime_ms: number;
}

export interface StorageDisk { roles:string[];total:number;used:number;available:number;error?:boolean; }

export interface HostStat {
 disks?:StorageDisk[];
  cpu_count: number;
  /** 全核合计占用 0-100 */
  cpu_percent: number;
  load1: number;
  mem_total: number;
  mem_used: number;
  /** data_dir 所在文件系统容量；读不到为 0 */
  disk_total: number;
  disk_used: number;
}

export interface MonitorSummary {
  total: number;
  running: number;
  cpu_percent: number;
  mem_usage: number;
}

export interface ContainerStat {
  session_id: string;
  name: string;
  user: string;
  agent: string;
  account_id: string;
  running: boolean;
  created_at: number;
  /** 容器本次启动时间(ms)，0 = 未运行/未知 */
  started_at: number;
  cpu_percent: number;
  mem_usage: number;
  mem_limit: number;
  pids: number;
  /** 工作空间目录（home + workspace + 对话记录）文件大小合计，来自 5 分钟一次的目录统计；0 = 还没统计到 */
  disk_bytes: number;
}

/** 项目配额的内核记账 */
export interface QuotaUsage {
  used_bytes: number;
  limit_bytes: number;
  files: number;
  file_limit: number;
}

export interface UserStorage {
  user: string;
  /** 账号已删除；缓存配额查不回用户名时 user 形如 cache:<key 前 8 位> */
  deleted?: boolean;
  /** 删除时已释放上限，留下的文件仍计入预算（旧版本删除的账号没有释放） */
  released?: boolean;
  data?: QuotaUsage;
  cache?: QuotaUsage;
  /** 目录统计：users/<u> 合计 */
  files_bytes: number;
  shared_bytes: number;
  sessions: number;
}

export interface MonitorStorage {
  /** 配额读取时间(ms)，0 = 未启用配额或还没读到 */
  quota_at: number;
  quota_error?: string;
  budget_bytes: number;
  allocated_bytes: number;
  /** 用户目录以外的占用：镜像、交换文件、备份等 */
  unassigned?: QuotaUsage;
  /** 目录统计时间(ms)，0 = 首次统计中 */
  scanned_at: number;
  partial: boolean;
  users: UserStorage[];
}

/** GET /api/monitor */
export interface Monitor {
  /** 服务端当前时间(ms)，前端据此算运行时长 */
  now: number;
  /** 采样窗口(ms)，0 = 首次采样，速率类指标还没有上一帧可做差 */
  window_ms: number;
  process: ProcessStat;
  host: HostStat;
  summary: MonitorSummary;
  containers: ContainerStat[];
  storage: MonitorStorage;
}

/* ---------------- 文件 / 变更 ---------------- */

/** GET /api/sessions/{id}/files 的目录项。 */
export interface FileEntry {
  name: string;
  is_dir: boolean;
  size: number;
  /** 形如 -rw-r--r-- / drwxr-xr-x */
  mode: string;
  mtime: string;
}

/** git status --porcelain 的一条变更项。 */
export interface ChangeEntry {
  path: string;
  /** porcelain 两字符 XY */
  status: string;
  untracked: boolean;
}

/** GET /api/sessions/{id}/git/status：工作区里没有仓库时只返回 is_repo:false。 */
export interface GitStatus {
  is_repo: boolean;
  /** 当前查看的仓库，相对 workspace 的斜杠路径；"" 表示 workspace 本身 */
  repo?: string;
  /** 工作区里发现的全部仓库（含 repo 自己） */
  repos?: string[];
  branch?: string;
  head?: string;
  detached?: boolean;
  unborn?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  tracking_known?: boolean;
  last_fetch?: {target:string;at:string}|null;
  remotes?: { name: string; url: string; push: boolean }[];
  files?: ChangeEntry[];
  /** 变更太多被截断（未跟踪的大目录会撑爆列表），files 只是前一部分 */
  truncated?: boolean;
}

/** POST /api/sessions/{id}/git/commit */
export interface GitCommitResult {
  output: string;
  sha: string;
  pushed: false;
  warning?: string;
}

/** 技能页的两个范围：这个会话的 ~/.claude/skills，或用户模板。 */
export type SkillScope = "session" | "template";

/** GET /api/sessions/{id}/skills 里的一项。 */
export interface SkillInfo {
  name: string;
  /** SKILL.md front matter 里的 description，取不到为空串 */
  description: string;
  files: number;
  bytes: number;
  updated_at: string;
  /** session=会话自装，template=用户模板，global=服务器模板；只在 session 范围有意义 */
  source: string;
}

/** GET /api/marketplace 里的一条：官方市场的单位是插件，不一定含技能。 */
export interface MarketPlugin {
  name: string;
  display_name?: string;
  description: string;
  author?: string;
  category?: string;
  homepage?: string;
  keywords?: string[];
  /** 目录里显式声明的技能数；0/缺省表示没声明，装了才知道有没有 */
  skills?: number;
}

/** GET /api/marketplace */
export interface MarketCatalog {
  plugins: MarketPlugin[];
  categories: string[];
  updated_at: string;
  source: string;
}

/** GET /api/sessions/{id}/skills/{name} */
export interface SkillDetail extends SkillInfo {
  /** SKILL.md 正文 */
  content: string;
  /** 正文超长被截断 */
  truncated: boolean;
  /** 技能目录的扁平清单（含子目录与 SKILL.md 自己），父目录排在子项之前 */
  entries: SkillEntry[];
  /** 条目太多，清单被截断 */
  more: boolean;
}

/** SkillDetail.entries 里的一项，path 相对技能目录。 */
export interface SkillEntry {
  path: string;
  dir?: boolean;
  /** 符号链接：装技能时不会产生，会话里可能自己造；不支持预览 */
  link?: boolean;
  /** 有可执行位（scripts/ 下的脚本靠它才跑得起来） */
  exec?: boolean;
  size: number;
  mtime: string;
}

/** GET /api/sessions/{id}/skills/{name}/file?path=… */
export interface SkillFile {
  path: string;
  size: number;
  /** 形如 -rwxr-xr-x */
  mode: string;
  exec: boolean;
  mtime: string;
  /** 文本内容；binary 时为空 */
  content: string;
  truncated: boolean;
  binary: boolean;
}

/** POST /api/sessions/{id}/upload：压缩包会被解开，mode 区分两种处理。 */
export interface UploadSummary {
  /** "file" | "archive" */
  mode: string;
  /** archive 时是解出的文件数，file 时为 1 */
  files: number;
}

/** POST /api/sessions/{id}/images 的上传结果。 */
export interface UploadResult {
  /** 容器内可直接读取的绝对路径 */
  path: string;
  name: string;
  /** 原始文件名 */
  orig?: string;
}

/* ---------------- 内网反向隧道 ---------------- */

/** 一条端口映射（容器侧监听地址 → 用户机器上的目标）。 */
export interface TunnelMap {
  listen: string;
  target: string;
}

/** GET /api/tunnel/status：调用者自己的隧道状态。 */
export interface TunnelStatus {
 transparent?: boolean;
 client_transparent?: boolean;
 /** 客户端能把 self.abox-link 拨到它自己的回环地址 */
 client_self_target?: boolean;
 network_error?: string;
 rules?: string[];
 workspaces?: {session: string; name: string; ready: boolean; error?: string}[];
  enabled: boolean;
  /** SOCKS5 代理是否在监听 */
  proxy_up: boolean;
  connected: boolean;
  /** enabled 时才有：容器该用的代理地址 */
  proxy?: string;
  /** 接入时间(ms) */
  since?: number;
  /** 客户端来源地址 */
  remote?: string;
  maps: TunnelMap[];
  /** 仅管理员可见 */
  online_users?: string[];
}

/** GET /api/tunnel/clients：可下载的 abox-link 客户端。 */
export interface TunnelClient {
  name: string;
  size: number;
}

/** POST /api/tunnel/pair：一次性配对码。 */
export interface TunnelPair {
  code: string;
  /** 有效期秒数 */
  expires_in: number;
}

/* ---------------- 对话线程 ---------------- */

/** server.threadMeta：一条对话线程的元数据。 */
export interface Thread {
  id: string;
  /** 模型总结的标题，没有则回退到首条用户消息（截断） */
  title: string;
  ts: string;
  updated: string;
  turns: number;
  /** 是否记录了可续聊的 provider 会话 id */
  resumable: boolean;
  /** 续聊所用 CLI 会话记录的字节数（与 Claude Code /resume 同口径）；Codex 或找不到记录时没有 */
  size?: number;
}

/** GET /api/sessions/{id}/history 的一条落盘记录。 */
export interface ChatTurnMetadata {
  id: string;
  model: string;
  effort: string;
  control: string;
  unsupported?: boolean;
  budget_tokens?: number;
}

export interface ChatTurnCost {
  turn_id: string;
  cost_micro_usd: number;
  source: "provider" | "table" | "mixed" | "unpriced" | "unknown";
  partial?: boolean;
}

export interface HistoryEntry extends APIProblem {
  turn?: ChatTurnMetadata;
  ts: string;
  /** "user" | "turn_context"(页从超长回合中段开始) | "event" | "status" | "question" | "steer" | "chat_session" | "title" | "delegation" | "divider"(旧) */
  kind: string;
  text?: string;
  /** delegation 条目里是 DelegationView，question 是 QuestionView，steer 是 SteerView，其余是 Agent 事件 */
  event?: AgentEvent;
  state?: string;
  error?: string;
  /** status：本地斜杠命令的回合（CLI 未请求模型），不计入起标题 */
  local?: boolean;
  /** 回合最终 status（idle / error / interrupted）：从开始到结束的墙钟耗时 */
  duration_ms?: number;
}

/** GET /api/sessions/{id}/history */
/** GET /api/sessions/{id}/history: the newest page of the active thread, or
 * with ?thread=&before= the page ending at that cursor (thread_id set, no
 * thread/active_thread). Pages hold whole turns unless one turn is too large. */
export interface History {
  active_thread?:string;
  entries: HistoryEntry[];
  thread?: Thread | null;
  thread_id?: string;
  costs?: Record<string, ChatTurnCost>;
  /** cursor of the first returned entry; older servers omit it */
  start?: number;
  has_more?: boolean;
  /** ?after= pages: cursor just past the last returned entry, and whether more follows */
  end?: number;
  has_newer?: boolean;
}

/** GET /api/sessions/{id}/outline: every user message of a thread with an
 * excerpt of its answer, for the navigation rail beside the conversation. */
export interface ThreadOutline {
  thread_id: string;
  items: OutlineItem[];
}
export interface OutlineItem {
  /** history cursor of the message (?thread=&from=) */
  line: number;
  /** the message's timestamp; matches the rendered .user-turn's data-ts */
  ts: string;
  text: string;
  /** the turn's answer so far (final result, else the last assistant text) */
  answer?: string;
}

/** GET /api/sessions/{id}/chat/threads */
export interface ThreadList {
  threads: Thread[];
  /** 当前激活线程的 id */
  active: string;
}

/** POST /api/sessions/{id}/chat/threads：created=false 表示当前已是空的新对话 */
export interface ThreadCreated {
  id: string;
  created: boolean;
}

/** POST …/threads/{tid}/activate：resumable=false 表示挖不出可续聊的 provider 会话 id */
export interface ThreadActivated {
  id: string;
  resumable: boolean;
}

/** PATCH …/threads/{tid} */
export interface ThreadRenamed {
  id: string;
  title: string;
}

/* ---------------- Agent 事件 ----------------
 * agent_event 的 event 体是 provider 原样透传的 JSON：Claude 的 stream-json
 * 事件、Codex 的 app-server item 事件，两家结构不同且各自还有新旧版本。这里
 * 只声明渲染管线真正读到的字段，全部可选 —— 拿不到就走兜底分支，与原来的
 * `ev && ev.type === ...` 防御式写法一致。 */

/** GET /sessions/{id}/chat/tasks 的一项：Claude Code 的任务文件（server/chat_tasks.go） */
export interface ChatTask {
  id: string;
  subject: string;
  active_form?: string;
  /** pending / in_progress / completed */
  status: string;
  /** 还没做完、挡着这一项的任务编号 */
  blocked_by?: string[];
}

export interface ChatTasksView {
  tasks: ChatTask[];
  truncated?: boolean;
}

export interface ContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: unknown;
  content?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
  [key: string]: unknown;
}

/** Claude 的 rate_limit_event 载荷：额度用量与重置时间。 */
export interface RateLimitInfo {
  /** "allowed" | "allowed_warning" | "rejected"，其余状态原样展示 */
  status?: string;
  /** five_hour / seven_day / seven_day_opus / … */
  rateLimitType?: string;
  /** 0–1 的已用比例 */
  utilization?: number;
  /** 重置时刻，Unix 秒 */
  resetsAt?: number;
  isUsingOverage?: boolean;
}

/** Codex item.completed 里 file_change 的一处改动 */
export interface FileChange {
  path: string;
}

export interface AgentEvent {
  type?: string;
  subtype?: string;
  /* Claude：assistant / user 事件的消息体。
   * 注意 Codex 旧版的 error 事件把一句错误文案直接塞在 message 上（字符串），
   * 渲染那处只做字符串拼接，故这里按主要用法声明成对象，不为那一处拆联合。 */
  message?: {
    role?: string;
    content?: ContentBlock[] | string;
    model?: string;
    [key: string]: unknown;
  };
  /** Claude：--include-partial-messages 的增量事件体 */
  event?: StreamEvent;
  /** Claude：rate_limit_event */
  rate_limit_info?: RateLimitInfo;
  /** Claude：prompt_suggestion 事件里预测的下一句输入 */
  suggestion?: string;
  /** Claude：子 Agent 自己的消息与工具调用，指向发起它的 Agent 工具调用 */
  parent_tool_use_id?: string | null;
  /** Claude：user 事件里工具结果的结构化版本（Bash 的 stdout/stderr、Edit 的 structuredPatch…），
   * 出错时是一句字符串（features/chat/claude-tools.ts） */
  tool_use_result?: unknown;
  /** Claude：result 事件的耗时与计费 */
  duration_ms?: number;
  total_cost_usd?: number;
  result?: string;
  is_error?: boolean;
  /** Codex：新版 app-server 的条目 */
  item?: {
    type?: string;
    text?: string;
    command?: string;
    query?: string;
    changes?: FileChange[];
    [key: string]: unknown;
  };
  /** Codex：旧版 exec --json 的消息体（command 可能是数组或字符串） */
  msg?: {
    type?: string;
    message?: string;
    text?: string;
    command?: string[] | string;
    [key: string]: unknown;
  };
  /** Codex：turn.completed 的 token 统计 */
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    [key: string]: unknown;
  };
  /** Codex：turn.failed 的错误体 */
  error?: { message?: string; [key: string]: unknown };
  /** Claude：后台任务的 system 事件（background_tasks_changed 带当前全部，
   * task_started / task_updated / task_notification 带单个 task_id） */
  tasks?: BackgroundTask[];
  task_id?: string;
  description?: string;
  is_backgrounded?: boolean;
  status?: string;
  summary?: string;
  patch?: { status?: string; [key: string]: unknown };
  [key: string]: unknown;
}

/** Claude：/context 本地回答附带的结构化结果（assistant 事件的 context_usage），
 * 由 CLI 估算，只用于展示（features/chat/context-card.ts） */
export interface ContextUsage {
  model?: string;
  total_tokens?: number;
  raw_max_tokens?: number;
  percentage?: number;
  /** kind：used | deferred（按需加载，不占窗口）| buffer（自动压缩预留）| free */
  categories?: { name?: string; tokens?: number; kind?: string }[];
  mcp_tools?: { name?: string; server_name?: string; tokens?: number }[];
  memory_files?: { path?: string; type?: string; tokens?: number }[];
  skills?: { name?: string; source?: string; tokens?: number }[];
  agents?: { name?: string; agentType?: string; agent_type?: string; source?: string; tokens?: number }[];
  over_limit?: { tokens_over?: number; kind?: string };
}

/** Claude：/usage 本地回答附带的结构化结果（assistant 事件的 usage_report，CLI 标为实验字段），
 * 套餐各额度窗口原样照服务端给的顺序与严重程度（features/chat/usage-card.ts） */
export interface UsageLimit {
  /** session | weekly_all | weekly_scoped …，按它分类，不按文案 */
  kind?: string;
  group?: string;
  /** 0–100 */
  percent?: number;
  resets_at?: string | null;
  scope?: { model?: { display_name?: string } | null; surface?: { display_name?: string } | null } | null;
  /** normal | warning | critical */
  severity?: string;
  is_active?: boolean;
}
export interface UsageReport {
  /** 这一次 CLI 进程的累计；网页每轮另起进程，不显示 */
  session?: Record<string, unknown>;
  rate_limits?: {
    limits?: UsageLimit[] | null;
    /** 金额是 currency 的最小单位（美元即美分），utilization 为 0–100 */
    extra_usage?: { is_enabled?: boolean; monthly_limit?: number | null; used_credits?: number | null; utilization?: number | null; currency?: string | null } | null;
  } | null;
}

/** GET /api/sessions/{id}/commands：容器里 Claude Code 的斜杠命令（internal/server/slash_commands.go） */
export interface SlashCommand {
  name: string;
  description?: string;
  argument_hint?: string;
  aliases?: string[];
  builtin?: boolean;
}
export interface SlashCommandsView {
  /** available | stopped（容器未运行）| unavailable（Codex 或 CLI 不支持） */
  state: string;
  commands: SlashCommand[];
}

/** GET /sessions/{id}/files/search：「@」引用文件的候选（server/file_mentions.go） */
export interface FileMention {
  /** 相对工作区（/workspace）的路径，斜杠分隔，文件夹不带结尾斜杠 */
  path: string;
  dir?: boolean;
}
export interface FileMentionsView {
  files: FileMention[];
  /** 工作区太大，只索引了靠上的部分 */
  truncated?: boolean;
}

/** Claude：仍在后台运行的任务（Bash run_in_background 等） */
export interface BackgroundTask {
  task_id?: string;
  description?: string;
  task_type?: string;
}

/** liveNode 产出的流式临时节点：body 由打字机填充，el 是插入对话流的外层。 */
export interface LiveNode {
  el: HTMLElement;
  body: HTMLElement;
}

/** Claude 的流式增量事件（content_block_start/delta/stop、message_start…）。 */
export interface StreamEvent {
  type?: string;
  content_block?: { type?: string; [key: string]: unknown };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/* ---------------- WebSocket 报文 ---------------- */

// Versioned wire types are generated from contracts/chat-errors-v1.schema.json.
import type { APIProblem, ChatRequestReceipt } from "./contracts/v1.js";
export type { APIProblem, ChatRequestInput, ChatRequestReceipt, ChatRequestResponse, ChatRequestList } from "./contracts/v1.js";

/** 对话通道服务端 → 前端。type 决定其余字段，用可选字段而非联合类型，
 *  与 handleChatMsg 的 switch 写法直接对应。 */
export interface ChatMessage extends APIProblem {
  version?: number;
  receipt?: ChatRequestReceipt;
  cost?: ChatTurnCost;
  /** turn_cost：回合还在进行，cost 是已结算请求的累计，收尾时还会再推一次最终金额。 */
  running?: boolean;
  ts?: string;
  turn?: ChatTurnMetadata;
  /** 参数校验失败，回合未提交；可由用户修改后重试。 */
  retry_text?: string;
  /** status（连接时下发）：1 = 服务端会用 pong 应答页面的 ping，页面据此探活 */
  heartbeat?: number;
  /** status running（连接时下发）：本回合已进行的毫秒数，页面据此续上计时 */
  elapsed_ms?: number;
  /** quota_pause：空间因 5 小时额度暂停时的状态，null 表示没有暂停 */
  pause?: QuotaPause | null;
  /** status running：回合在 CLI 开跑前等什么——"starting" 是在启动工作空间，"" 是等完了 */
  phase?: string;
  /** 回合最终 status：本回合总耗时 */
  duration_ms?: number;
  type: string;
  /** user_message / agent_raw 的文本 */
  text?: string;
  /** agent_event 的事件体 */
  event?: AgentEvent;
  /** thread / thread_title 的线程 id */
  id?: string;
  /** thread_title 的标题 */
  title?: string;
  /** status 的状态："running" | "idle" | "error" */
  state?: string;
  /** status / error 的错误文案 */
  error?: string;
  /** delegation：一次委派的最新状态 */
  delegation?: DelegationView;
  /** delegation_event：跑腿模型的一条完整记录 */
  entry?: HistoryEntry;
  /** 事件所属的对话线程（同一空间的几个对话可以同时运行）；没有就是空间级事件 */
  thread?: string;
  /** 连接时的 status：各个正在运行的对话已进行多久、在等什么 */
  threads?: Record<string, { elapsed_ms?: number; phase?: string }>;
  /** status / chat_limit：空间同时运行的对话上限（系统设置 max_parallel_chats） */
  max_parallel?: number;
}

export interface ResourceLimits { max_running: number; max_running_per_user: number; min_free_bytes: number; }

/** User-owned HTTPS Git credential metadata. Secret never leaves the server. */
export interface GitConnection {
  id:string; owner:string; managed?:boolean; label:string; provider:"github"|"gitlab"|"generic";
  base_url:string; oauth_app_id?:string; auth_type:"pat"|"oauth"|"ssh"; network?:GitNetworkPolicy; public_key?:string; host_fingerprint?:string; username:string; read_only:boolean; enabled:boolean;
  revision:number; created_at:string; updated_at:string;
}
export interface GitBinding {
  session_id:string; repo:string; remote:string; url:string; connection_id:string; revision:number;
}
export interface GitPushPreview {
  repo:string; remote:string; url:string; connection:string; ref:string;
  expected_head:string; expected_remote_head:string; commits:string; new_branch:boolean;
}

export interface GitOperation {
 id:number; started_at:string; finished_at:string; actor:string; session_id:string;
 repo:string; connection_id:string; operation:string; target:string; result:string;
}
export interface GitLiveOperation {
 request_id:string; id:number; operation:string; session_id:string; started_at:string;
 elapsed_ms:number; phase:string; received_bytes:number; sent_bytes:number; cancel_requested:boolean;
 /** Git --progress 里最近一次的阶段（白名单键）与 Git 自己的计数；旧服务端没有这几项 */
 stage?:string; stage_percent?:number; stage_done?:number; stage_total?:number;
}
export interface GitOperationPage {rows:GitOperation[]; active:GitLiveOperation[]; next_before:number;}
/** 带 X-Git-Async: 1 的 Git 操作立即返回的回执（gitOperation 后台执行） */
export interface GitAsyncStart {request_id:string; async:true;}
/** GET /git/operations/{id}：执行中带实时进度；结束后带原处理器的状态码与 JSON 响应体 */
export interface GitOperationResult {state:"running"|"done"; operation:GitLiveOperation; status?:number; response?:unknown;}

export interface GitNetworkPolicy {route?:""|"direct"|"tunnel";ca_pem?:string;}
export interface GitOAuthApp {network?:GitNetworkPolicy;id:string;label:string;provider:"github"|"gitlab";base_url:string;enabled:boolean;client_id?:string;redirect_url?:string;revision?:number;}

export interface GitBranch {name:string;head:string;upstream:string;current:boolean;remote:boolean;}
export interface GitBranches {branches:GitBranch[];state:{branch:string;head:string;detached:boolean;unborn:boolean};dirty:boolean;truncated:boolean;}

export interface GitReview {number:number;title:string;url:string;source:string;target:string;state:string;draft:boolean;}
export interface GitReviewPage {provider:string;project:string;connection_id:string;read_only:boolean;rows:GitReview[];has_more:boolean;page:number;default_branch:string;source_branch:string;head:string;}
export interface GitReviewPreview {provider:string;project:string;connection_id:string;source:{name:string;sha:string;protected:boolean};target:{name:string;sha:string;protected:boolean};title:string;body:string;draft:boolean;existing:GitReview[];}

/** dockerx.BrowserInfo: private desktop status, no network credentials. */
export interface BrowserInfo {
 available: boolean;
 running: boolean;
 browser?: string;
 proxy: boolean;
}

/** MCP canonical definition; env/header values use a keep-secret marker on GET. */
export interface MCPDefinition {
 type: "stdio" | "http";
 command?: string; args?: string[]; env?: Record<string, string>;
 url?: string; headers?: Record<string, string>;
}
export interface MCPEntry { config: MCPDefinition; disabled?: boolean; }
export interface MCPItem extends MCPEntry {
 name: string; source: "user" | "session" | "native";
 status: "configured" | "pending" | "pending_delete" | "applied" | "conflict" | "unmanaged" | "disabled";
 native_revision?: string; native?: MCPDefinition;
}
export interface MCPView { revision: number; user_revision: number; items: MCPItem[]; project_names: string[]; external?: {name: string; source: "local" | "plugin"}[]; }
export interface MCPCheck { status: string; tools?: {name: string; description: string}[]; truncated?: boolean; checked_at: string; }

export interface DiagnosticCheck {
  id: string;
  state: "passed" | "failed" | "not_checked";
  code: string;
  message: string;
  hint: string;
}
export interface DiagnosticReport {
  version: 1;
  scope: "instance" | "session" | "configuration";
  checked_at: number;
  operation_id?: string;
  checks: DiagnosticCheck[];
}
export interface BrowserDiagnosticCheck extends DiagnosticCheck {
  source: "browser";
  checked_at: number;
  operation_id: string;
}

/** Read-only first-use snapshot; account presence does not verify a provider. */
export interface OnboardingSnapshot {
  version: 1;
  can_configure: boolean;
  can_create: boolean;
  has_workspaces: boolean;
  accounts: {id:string; type:string; label:string; credentials_present:boolean; default_model?:string}[];
  default_models: Record<string,string>;
  container_resources: CreationResources;
}

/** Configured limits for new containers; existing containers retain their limits. */
export interface CreationResources {cpus:number;memory_mb:number;pids_limit:number;}

export interface WorkspaceCreateSpec {
 name:string;agent:string;account_id:string;git_connection_id:string;
 source:"empty"|"upload"|"git";directory:string;
}
export interface WorkspaceImport {
 attempt_id:string;kind:"upload"|"git";directory:string;
 state:"running"|"succeeded"|"failed"|"uncertain"|"reviewed";
 result:{directory?:string;files?:number;warning?:string};created_at:string;
}
export interface WorkspaceCreation {
 request_id:string;request:WorkspaceCreateSpec;session:Session;
 git_connection_id:string;state:"reserved"|"ready"|"complete"|"abandoned";
 workspace_exists:boolean;busy:boolean;imports:WorkspaceImport[];created_at:string;
 container_resources:CreationResources;
}
export interface WorkspaceCreationIndex {version:1;actor_key:string;creations:WorkspaceCreation[];}

/* ---------------- 界面主题（server/themes.go、internal/theme） ---------------- */

/** theme.Manifest：导入 / 导出文件的形状，也是服务端保存的清单。 */
export interface ThemeManifest {
  agentbox_theme: number;
  id: string;
  name: string;
  /** 底子的内置风格（data-skin），提供形状与专属特效 */
  base: string;
  author?: string;
  description?: string;
  /** 两种明暗都生效的令牌；dark / light 里的同名令牌覆盖它 */
  common?: Record<string, string>;
  dark?: Record<string, string>;
  light?: Record<string, string>;
}
/** server.themeView */
export interface ThemeView {
  scope: "site" | "user";
  manifest: ThemeManifest;
  updated_at: number;
}
/** theme.Token：可改写令牌的白名单 */
export interface ThemeToken { name: string; kind: string; }
/** GET /api/themes */
export interface ThemesResponse {
  format: number;
  bases: string[];
  tokens: ThemeToken[];
  site: ThemeView[];
  user: ThemeView[];
  can_manage_site: boolean;
  limits: { site: number; user: number; bytes: number };
}
/** 写接口失败时的 theme_error（theme.ValidationError） */
export interface ThemeProblem { code: string; token?: string; section?: string; }

/** termrecord.Event：终端记录里的一件事。at 是它在 transcript 里的字节位置 */
export interface RecordEvent {
  at: number;
  n?: number;
  kind: "user" | "text" | "tool" | "result" | "stop" | "turn" | "compact";
  ts?: number;
  id?: string;
  name?: string;
  text?: string;
  detail?: string;
  /** 只有 AskUserQuestion / TodoWrite 带完整输入 */
  input?: unknown;
  bad?: boolean;
  /** Claude 忙的时候插进来的话，属于同一轮 */
  queued?: boolean;
  ms?: number;
}
/** AskUserQuestion 里的一个问题 */
export interface RecordQuestion { question: string; multiSelect?: boolean; options: { label: string; description?: string }[]; }
/** termrecord.Page：GET …/term-record/{conversation}/older */
export interface RecordPage { events: RecordEvent[]; from: number; next: number; }
/** server.recordTerminal：终端里的 Claude 在哪个对话、什么状态（busy / idle / waiting；shell = 它空着，但有命令在后台跑） */
export interface RecordTerminal { conversation: string; status: string; waiting?: string; since?: number; }
/** server.recordAgent */
export interface RecordAgent { id: string; tool: string; name: string; state?: "done" | "stopped"; doing?: string; call?: string; ts?: number; }
/** server.recordMessage：GET …/term-record/stream 推来的一帧，只带变了的部分 */
export interface RecordMessage {
  type: "log" | "state" | "agents" | "tasks";
  conversation?: string;
  reset?: boolean;
  from?: number;
  next?: number;
  events?: RecordEvent[];
  terminals?: Record<string, RecordTerminal>;
  now?: number;
  agents?: RecordAgent[];
  tasks?: ChatTask[];
}
