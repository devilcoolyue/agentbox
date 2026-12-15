# AGENTS.md

给代码助手/维护者的项目说明。用户向的部署与功能文档见 `README.md`（英文）和 `README_CN.md`（中文）；这里记录实际代码结构、开发命令和容易踩坑的约定。

## 项目是什么

`agentbox` 是一个 Go 单二进制服务端：在 Linux 服务器上通过 Docker 为每个浏览器会话拉起一个容器，容器里运行 Claude Code / Codex CLI。浏览器通过 HTTP/WebSocket 使用对话、终端、文件、共享目录、账号池和内网反向隧道。

主要入口：

- `cmd/agentbox`：服务端。加载 `config.json`，对 `data_dir` 加 flock，初始化 store/docker/server 后监听 HTTP。
- `cmd/abox-link`：用户本机反向隧道客户端。无参数时开本机控制台 `127.0.0.1:7801`；带 `--server` 时走命令行无头模式。
- `cmd/abox-loop-guard`：独立模型 SSE 循环保护网关（开发预览），固定上游、无 Docker/数据库依赖；检测核心在 `pkg/loopguard`，文档见 `docs/loop-guard.md`。只中断当前流，不自动续跑或伪造成功；生产接入仍需明确授权。

运行环境：服务端依赖 Docker daemon；生产部署目标是 Linux + systemd。macOS 上可以 `go build`/`go test`，但不能完整验证容器链路。

## 仓库地图

| 路径 | 作用 |
|---|---|
| `cmd/agentbox/main.go` | 服务端入口与信号；`internal/app` 管理数据锁、启动与依赖清理。 |
| `cmd/abox-link/main.go` | 隧道客户端入口；面板模式与 `--server` 无头模式分流。 |
| `pkg/loopguard` | 短句复读检测（`Detector`/`Monitor`/`Cooldown`）与独立网关 `Gateway`；回归入口 `race.loop-guard`，只有合成协议/离线文本验证，不代表真实 harness 验收。 |
| `pkg/modelgw` | 模型 SSE 网关核心：转发、四协议增量解码、中断错误写法、请求指纹、独占连接传输；独立 abox-loop-guard 与服务端模型网关共用。 |
| `pkg/extspi` | 扩展 SPI：消息类型、`Handler`/`Host` 接口、NDJSON JSON-RPC 传输与 `Pipe` 一致性测试；第三方 Go 扩展也用它。 |
| `internal/extension` | 扩展宿主：清单与配置 schema 校验、builtin 注册（`builtin/`）、实例生命周期与失效策略、钩子分发；设计见 `docs/architecture/extensions-spi.md`。模型钩子依赖的网关在 `internal/server/modelgateway.go`，不属于宿主。 |
| `internal/app` | 启动编排、数据目录独占锁与依赖收尾。 |
| `internal/workspace` | 会话创建/启停/删除、模板与凭证播种、活动引用与空闲回收。 |
| `internal/credentials` | 账号凭证读取/保存、轮换同步、续期与账号级可取消锁。 |
| `internal/config` | 配置 schema、校验、运行时修改与原子写回。所有设置变更必须经 `Config.mutate`/`ApplySettings`/账号方法。 |
| `internal/server` | HTTP API、鉴权、用户/账号/设置、会话、文件、聊天 WS、终端 WS、隧道、账号出口代理（`proxy*.go`）、监控、空闲回收、凭证同步、Git 变更审查（`git.go`）、用量计量与额度（`usage.go`/`quota.go`/`usagelog.go`）。 |
| `internal/chat` | Service 编排聊天回合、历史/用量/回执收尾；Executor 管理 CLI 传输与中断，server 保留准入及 Runtime 适配。 |
| `internal/protocol` | M1/M3 的版本化错误/聊天封装，与 contracts/ schema 和生成 TS 类型共同校验。 |
| `internal/usage` | 回合用量归一化、定价快照、结算编排及 Claude/Codex 终端扫描。 |
| `internal/store` | SQLite(`data/state.db`)：sessions/users/tokens/usage_events/quotas/credit_ledger；首次打开会导入旧版 `state.json`。 |
| `internal/backup` | 版本化 tar.gz 备份、SQLite 在线快照、清单/哈希验证、恢复到新目录；CLI 在 cmd/agentbox/backup.go。 |
| `internal/safefs` | 基于 os.Root 的受限目录句柄、普通文件读取、原子写入及跨目录不覆盖重命名；详见 docs/architecture/filesystem-boundaries.md。 |
| `internal/gitx` | 网页 Git 的容器执行策略：argv、环境隔离、超时与窄执行接口；禁止宿主机 Git 降级。 |
| `internal/dockerx` | Docker Engine API 封装：容器生命周期、exec PTY/stream、stats、镜像/挂载检查。 |
| `internal/agent` | Claude/Codex 适配层：headless 命令、标题生成、凭证播种、Claude HUD、Codex app-server 协议。 |
| `internal/archivex` | 上传压缩包解压（防 zip-slip/符号链接/解压炸弹）与工作区 zip 下载。 |
| `internal/theme` | 自定义界面主题清单：令牌白名单、安全取值语法校验、全站/个人主题文件存储。 |
| `internal/iconset` | 全站图标覆盖（`data/icons.json`）：位置 ID → Tabler/Lucide 图标引用，按随二进制分发的图标库校验并取出形状。 |
| `internal/tunnel` | yamux 隧道协议、白名单、端口映射。 |
| `internal/linkapp` | abox-link 客户端实现：配置、面板、守护/自启、重连监督器；`static/` 是面板前端，随 `cmd/abox-link` 独立 `go:embed`。 |
| `internal/web` | 嵌入前端静态资源（`static/js` 是 TS 编译产物）；`AGENTBOX_WEB_DIR` 可改为磁盘热加载。 |
| `web/src` | 主控制台前端 TypeScript 源码，`npm run build` 编译到 `internal/web/static/js`。 |
| `images/agent` | 会话容器镜像 Dockerfile；内置 Claude Code、Codex CLI、tmux、claude-hud。 |
| `scripts` | 镜像构建/自动升级、abox-link 交叉编译、域名与账号登录辅助脚本。 |
| `deploy` | systemd 单元（服务、镜像更新、数据备份）、logrotate、安装/发布脚本、生产参数模板。 |

## 验证入口与证据

- `python3 scripts/verify.py list` 是测试命令目录；`run quick` 执行网页、Go 与本地策略，`run browser/desktop-unit/docker-core/release` 按需选择。资源及当前能力见 `docs/verification.md`、`docs/capabilities.md`。
- 入口保留每步命令、耗时、退出码、Go skip 和工作树前后摘要；缺条件必须 blocked/failed，不能算通过。报告输出在 gitignored 的 `output/verification/`，已有目录不覆盖；这类日志不是用户脱敏诊断。
- Linux Go 组先普通用户执行真实 chown 拒绝，再仅用 sudo 执行完整 server 测试；不要去掉闸门或放宽生产 chown。macOS 对 Linux 专属项只能标 not_applicable。
- 新增 test-* 脚本须在 `scripts/verification_catalog.py` 登记入口、父场景或外部资源条件。默认组清除继承的 live/helper/部分测试开关，付费模型与原生安装继续显式独立验收。
- 网页产物检查比较完整源/产物集合与重新构建字节，允许开发工作树本来有合法未提交修改；不忽略新生成或遗留 JS。CI 与本地使用同一入口，保留失败报告。

## 常用命令

```bash
# 基础校验
go build ./...
go test ./...
npm run check          # 前端类型检查（tsc --noEmit）

# 前端：改了 web/src/*.ts 必须重新构建，产物要一起提交
npm ci                 # 首次或依赖变动时
npm run build          # web/src/*.ts -> internal/web/static/js/*.js

# 构建两个二进制
go build -o agentbox ./cmd/agentbox
go build -o abox-link ./cmd/abox-link

# 构建会话容器镜像
./scripts/build-image.sh

# 交叉编译 abox-link 到 data/abox-link/ 供 Web UI 下载
# 注意：客户端依赖较新服务端接口，通常先 deploy 服务端再跑这个
./scripts/build-clients.sh

# 检查 npm 上 Claude Code / Codex 新版并重建镜像
./scripts/auto-update-image.sh

# 本地试跑（先 cp config.example.json config.json 并改 auth_token/accounts）
./agentbox -config config.json

# 前端热改：不嵌入，直接吃磁盘文件（配合 npm run watch 自动重新编译 TS）
AGENTBOX_WEB_DIR=internal/web/static ./agentbox -config config.json
npm run watch          # 另开一个终端；改完 .ts 刷新浏览器即可

# 生产部署/日常发布（Linux，需要 root）
sudo ./deploy/install.sh
sudo ./deploy/deploy.sh
```

特殊测试：

```bash
# 默认跳过；真实调用本机 codex app-server，消耗少量额度
CODEX_LIVE_TEST=1 go test -run TestRunCodexTurnLive ./internal/agent/
```

Linux 的服务端同步写入必须能设置容器属主 `1000:1000`；普通用户不能直接运行完整
`internal/server` 写入测试。CI 保持普通用户构建及其他包测试，先用
`AGENTBOX_CHOWN_DENIAL_TEST=1` 定向执行 `TestSyncMutationLinuxChownDeniedPreservesTarget`
验证真实 EPERM 与文件保留，再用 `go test -exec 'sudo -n --' ./internal/server` 执行完整服务端测试。
不要为通过测试放宽生产 Linux 的 Chown 校验；该拒绝回归在 root 全量测试中明确跳过。

## 生产环境发布

生产机的具体地址、目录、域名等敏感信息不写进版本库，集中放在
`deploy/production.env`（已 gitignore，模板见 `deploy/production.env.example`）。
执行下面任何命令前先加载它：

```bash
source deploy/production.env   # 提供 PROD_SSH / PROD_DIR / PROD_LISTEN / PROD_DOMAIN / PROD_URL
```

| 变量 | 含义 |
|---|---|
| `PROD_SSH` | 生产机 SSH 目标（已配置免密登录，自动化时加 `-o BatchMode=yes`） |
| `PROD_DIR` | 生产机上的仓库目录 |
| `PROD_LISTEN` | 服务监听地址（如 `127.0.0.1:8180`） |
| `PROD_URL` | 公网访问地址 |

systemd 服务名固定为 `agentbox.service`。

发布前用 `systemctl show agentbox -p WorkingDirectory -p ExecStart` 核对实际布局。下文 `deploy.sh` 仅适用于服务直接运行在源码仓库内的旧布局；若启动路径是 `/opt/agentbox/current/agentbox`，使用独立发布目录与 `deploy/release.py` 的暂存、激活流程（见 `docs/architecture/deployment-layout.md`），不要为了适配源码目录重写现有 systemd 单元。

只有用户明确要求部署到生产时才执行以下操作。发布会重启服务并短暂断开现有
HTTP/WebSocket 连接，不是滚动发布。

### 发布前检查

本地先确认改动范围并跑完整校验：

```bash
git status --short --branch
go build ./...
go test ./...
```

然后确认远端服务与仓库状态。远端可能有用户留下的未跟踪文件；保留它们，不要
使用 `git clean`、`git reset --hard` 或 `rsync --delete`：

```bash
ssh -o BatchMode=yes "$PROD_SSH" 'systemctl is-active agentbox'
ssh -o BatchMode=yes "$PROD_SSH" "git -C $PROD_DIR status --short --branch"
```

### 已提交代码发布

代码已提交并推送到 `origin/main` 时，在生产仓库仅快进拉取，再运行部署脚本：

```bash
ssh -o BatchMode=yes "$PROD_SSH" "git -C $PROD_DIR pull --ff-only origin main"
ssh -o BatchMode=yes "$PROD_SSH" "$PROD_DIR/deploy/deploy.sh"
```

如果远端有已跟踪文件改动，先判断来源；不要擅自覆盖或回退。冲突时停止发布并向
用户说明。

### 本地未提交改动发布

用户要求直接预览尚未提交的本地改动时，只用 `rsync -R` 定向同步本次改动涉及的
源码文件，保持仓库相对路径。不要同步整个仓库，也不要覆盖 `config.json`、
`accounts/`、`data/` 或远端未跟踪文件。例如：

```bash
rsync -azR \
  internal/web/static/index.html \
  internal/web/static/css/shell.css \
  internal/web/static/js/theme.js \
  "$PROD_SSH:$PROD_DIR/"

# 注意：同步的是 npm run build 的产物 internal/web/static/js/*.js，
# 不是 web/src/*.ts —— 生产机没有 node，不会自己编译。先在本地构建好。

ssh -o BatchMode=yes "$PROD_SSH" "git -C $PROD_DIR diff --check"
ssh -o BatchMode=yes "$PROD_SSH" "$PROD_DIR/deploy/deploy.sh"
```

文件列表必须按实际改动调整。`deploy.sh` 会在生产机用当地 Go 工具链重新构建，
备份最近的旧二进制、原子替换、重启服务，并检查 systemd 与监听端口。日常发布
不要重复运行 `install.sh`；只有首次安装、systemd 单元缺失或仓库目录变更时才运行。

### 发布后验证

部署脚本成功后仍要检查服务状态、最近日志、本机监听和公网入口：

```bash
ssh -o BatchMode=yes "$PROD_SSH" 'systemctl is-active agentbox'
ssh -o BatchMode=yes "$PROD_SSH" "curl -sS -o /dev/null -w '%{http_code}\n' http://$PROD_LISTEN/"
ssh -o BatchMode=yes "$PROD_SSH" 'journalctl -u agentbox --since "5 minutes ago" --no-pager -n 30'
curl -sS -o /dev/null -w '%{http_code}\n' --connect-timeout 10 --max-time 20 "$PROD_URL"
```

四项均正常的最低标准是：systemd 返回 `active`、内外网 HTTP 都返回 `200`，且
最近日志没有启动失败。前端静态资源嵌入二进制，部署重启后会生成新的内容哈希；
生产机只跑 `go build`，不会编译 TypeScript——前端改动必须在本地 `npm run build`
并把 `internal/web/static/js/` 的产物一并提交，否则部署出去的还是旧脚本。

## 核心链路

### 会话生命周期

- 创建：`POST /api/sessions` 在 `data/users/<user>/sessions/<id>/` 下创建 `workspace` 与 `home`，并 `chown` 到容器用户 `1000:1000`。
- 启动：`startSession` 是幂等路径，REST 启动、聊天 WS、终端 WS 都会走它。流程：同步账号池 OAuth 轮换凭证 → `agent.SeedHomeTemplate` 铺 home 模板 → `agent.SeedCredentials` 播种 home → 可选播种内网提示 → 确保用户共享目录 → `dockerx.EnsureRunning` 复用/重建容器 → 更新 SQLite。
- home 模板：会话 home 每次都是全新空目录，skill / 用户级 MCP / rc 文件本来每开一个会话就得重装一遍，模板就是补这个。两层，后者盖前者：服务器级 `data/home-template/`（全体用户）、用户级 `data/users/<user>/home-template/`（该用户所有会话，「技能」页签写的就是它）。**两层先合并再落盘**，否则用户层里较旧的文件会输给服务器层。合并结果与会话副本之间逐文件按 mtime「谁新用谁」（同 credsync 的收敛规则）：容器里改过的留着，模板更新的推下去；符号链接原样重建、不跟随，可以把大块内容指向 `/shared`。必须排在 `SeedCredentials` 之前，模板里万一混进凭证文件也压不过账号池。模板失败只记日志，不挡会话启动。隧道开启时最底下还有一层内置模板（`internal/agent/builtin/`，`workspace.templateDirs`）：改动其中任何文件都要调大 `agent.BuiltinTemplateTime` 并按 `TestBuiltinTemplateDigest` 的提示更新摘要，否则已有空间收不到新版本。`abox-remote` 的回归是 `policy.abox-remote`（本地 sh 代替 SSH；有 pwsh 时同时测 PowerShell 运行时）。
- 官方市场（`internal/server/market.go`）：`anthropics/claude-plugins-official` 浅克隆到 `data/marketplace/repo`（12h 过期，整仓重克隆而非增量；拉不动就沿用旧副本），它既是目录数据源也直接提供一方插件的内容。目录条目的 `source` 有四种写法（仓库内相对路径 / git-subdir / url / github），`parsePluginSource` 归一化，路径与协议都当不可信输入校验。**市场的单位是插件不是技能**：`discoverSkillDirs` 按「显式 skills 声明 → skills/<名字>/ → 插件根就是技能」三级找，一个都没有就回 422 并让用户改用终端装整包。git 抓取由 `marketMu` 串行化，`GIT_TERMINAL_PROMPT=0` 防私有仓库卡在密码提示上。
- 技能页（`internal/server/skills.go` + `web/src/skills.ts`）：管理 `.claude/skills`，范围 `session`（会话 home）与 `template`（用户模板）。列表里的 `source` 靠探测两层模板里有没有同名目录得出，顺序与 SeedHomeTemplate 的分层一致。装／复制统一走 `replaceSkillDir`：整目录替换并把 mtime 戳成当下，保证刚进模板的技能一定比各会话里的旧副本新，下次启动推得下去。技能名同时是目录名，`skillNameRe` 卡死路径穿越。详情接口连整个技能目录的扁平清单（`entries`，含子目录，父在子前，上限 2000 条）一起返回，前端 `buildTree` 拼成左侧文件树；点开单个文件走 `GET …/skills/{name}/file?path=`，路径通过 `s.openDataDir` / `safefs.Root.OpenFile` 固定目录句柄并拒绝符号链接（技能目录在会话 home 里，容器内随手就能造一个指向宿主机文件的链接）。
- **账号 env 绝不烘进容器**（`dockerx.baseContainerEnv`）：容器 `Config.Env` 在 create 那一刻定死，之后只能靠 exec 往上加、减不掉。账号从中转站切回订阅登录时 `clearClaudeRelay` 只改得动 `config.json`，旧容器里那份 `ANTHROPIC_AUTH_TOKEN` 还在，而 claude CLI 认 env 里的 Bearer 令牌优先于 OAuth 凭证——订阅登录形同虚设，CLI 卡在重试里直到被杀（回合报「进程退出码 137」，stderr 只剩一句 connectors are disabled 的告警）。所以账号 env 一律走 `server.execEnv` 每次 exec 注入，加和减都即时生效。`EnsureRunning` 里的 `hasBakedEnv` 负责认出老版本烘过 env 的容器并重建（比键不比值，镜像升级改 `NODE_VERSION` 的值不算脏）。
- 停止/删除：只停/删容器；工作区、home、聊天线程仍在宿主机。`DELETE ?purge=1` 才删除会话目录。
- 重启服务端后：`Server.reconcile` 以 Docker 实际运行状态修正 session status。
- **Claude 刷新令牌只在账号池**（`internal/credentials/refresh.go`、`sync.go`、
  `agent/credential_home.go`）：会话 home 的 `.credentials.json` 只有访问令牌，刷新令牌
  从不进容器，续期全由服务端做。账号池里有 `agent.ServerRefreshMarker`
  （`.agentbox-server-refresh`）即为此模式；服务端第一次续成（或网页 OAuth 登录
  `SaveClaude`）时写入。未标记的账号仍走旧的双向「谁新用谁」收敛，`SyncAll` 里的
  `refreshAhead` 会先按旧规则把会话里可能更新的链收回池子，再强制续一次完成迁移——
  这样升级那一刻 CLI 刚轮换过的链不会丢。
  - 标记后**任何内容都不再从 home 回到池子**：home 是容器可写的，以前用户伪造一份
    带刷新令牌、mtime 在未来的文件就能替换整个共享账号。`publishClaudeLogin` 只按池子
    重写 home 的 `claudeAiOauth`（去掉 `refreshToken`），45 秒内覆盖篡改。
  - **同一文件里的 `mcpOAuth` 属于会话自己**：Linux 上 Claude Code 把 MCP 服务的 OAuth
    令牌也存在 `.credentials.json`。home 副本 = home 自己的其他键 + 池子的登录；池子里的
    其他键（旧版本整份收回时混进来的别人的 MCP 令牌）绝不下发。比较按解码后的登录对象，
    CLI 自己重写文件不会引起来回覆盖。
  - 续期提前量 `serverRefreshLead` 30 分钟：CLI 在剩余不足 5 分钟时就想自己续，home 里
    没有刷新令牌，它只能继续用旧令牌，过期后那一轮报 401。实测 2.1.280/2.1.310：每次请求
    前按 `.credentials.json` 的 mtime 重读，所以重写 home 必须换新 mtime（用当前时间，
    不用池子的 mtime）。同一账号两次主动续期至少隔 10 分钟，失败按 2 分钟起翻倍退避、
    上限 30 分钟。
  - `EnsureClaude`（查额度、模型发现）的三步顺序不变：先收敛、再判断、续完立刻播发；
    写回凭证走「读旧的 → 改字段 → 写回」，`subscriptionType` / `rateLimitTier` /
    `scopes` 必须留着，冲掉会让 Claude Code 把订阅号当成 API 账号。查额度撞上 401 时
    还会强制续一次重打。
  - 回退到不认识标记的旧版本前，先删掉各账号池的标记并 `touch` 池子的
    `.credentials.json`，让旧版把完整凭证重新推进 home；否则 CLI 续不了期，几小时后掉登录。
  - Codex 的 `auth.json` 还是旧的双向同步，刷新令牌仍在 home 里。

关键目录：

```text
data/
  state.db
  keepalive-points.json -> 缓存保活的各槽位最新点，重启后接着保活（server/keepalive_store.go）
  builtin-template/ -> 内置模板层（abox-remote 与其技能，embed 自 internal/agent/builtin/），每次启动重写，不备份
  home-template/   -> 叠加到每个会话 home（skill / MCP / rc 文件）
  users/<user>/
    home-template/ -> 只叠加到该用户的会话，盖住上面那层
    shared/
    sessions/<id>/
      workspace/   -> 容器 /workspace
      home/        -> 容器 /home/agent
      chats/<tid>.jsonl
```

### 账号使用授权

- `config.Account.Access` 缺省兼容全体共享；`mode=all/users/admin`，管理员始终可用。指定用户按用户名匹配，HTTP 编辑校验用户存在。
- `sessionAccount` 按空间属主的当前角色判断；创建/启动/聊天/终端/Git/额度查询都需校验。`execEnv` 返回错误时必须停止执行，不能丢掉账号 env 后继续调用 Docker。
- `syncRotatingCred` 重新读取当前账号授权，撤权空间不得再参与双向凭证同步；保持同步→刷新→立即播发的原顺序。
- 授权名单仅发给管理员；普通用户的账号列表过滤范围，空间计数只含本人。文件/历史/停止/删除仍按空间属主授权。
- 撤权是准入控制，不能撤回已交付凭证或杀死 tmux；终端输入/30 秒心跳复查，关闭码 4004。旧二进制忽略授权字段，不能无条件回退。详见 `docs/accounts-and-models.md`。
- 账号可用模型（`Account.Models` / `DefaultModel`，`config/account_models.go`）非空即限制：`/sessions/{id}/models` 只返回这些模型并标 `restricted`，`chatRuntime.Options` 与 v1 聊天收据拒绝列表外模型；空间保存的模型不在列表时一律用 `Account.ResolveModel` 解析（启动播种、`execEnv` 的 `ANTHROPIC_MODEL`、空间视图），不改库，切换账号时才改写。能力优先级为账号 `model_reasoning` → 账号模型 → 全局模型。`POST /accounts/{id}/models/discover` 只读，走账号出口；Codex 订阅读 CLI 自用的 ChatGPT 模型目录且不续期令牌（刷新链归 CLI），Claude 订阅先续期再用 OAuth 令牌读 `/v1/models`。Claude 来源解析 `capabilities.effort`（原生档位）/ `thinking.types.enabled`（预算），OpenAI 风格列表没有能力信息；读取结果的强度按账号已有设置 → 上游 → 全局模型 → 官方模型目录取，上游与官方目录都不能覆盖管理员设置。官方目录（`internal/modelcatalog` + `server/official_models.go`）= Agent 镜像里 CLI 未登录时自带的目录（Codex `model/list`、Claude Code `initialize`），由 `dockerx.ReadCLICatalog` 在与候选镜像验证共用的 `runOfflineNode` 隔离容器里读、按镜像 ID 缓存，再叠加随服务端发布的 `builtin.json` 快照；只作为弹窗里的建议（`?source=official`，以及 API Key/中转读不到列表时的回退），对话时不按模型 ID 自动套用——中转站未必转发强度参数。网页对档位已知的模型不发空强度：默认档位取 `/sessions/{id}/models` 的 `client_effort`（账号 CLI 配置）→ Claude high / Codex medium → 居中一档，显示与发送同源（`chat.ts` 的 `effectiveEffort`）；只有出错后的「恢复默认并重试」那一轮不带强度。账号模型的 `hidden`（「系统设置 → 模型管理 → 账号模型」标签页的开关，`model-display.ts`；「系统模型列表」标签页只给无列表账号兜底）只控制对话下拉是否列出：`AllowsModel`/`ResolveModel` 不看它，隐藏模型照常可用；默认模型必须显示（`ShowsModel`），全局 `models` 拒绝该字段，前端当前选中的隐藏模型仍列出。
- 空间切换账号（`PUT /api/sessions/{id}/account` → `workspace.SwitchAccount` + `credentials.Release`）只接受同 Agent 类型、属主可用的账号，顺序不能动：占住对话房间与导入 → 空间锁内停容器 → 旧账号锁内先收回续出的令牌、再 `agent.ClearCredentials` 删 home 登录文件、最后写库改绑。不停容器，旧 CLI 会把续出的令牌写回 home；不删登录文件，新账号的同步会把旧账号令牌当成较新的一份收进新账号池。续聊 ID 与对话历史保留。

### 默认模型

- `config.default_models` 按 `claude` / `codex` 配置，初始为 `claude-opus-5` / `gpt-5.5`。
  `Config.mutate`、持久化结构、设置 API 必须一起保留此字段；更改默认模型不改已有空间。
- 创建时将默认模型保存到 `sessions.default_model`；老空间在新版服务首次启动时补齐一次。
  对话请求未指定模型时，服务端用空间保存的值，前端也用同一字段初始化并显示具体名称。
- `SeedDefaultModel` 必须排在 `SeedCredentials` 后，把空间默认模型写进 CLI 配置（含 Codex
  当前启用的 profile）；否则账号池的 config 会覆盖它。只改模型，保留 provider、推理强度、MCP。

### M3 联合测试

- `scripts/test-chat-integration.mjs` 使用真实 agentbox 二进制、SQLite、HTTP/WS 与浏览器，`scripts/fixtures/chat-integration` 仅替代 Docker/CLI 输出，不执行收到的命令，不能标为真实 CLI/provider 验收。控制 API 只属于独立测试 helper，禁止加进产品 Handler。
- `integration.chat` 为本机入口；完整 Linux 上传/Chown/重启走 `docker.chat-reliability --image <已准备的本地镜像>`。独立卷/网络/随机回环端口、不挂 Docker socket；服务端重启必须保持相同端口，不能通过换 origin 丢掉浏览器 outbox 来“通过”测试。非 root macOS 的附件 chown 拒绝明确记录，不能放宽生产权限来适配。
- 同时核对 fixture 执行计数与真实回执/usage/ledger/余额；只看到 UI completed 不足以证明不重复扣款。模拟结算错误的 trigger 仅可安装在带 synthetic-only 标记的临时数据库；禁止对已有实例运行。清理失败不得静默算通过。

### 空间搜索

- `features/workspaces/filter.ts` 拥有页面内搜索/状态条件，通过 app/lifecycle 初始化和销毁，不加入 S 或持久化。只按名称 NFKC + trim + 小写子串匹配，状态复用 `sessionState`，running 优先于遗留 stop_reason。不改原 sessions 顺序、首页最近空间或线程搜索。
- `shell.renderSidebar` 保留列表滚动和仍存在的键盘焦点；筛选使焦点空间消失时回搜索入口。输入法组合期间不应用半成品查询，Esc 不得关闭抽屉；下拉重置必须走 `setSelectValue` 同步增强控件。
- `browser.workspace-filter` 用百个合成空间覆盖三语/窄屏/轮询及退出，记录本机计时；不能将其当作约定设备或真实触屏性能验收。

### 聊天

- 未发送草稿在 `features/chat/draft-store.ts` / `drafts.ts`；`/me` 的 `draft_scope` 来自实例身份与用户创建身份，`draft_protocol` 只声明草稿上下文/附件校验，不代表持久消息确认。页面各写自己的记录，会话存储仅保存指针；关闭保存/退出清除副本，刷新先保存。输入、校验和上传都有空间/线程代际，迟到结果不得写入新的输入框。
- 草稿本机保存入口在「系统设置 → 界面与提示」，聊天工具栏不再放保存按钮。普通用户可进入个人偏好分区，但不初始化管理员表单、请求和轮询；桌面/窄屏导航共用可见分区。此开关仍按当前身份在本浏览器生效，不写全站配置，草稿与待确认副本共用原清理语义。
- 新网页历史请求带 `draft_context=1`，空线程登记无正文 `draft_context` 事件并返回 `active_thread`，让未发送草稿可从列表返回；该事件不能算用户消息或消耗起标题额度，只有它的空线程继续复用。附件恢复及发送前走属主受限的 `/attachments/validate`，不跟随链接。消息确认独立走 chat 协议，不能用正文相同的广播冒充回执。
- `GET /api/sessions/{id}/chat` 是一个会话一个 room 的广播模型。每条线程一个回合槽（`chat.go` 的 `chatTurn`），同一线程同一时刻只跑一个回合，同一空间最多 `room.maxParallelChats()` 条线程同时跑（配置 `max_parallel_chats`，默认 3、1–10，每次准入时读；改设置后 `chatManager.parallelLimitChanged` 广播 `chat_limit` 并 kick 各空间队列，网页从 status / chat_limit 的 `max_parallel` 取值）（超出返回 `chat_parallel_limit`，带 delivery 的进本线程队列）。回合相关状态（running/requestID/stop/steer/userInterrupted/phase）都在槽上，room 只留连接、文件锁、CLI 帮助缓存和提问表；`room.turn(tid)` 取槽，不要再往 room 上加单回合字段。回合必须写自己线程的转录（`appendLog(thread, …)`）、用 `agent.ChatPidFile(thread)` 记 PID（中断兜底 `InterruptCommandFor`，Codex app-server 同）、续聊走 `Runtime.Conversation`（当前线程沿用 `sess.ChatSession`，其他线程读转录；`ProviderSession` 只在本线程是当前线程时写 `ChatSession`）。线程内广播用 `turn.broadcast`（`threadTagged` 在 JSON 首位插 `"thread"`），连接时的 status 带 `threads` 快照；网页按 `msg.thread` 分流（`features/chat/running.ts` 记运行中的线程），只画本页看的线程，不跟随别的页面换线程。新建/切换线程只拿 fileMu，删除用 `turn.hold()` 只等本线程；切换账号用 `room.beginExclusive()`。委派每空间一份授权，第二条线程降级普通回合并推 `delegation_busy_this_turn`。数据库 schema 24 把活动唯一索引改成（空间，线程）。回归：`chat_parallel_test.go`、`chat_status_test.go`、`TestChatRequestThreadsRunIndependently`、`scripts/test-chat-parallel.mjs`。
- 网页 outbox 冻结 text/model/effort/control/refs 后先写副本；默认保存失败不提交，明确关闭本机保存后仅保留页内副本。草稿和待确认区分离；重连、刷新、轮询只查询，显式重试也先查原 ID，不换 ID 自动重发。回执须核对空间、线程、输入和单调 revision；旧文字广播不是确认。`pending_only=1` 避免轮询下载历史正文；未知接收 ID 的正文 7 天后过期，但保留标识用于查询/放弃。退出清理副本与本功能确认框，迟到响应不得改变新空间的输入或提示。仅服务端回执恢复附件时也要重建附件元数据并重新校验；不得退化为正文中的裸路径。
- 登录替换由发起页按 `local-identity.ts` 的不含令牌/正文的范围提示清上一身份副本；收到 storage/迟到 401 的旧页保留较新的 token，只忘掉自己的内存和会话指针，不能重复清持久区，否则冻结旧页恢复时会删除同一用户新登录后保存的内容。`preserveChatCopiesOnSignout` 只控制该次清理，不放宽 API 授权；旧 `/me` 响应还须核对浏览器当前 token 后才能初始化新编辑器。显式未知 chat 版本不得作为旧服务端静默降级。
- schema 12 的 `store.ChatRequest` 已接入独立 HTTP v1（`chat_protocol`/`chat_scope`），浏览器通过 outbox-store.ts / outbox.ts 接入待确认发送与查询恢复。仅 `AcceptChatRequest` 成功返回 fresh=true 的调用者可安排工作，重放和 reviewed 不获得执行资格；状态推进须使用修订号。启动在 Docker 初始化前将未结束回执改为 uncertain，不能自动重跑；旧 WS、线程变更与删除必须遵守同一持久准入；回执在原用量 flush 和转录同步后完成，结算/历史失败保持 uncertain。CLI 明确报错且进程已退出（provider 失败事件后执行器正常返回，或 `chat.ExitError` 非零退出码）记 failed/`turn_failed`，不阻止新回合；流损坏、拿不到退出状态、服务关闭仍为 uncertain，别把这几类并进 failed。`chatReceiptTurn` 只观察原执行器，不另启模型/计费路径；传统 exec 必须检查 Scanner 错误，provider 结束状态由 agent.Adapter 解码。用户中断和服务关闭不得混为一谈。存储连接 WAL + synchronous=FULL；空间/用户删除同事务清正文留 ID 围栏，线程删除先清对应回执正文。附件 TTL 扫描流式读取回执引用，错误时拒绝删除；与接收校验/提交共用 attachmentMu。
- 下一步提示（`features/chat/suggestion.ts`）：回执输入可带 `suggestions`（`/me` 的 `prompt_suggestions:1` 才发，false 省略保旧指纹），仅 Claude 且容器 CLI `--help` 含 `--prompt-suggestions` 时加参数（`chatRoom.cliHelp` 按容器缓存，推理强度探测共用）。`prompt_suggestion` 事件落盘但不渲染，前端只作空输入框的占位文字，Tab/「填入」不自动发送；开关在「界面与提示」，按浏览器保存。该请求不在流和 transcript 消息里，`claudeMeter.addSuggestion` 用退出时最后一条 `cost-state` 减 result 的 `modelUsage` 计量，记 `kind=suggestion`、按 turn 去重扣费；不能改成从 `modelUsage` 直接扣，也不要并进 chat 行（每轮底部花费只算 chat）。
- Agent 提问（`internal/chat/interactive.go` + `server/chat_questions.go` + `features/chat/questions.ts`）：回执输入带 `questions`（`/me` 的 `chat_questions:1`、仅 Claude 才发）且 CLI `--help` 含 `--permission-prompt-tool`/`--input-format` 时，Claude 走 stream-json 常开输入：AskUserQuestion 的 `can_use_tool` 交给房间等第一份回答（`POST …/chat/questions/{tool_use_id}`），其他权限请求拒绝、未知控制请求回 error，`result` 后关 stdin。不带字段的页面仍走一次性回合——旧页面显示不了卡片，不能让模型问了没人答。等待 10 分钟自动跳过，期间回合总时限暂停（`turnClock`）；中断走协议 interrupt，退出码 1 按已中断记。历史落 `kind:"question"` 的 pending 与结果两条；卡片只在最新回合运行中可答，之后有用户消息即封存。候选镜像门槛含 `claude_question`，改提问 argv 或控制协议须同步 `agentprobe`。
- 跟进（`server/chat_queue.go` + `features/chat/followup.ts`）：回执输入带 `delivery`（`/me` 的 `chat_followups:1`）。queue 在忙或已有排队时记 `queued`（schema 19，不占活动唯一索引），`room.end`/review/启动时 `dispatchQueue` 按序重检准入后 queued→accepted，不再准入的记 failed 不执行；uncertain 挡住队列。普通发送不能越过队列（`AcceptChatRequest` 见 queued 返回 pending）。steer 只进运行中交互回合：`chat.Steer` 在 controlInput 锁内先提交 completed+`merged_into` 回执再写 `priority:"next"`，提交先于写入才保证重试不重复；`--replay-user-messages` 回显定位，首个回显是原提示，之后按先进先出对应引导，结束未回显记 `dropped`。不接受输入时退回排队。`withdraw` 动作撤回 queued。用户中断后的失败 result 在历史里标 `state:"interrupted"`、回合以 `status:interrupted` 收尾（不记 chat_failed），网页只显示「已中断」；`run_in_background` 的后台任务让 CLI 在 result 后继续等待，`features/chat/background.ts` 据 `background_tasks_changed`/`task_*` 事件在执行指示上说明在等哪个任务。
- 回合计时：`chatRoom.begin` 记 `startedAt`，WS 连接时的 status 带 `elapsed_ms`（不发绝对时间，浏览器时钟偏差不影响）；`chat.Service` 的 `record` 给回合最终 status（idle/error/interrupted）写 `duration_ms`（准入后开表，含容器启动）。前端执行指示 `.work-time` 每秒刷新，回答底栏 `.answer-duration` 显示总用时，历史由 `replayHistory` 从 status 条目读。别拿 CLI 自报的 `result.duration_ms` 代替：它不含 CLI 启动，Codex 也不报。
- 缓存保活（`server/keepalive.go` + `keepalive_api.go` + `agent/keepalive.go` + `features/workspaces/keepalive.ts`；全站配置 `cache_keepalive`，空间设置在 schema 21 的 `workspace_keepalive` 表）：网页每轮是新的 `claude -p` 进程，订阅账号的提示缓存在最后一次使用后留 1 小时；空间属主在「⋯ → 缓存保活…」开启后（默认关，可勾选终端会话），用户离开时每 `interval_minutes`（默认 50）跑 `claude -p --resume <会话> --no-session-persistence --max-turns 1 --permission-mode default` 读一遍缓存续期（提示词 `KeepalivePrompt`，不写 transcript，独立 PID 文件，用户中断打不到它），最多到最后一次请求后 `max_hours`（空间值不超过管理员 `max_hours_limit`）。前缀必须与原请求一致：模型、强度（`--effort` 或思考预算 env）、`--thinking-display`、任务工具 env 照回合复刻；stream-json 输入、`--permission-prompt-tool`、下一步提示和权限模式实测（2.1.303）不改前缀。终端会话靠 2.1.303 transcript 里的 `prompt_snapshot`（系统提示、工具定义、cliPrefix）在 `--resume` 时沿用，实测 haiku 与 Opus xhigh 都整段命中；`ChatExtras.Dir` 让 CLI 在会话的工作目录里找它。恢复会话的新进程若发现说明文件（CLAUDE.md 及其引入的 AGENTS.md 等）与会话记录时不同，会把它们整份重新附在对话末尾，终端常驻的 CLI 却不会发，保活就白写一遍（本仓库 AGENTS.md 一次 74K token），所以 `KeepaliveCommand` 带 `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`（实测前缀不变，写入从 6,274 降到 327）。委派回合（`--mcp-config`/`--append-system-prompt`/工具名单）复刻不了，由 `chat.keepable` 排除。两个来源：`chat.Service` 在 CLI 跑过且完成或被用户中断时填 `TurnOutcome.Cache`（`Prompt` 来自 `usage.Tally.PromptCache`，主线程最后一条 `message_start` 的提示词总量、缓存读与 `cache_creation` 的 1h/5m），`noteChatCache` 收下；终端补记扫描的 `claudeTermParser.cachePoint`（主对话、非 sidechain 的最新请求，cost-state 在其后即 Exited）经 `usage.Service.OnTerminalCache` 交给 `noteTerminalCache`，会话 ID 取文件名。每个槽位（空间的对话；终端按工作目录，同目录新会话替换旧的，最多 8 个）只留最新的点，不论是否开启都保留 1 小时，所以开启后立即排上；只有 1h 且不少于门槛才排，回合结束先撤旧计划，没发出请求的本地命令（`/context`）除外；`/compact` 在流里同样没有自己的请求（只有 `compact_boundary`），但之后的请求从摘要开始、旧缓存不会再被读到，所以 `PromptCache.Compacted`（边界之后还没有新请求）让 `noteChatCache` 直接丢掉该槽位，终端 transcript 里的 `compact_boundary` 同理（`noteTerminalCache`）。计划带代数，过期的执行不得覆盖新计划。各槽位的点连同最近一次保活读到缓存的时间与已续次数写在数据目录 `keepalive-points.json`（`keepalive_store.go`：`note`/`cancelLocked` 一变就叫 `keepaliveSaver` 异步重写，`Close` 等所有回合收尾后再写一次），`Serve` 在终端扫描之前 `restoreKeepalive` 读回并重新排上，所以发布、重启不打断保活，续过一小时的终端会话也不会因为最后一次请求太早被扫描跳过；扫描重启后再报同一请求时 `note` 不重排。`Close` 中断正在跑的回合时它按失败收尾，但 `chat.Service` 失败时也带 `Cache`，`noteChatCache` 在 `stopping()` 时把它当用户中断留下缓存点。设置或全站配置变了走 `reconcileKeepalive`。到点核对：空间开启（终端另需勾选）、账号未变、额度未见底；对话还要线程最后的 `chat_session` 仍是该会话、房间没在跑回合，`StopReason=idle` 的空间用 `workspace.Wake` 静默拉起、续完 `Sleep`（期间有人用就不停），都不报生命周期事件；终端同样唤醒：容器停下时 CLI 被杀、不写 cost-state，计划留着，用户回来 `claude -c` / `--resume` 起的新进程沿用记录的前缀，实测（2.1.304）整段读到原缓存。续完读到的缓存不到提示词一半，或写的是 5 分钟缓存（订阅进了超额等），就停：再续只会整段重写。计费 `kind=keepalive`（终端会话的也扣额度：它是服务端当场计量的请求，不是事后补记），走 Claude 逐条消息计量（`Tally.Observe` 不改回 chat，`InsertUsageMessages` 接受它），照起标题扣额度；没有 transcript 与 cost-state，`addHidden` 自然跳过；非零退出也先结算。日志 `cache keepalive <空间> chat|terminal <目录>: read X of Y prompt tokens from cache`。
- 5 小时额度暂停（`server/quota_pause.go`；`agent/ratelimit.go` 解析 `rate_limit_event`，schema 22 的 `workspace_keepalive.pause_percent` 与 `account_rate_windows`）：Claude 每次响应带 `rate_limit_info.unifiedWindows.five_hour`（0–1 的 utilization、`resetsAt` 秒），按账号记最新窗口。开启保活的空间（`pausePercent`：空间值，0 跟随 `cache_keepalive.pause_percent` 默认 95，-1 关）在窗口达到阈值后，`chat.Service` 等到下一条 `system/status requesting`（工具结果已落盘）才走与超时相同的 `Interrupt`，问题码 `chat_quota_paused`、回执 interrupted；`TurnEnded` 按原回执输入（去掉附件，`delivery:queue`）排队一条「继续」，用户已有排队时不加。暂停期间 `dispatchQueue` 不派发、普通发送 `chat_quota_reserved`、带 delivery 的入队；`armQuotaReset` 在 `resetsAt` 后一分钟推送状态并 `dispatchQueuedChats`。WS `quota_pause` 消息驱动输入框占位与排队文案，页面暂停中发送自动带 `delivery:"queue"`。保活不受暂停限制且 `planKeepalive` 至少续到重置后 15 分钟（不超过 `max_hours_limit`）；保活请求的 `rate_limit_event` 也更新窗口。只认网页对话与保活的响应，终端/其他电脑的用量要等下一次网页响应才知道。
- 账号额度弹窗（`server/acctusage.go`、`acctusage_cache.go`）：默认用 `agent.UsageWindows` 解析的全部 `unifiedWindows`（对话、委派、保活的 `rate_limit_event`，`chat.Runtime.UsageWindows`）与上次官方结果合并，不打上游；`?refresh=1` 或两份都没有时才打 `/api/oauth/usage`，按账号一分钟缓存 + 单飞，429 记 `Retry-After` 冷却（缺省 15 分钟、上限 2 小时），冷却中返回已有数据与 `throttled_until`。都只在内存，不加 schema。调试时别反复打真接口。
- 顶部加载条（`loading-bar.ts`，挂在 `api()`）只跟踪用户操作（click/Enter/submit/路由变化）后 1 秒内发起的请求，150ms 内返回不显示；后台轮询靠这个时间窗排除，不要给 `api()` 加「每次请求都显示」。
- 上下文占用（`features/chat/context-meter.ts`，输入框右下）是 claude-hud 上下文条的网页版：取主对话（无 `parent_tool_use_id`）最近一次请求 `message_start`/`assistant` 用量的 input + cache_creation + cache_read，窗口取 `result.modelUsage[模型].contextWindow`（同空间同模型的窗口在新线程沿用），不按模型名猜窗口；`compact_boundary` 用 `post_tokens`（旧版不报时显示「—」到下一次请求）。边界之后 CLI 会把 `compact_metadata.preserved_messages` 里的保留消息原样重发（uuid 同原消息），渲染与计量都按 uuid 跳过到本回合 `result`；不能按 uuid 永久去重，否则原消息在较早一页里也会消失。压缩期间 `system/status` 先报 `compacting`、再报带 `compact_result`（失败另带 `compact_error`）的状态，`stream.ts` 据此换执行指示文案。历史只用最新一页还原。Codex 走 app-server 时 `appserver_usage.go` 的 `emitContext` 把 `thread/tokenUsage/updated` 的 `last` 与 `modelContextWindow` 转成落盘的 `token_count` 事件（数值没变不重发，限流更新会原样重发），前端按 Codex 终端「context left」的算法换成已用比例：已用 = 最近一次请求 total − reasoning，分子分母都先扣 12000 固定开销（codex-rs 的 `BASELINE_TOKENS`）；`codex exec` 回退路径没有窗口，不显示。计费只认 `turn.completed`，`token_count` 不入账。
- 任务列表（`features/chat/tasks.ts` + `server/chat_tasks.go`，输入框上方一行可展开的条）：Claude Code 2.1.296 只对它列出的旧模型（Claude 3.x、Opus/Sonnet 4.0～4.7、Haiku 4.5）默认开 TaskCreate/TaskUpdate/TaskList/TaskGet，Claude 5 不开（`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` 才开）。「界面与提示」的「Claude 5 也使用任务列表」是按浏览器保存、默认关的开关（多花 token，卡片上写明）：开了回执输入带 `tasks`（`/me` 的 `chat_tasks:1` 才发、仅 Claude，false 省略保旧指纹），`agent.ChatExtras.TaskTools` 在 Claude 命令前导里 export 这个变量，对已默认开启的旧模型无影响；状态在会话 home 的 `.claude/tasks/<provider 会话 id>/<编号>.json`（续聊同一会话 id 沿用），编号只在工具结果里，网页历史不带，所以 `GET /api/sessions/{id}/chat/tasks?thread=` 按线程最后一条 `chat_session` 找会话、经 safefs 固定句柄读文件（拒绝链接、限条数与单文件大小，过滤 `metadata._internal`，`blocked_by` 只留未完成的，与 CLI 相同），前端在历史加载、实时流里出现 TaskCreate/TaskUpdate、回合 `result` 时防抖刷新。TodoWrite（旧 CLI 或关掉 Task 功能）取最近一次调用的完整列表；Codex 的 `turn/plan/updated` 由 `emitPlan` 转成 exec 同形状的 `item.updated` `todo_list`（另带 `status` 保留进行中），exec 自己的 `todo_list` 同样认，Codex 的计划只算本回合（新一轮清空）。终端在任务全部完成后会清空列表（TodoWrite 立即清，Task 文件由界面延迟重置），`-p` 不重置、文件一直留着，所以 `openPlan` 按线程里各用户消息的时间（回合起点）判断：某回合开始时已存在的任务（文件 birth 时间，Linux statx；取不到退回 mtime）全部完成且之后没再改过，这批就是做完的旧计划，不再返回；之后新建的任务单独成列表。前端在实时新回合开始时也立即撤掉全部完成的列表（含 TodoWrite），不等这次读取。有未完成项或回合运行中才显示，运行中展开、空闲收起；执行指示在有进行中任务时改说它的 `activeForm`。对话流里任务工具只留一行说明，只读的 TaskList/TaskGet 不显示。
- 斜杠命令按 CLI 原样发送。`agent.IsClaudeSlashCommand` 与 CLI 同规则（开头 `/` + `^[a-zA-Z0-9_][a-zA-Z0-9:_-]*$` 的命令名）；委派提醒 `Preface` 不加在命令前（`chat.cliText`），否则 CLI 把它当普通提示词。`result` 成功且 `num_turns==0` 即 CLI 自己执行的命令（`agent.Event.Local`）：不起标题，idle 状态记 `local:true`，`threadTitleSource` 不把这一轮算作开场消息；没记到用量时不打警告。注意 `/compact` 也是 `num_turns==0` 却会请求模型（压缩请求由下面「用量计量」的累计对账入账，`duration_api_ms`、续聊的 `modelUsage` 本身分不出来），所以前端只在服务端确认这一轮没有用量（`turn_cost` 为 unknown，或历史里没有费用）时才显示「未调用模型」。
- `/` 命令提示（`features/chat/commands.ts` + `server/slash_commands.go`）：`GET /api/sessions/{id}/commands` 在运行中的 Claude 容器里起 `agent.ClaudeCommandsCommand()`（stream-json 输入、`--no-session-persistence`、`--strict-mcp-config`），只发 `initialize` 控制请求、读回 `commands` 就关 stdin，不写提示词所以不调模型；带 `execEnv`（账号出口），按房间每容器缓存 1 分钟、同时只跑一个，`--help` 缺这几个参数时回 unavailable。`initialize` 不标终端专属命令，前端按 init 事件的 `terminal_slash_commands` 加固定兜底列表过滤，`__` 开头的内部命令不列。`/clear`（别名 new/reset）、`/model`、`/effort` 由网页接管（新建对话、打开选择面板）：每轮另起 CLI 进程，CLI 里改模型带不到下一轮，`/model x` 还会写进 home 里的 settings。运行中从菜单发出的命令排队，不引导进当前回合。
- `/context` 的 assistant 事件带结构化 `context_usage`（类别、MCP 工具、记忆文件、技能）与 `local_command_run`，`features/chat/context-card.ts` 画成 20×10 格子卡片（每格窗口 1/200，`buffer` 排末尾、`deferred` 不占格），复制仍给 CLI 的 Markdown；没有该字段的旧 CLI 照旧按文字显示。技能名等是用户内容，一律文本节点。
- `/usage` 同理带 `usage_report`（CLI 标为实验字段，仅订阅账号）：`features/chat/usage-card.ts` 按 `rate_limits.limits` 原样顺序画进度条，名称按 `kind`/`scope` 取、颜色按服务端 `severity`，`resets_at` 按系统时区显示（容器里 CLI 的文字只会写 UTC）；`extra_usage` 金额是币种最小单位。`session` 是这次 CLI 进程的累计，网页每轮另起进程恒为 0，不显示。「用量构成」只有文字，按 CLI 固定句式解析，认不出的行原样显示；没有限额行时退回文字回答。
- `@` 引用文件（`features/chat/mentions.ts` + `server/file_mentions.go` + `internal/filesearch`）：Claude Code 的 `-p` 与 stream-json 输入都会把提示词里的 `@路径`（含空格写 `@"…"`）按 CLI 工作目录 `/workspace` 展开成文件内容（文件夹是列表），网页只负责找到并写对路径，不另传内容；Codex 不展开，填入不带 `@` 的路径。`GET /api/sessions/{id}/files/search?q=` 在宿主机上经 safefs 固定句柄广度优先读工作区文件名（容器停着也能用），不跟随符号链接，遵守各目录 `.gitignore`（git 规则子集：后者覆盖、`!` 取反、结尾 `/` 只配目录、含 `/` 则相对所在目录），固定跳过 `.git`、`node_modules` 等；索引有条数/单目录/深度上限与 3 秒期限，超出标 `truncated`，按空间缓存 10 秒、同时只建一份，建索引不随请求取消（下一个按键要用它）。排序在服务端：文件名全等 > 开头 > 包含 > 路径包含 > 按序子序列，同档浅的、短的在前；空查询列顶层，以 `/` 结尾列该目录。
- 命令与 `@` 的标记（`features/chat/syntax.ts`）输入框与已发消息共用：Claude 认开头的 `/命令` 和开头或空白后的 `@路径`，Codex 只认网页接管的命令；输入框另认还挂着的附件占位 `[Image #n]`/`[File #n]`（两种 Agent 都认，填入时后补一个空格）。附件占位与写完的 `@路径` 整块删除：`input-marks.ts` 在退格/Delete 的 keydown 里把选区扩成整块、交给浏览器默认删除（保住原生撤销与 input 事件），软键盘只发 beforeinput 时再兜一次；正在敲的 `@路径`（光标在里面且上一次改动落在它上面）照常逐字删。删掉附件占位时一并移除附件，撤销让占位回来时 `undropAttachments` 把已传完的附件接回。输入框靠 `input-marks.ts` 在 textarea 身后铺镜像：有标记时 textarea 字透明（`.marked`），字由 `.composer-marks` 画；两者的字体、字号、行高、内边距、换行规则必须逐项一致（chat.css 同一条规则，窄屏覆盖也要两边一起改），滚动条宽度与滚动位置由脚本跟随。`browser.browser` 的 chat-mentions 用截图比对镜像与 textarea 自绘（换行、末尾空行、滚动），超过亚像素的偏移即失败；已发消息里命令整条换 `.msg.user.cmd`、`@路径` 换成文件标签，原文不变（复制、填回仍用原文）。
- 消息落盘到当前线程 `chats/<threadID>.jsonl`；`chats/active` 指向当前线程。旧版 `chat.jsonl` 首次访问自动迁移。
- 线程文件只追加、整行写（都在 room 的 `fileMu` 下）。`thread_index.go` 按路径缓存每个线程文件的行索引（偏移、长度、是否发送、是否用户消息）、列表元数据、起标题用的消息，以及工具结果的精简副本；文件变长时只解码新增的字节。文件变短、换了 inode、截止处不再是换行，或最后一行开头变了，就从头重建。缺换行的最后一行和 `parseEntries` 一样计入，但只在本次读取有效，不进缓存。线程列表、历史分页、`threadTitleSource`（每轮开始都会调）都走索引，不要再改回整份 `ReadFile`+`parseEntries`：2026-10 时一个空间 52 个线程共 104MB，每次打开历史列表要解析约 2.7 秒，长对话每翻一页都要重新解析整份文件。服务重启后，第一次访问要整份解码一遍来建索引。
- 历史分页（`threads.go` 的 `historyPage`）：游标是线程 JSONL 有效行的序号，文件只追加所以稳定。按整回合切页（达到条数/字节预算后停在用户消息处），单回合超硬上限才在中间切，并补 `turn_context`。Claude 的工具结果（`type:"user"` 事件）常是整份文件内容，曾占满旧版 2000 条窗口导致长对话上滑到半截回合就停，所以不原样发送、也不计入条数：`history_tools.go` 的 `slimToolResults` 只发带 `tool_use_id` 的精简副本（正文前 80 行 / 8 KiB 并标 `omitted_lines`，`tool_use_result` 只留白名单小字段与有上限的 diff、文件名、搜索链接，Read/Write 的文件内容、Edit 的原文一律不发），按精简后的字节计入预算。Claude 的 `system/thinking_tokens`（思考时每几个 token 一条的进度计数，长回合上千条）与 `stream_event` 一样只广播不落盘（`agent.IsPartialEvent`），旧版本已落盘的在历史里既不发送也不计数，否则普通长度的回合也会被从中间切页。页从回合中段开始时，前端 `loadHistory` 也凭 `turn_context` 认定该回合的消息已记下，不能再把 outbox 里运行中的同一条当待确认气泡插到底部（实时内容会写到气泡上方、看起来卡住）。页的大小按浏览器能一次排版完的量定：整页节点是一次性插进去的（`loadHistory` 的 replay 不走 `appendChat`，回合底栏由 `TurnWriter.batch` 在回放完后各刷一次），2026-10 实测约 1000 条一页时，4 倍降速的 CPU 上要 15 秒，所以每页约 300 条。前端 `features/chat/older.ts` 在对话流顶部挂加载条，IntersectionObserver 触发 `?thread=&before=`，按距底部距离还原滚动位置（不依赖 overflow-anchor）；切页落在回合中间时 `turns.ts` 的 `joinTurn` 把两段并成一个回合。重连补拉在回看时带 `from=` 重读已加载范围，贴底时只取最新一页；切空间/线程、整体重载与退出都要作废在途的上一页请求。
- Claude 走 `claude -p --output-format stream-json`；Codex 优先走 `codex app-server`（真流式增量），握手失败回退 `codex exec --json`。
- 思考显示：Claude Opus 4.7+/Claude 5 的 API 默认 `display=omitted`，Codex 内置模型默认 `default_reasoning_summary=none`，不显式要就只有空 thinking/reasoning。`ChatCommand` 固定带 `--thinking-display summarized`；Codex app-server `turn/start.summary` 与 exec `-c model_reasoning_summary` 共用 `agent.CodexReasoningSummary`（标记不支持推理的模型不加），agentprobe 以同一值验证候选镜像。原始推理任何参数都拿不到，摘要按段到达、常为英文。前端 `stream.ts` 的 thinking 块等首段非空文字才插入，不能回退成先建空框。
- 顶部栏收起（`features/workspaces/head-fold.ts`）：宽屏（>760px，与窄屏顶栏同一断点）、空间 running、启停遮罩未亮、首次引导未开、且不在对话页的空对话问候页时，所有标签页都给 `#workbench` 加 `.head-folded`。同一个 `#wb-peek`（空间头像、名称、`#wb-peek-tab` 当前标签徽标，图标与标签栏共用 `tab.*` 位）按 `PEEK_HOSTS` 挪到当前标签页第一行工具栏的最前（对话是线程栏；文件、技能、MCP 这类两端对齐的工具栏放进左侧那组），宿主加 `.wb-peek-host`（浏览器工具栏是网格，靠它多让一列）；新增标签页要在 `PEEK_HOSTS` 与 `TAB_ICONS` 登记。展开 / 收起是水滴形变：`#wb-drop` 里的锚点（空间名位置）与水滴块挂 `#wb-goo` SVG 滤镜（模糊 + 透明度阈值融合，再补投影），`.wb-top-in` 绝对定位在卡片位置（距边 8/6px、圆角 16px），逐帧按水滴当前矩形设 `clip-path`，并按进度淡入 / 去模糊；空间名 z-index 在浮层之上、随内容浮现淡出。形状由脚本里四根弹簧（横、纵、圆角、内容，SwiftUI 同款 response/damping，可打断）从空间名中心一小滴插值到卡片，展开纵向先坠，收起刻意放慢（先收高度再收宽度，最后空间名颤一下）。`#wb-top` 收起时只剩占位高度：图钉「固定」把卡片插值铺满并把这段高度推到整条顶部栏，落定后换回常态布局；「取消固定」与从常态变为收起（发出首条消息、从问候页切到别的页）走反向的同一段动画，首次进入和切换空间时直接落位。「减少动态效果」（`motionOff`）时弹簧直接跳到终点。浮层底色是水滴块的 `--panel-solid`，内容层本身透明。鼠标悬停（只认 `pointerType === "mouse"`）或点击 `#wb-peek` 加 `.head-peek`；⋯ 菜单开着或键盘焦点在浮层里时不收回。`#btn-wb-fold` 收起时是空心图钉 `wb.pin`（固定）、常态是琥珀色实心 `wb.unpin`（取消固定），偏好只存 localStorage `agentbox_head_fold`（`off`=固定，默认不写）。引导 spotlight 指向标签，所以引导打开时必须展开。回归 `scripts/test-head-fold.mjs`（browser.browser，含开启动画后的形变、固定与取消固定）。
- 刻度导航（`features/chat/outline.ts`，纯计算在 `outline-text.ts`）：对话流旁一条用户消息一根刻度，覆盖整个线程（含没加载的较早页），数据来自 `GET /api/sessions/{id}/outline`（`thread_outline.go`）。线程索引在扫描时顺带记下每条消息的回答落在哪一行（`historyEvent` 与判断是否发送共用一次解码，回答字段保持 raw，免得类型不符改变发送判定）：Claude 的 `result` / Codex 完成的 `agent_message` 算最终回答，`assistant` 文字只在没有最终回答时顶上；本地斜杠命令随 `messages` 一起剔除。问题与回答摘录在首次请求时读出并缓存在索引里，回答行变了才重读。`line` 就是历史游标：跳往没加载的消息时不再从它一路重拉到最新（长线程几千条，手机上闪好几秒），而是由 `reveal` 交给历史窗口（`features/chat/window.ts`）：并发取目标前一页（`before=`）和从它起的一页（`after=&until=实时对话流起点`，服务端 `pageEnd` 与 `pageStart` 同样按整回合切），放进另一个 `.chat-log.chat-window` 容器；实时 `#chat-log` 加 `.behind` 藏在后面照常接收新消息（实时路径一行没改）。窗口往上用自己的 older，往下逐页 `after=`，接上实时对话流起点时 `older.absorb` 把整段并到实时对话流顶部（与插入更早一页同一动作，滚动位置沿用），换回实时对话流；离已加载内容只差一两页时打开即并入、不出窗口。「滚到最新」、发送、整体重载、切线程/空间都收起窗口；窗口开着时「滚到最新」按钮常显。窗口收起时 `forgetQuestionCards` 忘掉其中的追问卡片（登记表不看是否在页面上，否则之后同一段再加载时卡片不出现）。加载期间刻度闪烁、摘要浮层多一行「正在加载…」并在指针移开后保留。刻度靠 `.user-turn` 的 `data-ts`（消息自己的时间戳）对应对话流。跳转滚动不用浏览器平滑滚动，而是每帧重量目标逐步逼近：途中 older 在顶部插页会平移 scrollTop，原生平滑滚动会被打断。跳过去的那轮钉成当前（很短或在最底下的轮按阅读位置算会落到别处），但只钉到它离视口顶的距离变了为止：「滚到最新」按钮在对话流外、不触发手动滚动的监听，靠这个解钉；older 插页保持阅读位置，不解钉。颜色只分两档（`.hot` 指着的、`.active` 当前阅读位置，其余同一灰），鼓起只改线长；减少动态效果时只有指着的那根变长。手机在右边缘（避开 Safari 左缘返回手势），平时 `pointer-events: none` 让触摸照常滚动，滚动后浮现 1.5 秒才可拖；轻点或线程栏按钮打开 `dialog.dlg-outline` 底部抽屉。用户弹层「对话刻度」（`outline-pref.ts`，只存 localStorage `agentbox_outline_rail`，默认 auto 不写）：自动 / 常驻（手机加 `.stay` 不隐去）/ 不显示（刻度和目录按钮都收起）；线长、鼓起半径等是设计参数，写死在 `outline.ts`，不做成设置。回归 `scripts/test-chat-outline.mjs`（ui.chat-history 一组）、`npm run test:outline`、`TestOutline*`。
- Codex 工具行：app-server 的 ThreadItem 由 `agent/appserver_items.go` 的 `richItem` 逐字段宽松解码（`rawItem`，某字段换类型只丢该字段），按 snake_case 追加进落盘的 `item.*`：命令的 `actions`（CLI 的读/搜/列归类）、退出码、`duration_ms`、输出首尾各 20 行（各 3 KiB，`output_lines` 为 0 才说「无输出」，缺字段的旧记录不说）、改动增删行与 diff（单文件 8 KiB / 单条 24 KiB）、MCP / 动态工具 / 网页搜索 / 看图 / 子 Agent / 压缩等。`item/commandExecution/outputDelta` 只作 `stream_event` 广播、不落盘，单条命令 64 KiB 后不再转发。exec 回退与旧前端不认识这些字段，照旧渲染。前端 `features/chat/codex-items.ts` 每个条目一行、按 `id`（旧记录按 `cmd:`+命令串）原地更新，命名跟 CLI（Read/Search/List/Shell/Edit/WebSearch/`server.tool`）；回合结束、历史回放与分页后 `tool-rows.ts` 的 `settleToolRows` 把仍在转的行标成未完成（行结构、进行中登记与收尾两家共用）。行图标存 `dataset.rowIcon`，不能用 `data-icon`（会命中 base.css 的全局 `[data-icon]` 规则）。回归 `scripts/test-chat-codex-items.mjs` 与 `TestRunCodexTurnRichItems`。
- Claude 工具行（`features/chat/claude-tools.ts`）照 Claude Code 终端画：`● 显示名(主参数)`（Edit→Update、WebFetch→Fetch、Grep/Glob→Search、MCP→`server - tool (MCP)`），下面 `⎿` 引出结果摘要（Write/Update 的带行号内容与 diff 点开才显示；Wrote N lines、Added/removed、Received N bytes (200 OK)、Did 1 search in 6s、Done (N tool uses · tokens · 时长)）；连续的 Read/Grep/Glob 与普通 Bash（按命令程序名归成读/列/搜/运行，后台命令除外）折成一行摘要（标题前是操作类型图标：命令/读/搜/列，混合为扳手），进行中逐秒走、下面跟当前那条；点开先列出各条调用，单条再点开才是 ctrl+o 详细视图（子 Agent 里的调用同理）。连着的思考块与 `tool_progress` 心跳（长命令每 30 秒一条）由 `features/chat/folds.ts` 在 `TurnWriter.place` 插入前收成一行「思考过程 · N 段」「心跳检查 · N 次」，点开是列表、每条再点开看全文或原始事件；流式中的思考块不收。子 Agent 的调用（`parent_tool_use_id`）收进它那一行，ToolSearch 不显示。tool_use 先画进行中，同 id 的 tool_result 原地更新（实时有完整 `tool_use_result`，历史是上面的精简副本）。英文文案照 CLI 原文。回归 `scripts/test-chat-claude-tools.mjs`，夹具 `scripts/fixtures/claude-cli-2.1-events.json` 是 2.1.280/2.1.304 的真实 stream-json（已去掉 ID 与本机路径）。
- `stream_event`/增量事件只广播不落盘；完整事件落盘并广播。provider 会话 id 用 `agent.ExtractSessionID` 提取，写入 `chat_session` 供 `--resume`/thread resume。
- 用户中断：Codex app-server 优先协议内 `turn/interrupt`，否则用容器里的 PID 文件发 SIGINT。
- 回答正文的 Markdown 由 `chat-render.ts` 的 `formatText` 自己解析（不是 CommonMark 库）：块级 `$$…$$` / `\[…\]` 走 `tryDisplayMath`，列表项里缩进的同类块也要整段交给它，逐行 `appendInline` 会把分隔符和公式体拆散、漏成原样 LaTeX。回归 `scripts/test-chat-markdown.mjs`（`browser.chat-markdown`，真实浏览器 + 内置 KaTeX）。

### 用量计量

- 回合收尾事件里的 token/费用落进 `usage_events` 表（`internal/usage/events.go` 解析，
  `runTurn` 的 `onLine` 里挂钩），并在**同一个事务**里从用户额度扣掉（见下节）。
- **网页回合每次请求一结束就当场结算**（`NewChatTally` 的 tally 带 `svc`），使用记录、余额与
  用量推送跟着长回合一次次走，不等收尾；收尾只补当场没记的（流没正常结束的消息、子 Agent 只在
  transcript 里的消息、`cli-hidden`/下一步提示、Codex 远程压缩等），以及只有回合结束才知道的
  字段——回合级 ttft/wall/duration、Claude 的 `provider`、流里还没带上的 `request_id`——由
  `store.FinishUsageRows` 按 (空间, 回合, kind, raw) 补到已记的那一行上，**不动 token、金额和账本**。
  每当场结算一行（`Tally.Settled()` 变了），`chat.Service` 就 `PublishCost(…, running=true)`，页面回答底栏显示「$x · 累计中」；
  收尾补记后再推一次不带 `running` 的 `turn_cost`，即最终金额。
  当场写库失败的留给收尾重记。「第几次 / 共几次」是查询时按窗口函数算的，与结算时机无关。
  其他 tally（起标题、镜像门槛的 agentprobe）仍只在收尾时结算。
- Claude 网页对话在 `internal/usage/claude_messages.go` 按 `message.id` 去重：优先有 `stop_reason` 的记录，同等完整度取 output 最大者。`message_delta` 必须在 partial 早返回前交给 tally；一条消息流到 `message_stop` 且已带 `stop_reason`（message_delta 给的是最终 output）时由 `settleLive` 当场结算，没有 `stop_reason` 的占位用量留给收尾。回合启动前保存 transcript 文件边界，收尾只读同一 provider 会话及子 Agent 的新增记录补齐用量；与已当场结算的不一致时以已结算的为准并记日志（`usage_messages` 认领后不可改写）。`modelUsage` / `total_cost_usd` 可能包含续聊历史，绝不用于网页扣款；仅独立、不 resume 的起标题进程允许 result 计量。按回合开始锁定的价目表逐条计价，**每条消息（一次 API 响应）各成一行**，行时间取流里首次看到与 transcript 时间中较早者；回合级的 ttft/wall/duration 只放在回合第一条对话请求上，其余为 0。`usage_messages` 按空间/message ID 持久去重，认领、写流水、扣额度同事务，重启或重放不能重复扣款。
- CLI 自己发、却不逐条上报的请求（`/compact` 与自动压缩的摘要请求、WebFetch 处理网页的小模型请求等）既不在流里也不在 transcript 的 assistant 记录里，只体现在 `result.modelUsage` 与退出时的 `cost-state`（2.1.296 对本机假接口实测）。`claudeMeter.addHidden` 按 CLI 自己的累计对账：`result.modelUsage` − 本进程启动时恢复的累计（transcript 里本回合之前最后一条 `cost-state`）− 本进程逐条记到的消息（流里有 `message_start` 或 transcript 新增记录的才算，压缩后重发的旧消息不算），差额记一行 `cli-hidden:<turn>:<模型>`（kind 仍为 chat，按 message ID 去重）。只在能确定口径时才算：续聊会话必须前后两条 `cost-state` 都在，且 `startTime` 相同才扣除恢复的历史（不同说明没续上，从 0 算）；退出累计小于回合结束时、逐条记到的多于累计、消息模型对不上累计里的模型名，一律不核对只记日志；不写 `cost-state` 的老 CLI 续聊时跳过。新会话（transcript 本回合才出现）没有历史，直接用 `result.modelUsage` 对账。回合耗时挂在本进程真正发起的第一条请求上。
- Codex 的 `type:"turn.completed"` 只有 token、**不报费用**（`cost_micro_usd` 记 0，
  按价目表折算）。app-server 路径由 `agent/appserver_usage.go` 合成收尾事件：
  `thread/tokenUsage/updated` 每次模型请求一条，带线程累计 `total` 与单次 `last`；
  **不能只留最后一份 `last`**（旧实现如此，工具调用多的回合只记到最后一次请求），
  也不能把 `last` 直接相加（限流更新会原样重发同一份）。按 `total` 的单调差值认出
  每次请求，不属于本回合 `turnId` 的通知只更新基线——codex-cli 0.162.1 实测续聊进程
  会在回合开始前补发上一回合的累计。收尾事件的 `usage` 是各次之和、`requests` 逐次
  列出，结算时 `usage/requests.go` 的 `expandCodexRequests` 展开成一次请求一行；
  中断/失败的 `turn.failed` 同样带上，已发生的请求照样入账。每认出一次请求另发一条
  `agent.RequestUsageType`（`agentbox.request_usage`，带 `thread_id` 与这一次的 `request`），
  `Decode` 标 `Internal`：聊天服务交给 tally 当场结算后直接返回，不落盘、不广播；收尾展开时
  两边由同一个 `codexRequestRow` 生成、raw 一字不差，据此跳过已记的那几次。`codex exec --json`
  回退路径的 `turn.completed` 没有 `requests`，仍按原样一行计。两条语义是实测结论，
  别按字面直觉改：
  - `cached_input_tokens` 是 `input_tokens` 的**子集**，写库时减掉才对齐 Claude 的
    「未命中缓存输入」语义；
  - `reasoning_output_tokens` 已经含在 `output_tokens` 里（实测 output=150 /
    reasoning=143 而答案只有几个字），**再加一遍就是重复计费**。
- **Codex 压缩上下文那次请求**（`usage/codex_compaction.go`，0.163 实测）：会话记录（rollout）的 `compacted` 记录里
  `latest_token_usage_record.usage` 就是它，带 `turn_id`。API Key / 中转的本地压缩是普通 `/responses` 请求，照常进
  tokenUsage / token_count 累计，紧挨在 `compacted` 前的那次请求就是它；ChatGPT 登录的远程压缩**不进累计**（之后累计不变、
  last 为 0），不补就整次漏掉。所以 `compacted` 的用量与本回合已记的某次请求完全相同时不补。网页：app-server 见到
  `contextCompaction` 完成就计数，收尾事件带 `turn_id`/`compactions`（`attachUsage`），`NewChatTally` 给 Codex 记下会话 home，
  `Flush` 按线程 glob `rollout-*-<线程>.jsonl` 读该回合的 `compacted` 补 `codex.compaction` 行（chat、照常扣额度、按对照键等遥测；
  压缩完被中断、用量全零的回合也补）。终端：`codexTermParser.compaction` 补一行（req_id 用 response_id 哈希），并防以后版本把
  压缩算进累计——下一次差值等于它就跳过、大于 last 就只认 last。WebSocket 每次进程启动的预热请求与终端 TUI 另开的小会话只有遥测里
  有，记成 `background` 行（见下「Codex 的实测计时」）；中途中断没有完成事件的请求哪里都没有用量，记不到。
- Codex 起标题不带 `-m`，用空间 config.toml 的模型；`titleUsageBase` 记成 `ResolveModel(sess.DefaultModel)`，否则行上没有模型、
  只能按 agent 兜底价折算。起标题行没有线程 id，不带遥测对照键（改起标题输出格式的风险见下）。
- 费用一律存整数微美元（USD × 1e6），不进 float——报表是上万行累加，float 会漂。
  原始事件存在 `raw`（每回合一份），归一化判断错了可据此重算。
- `kind` 列分开「用户的对话」(`chat`) 与「服务端自动起标题」(`title`)。两者都可能
  落在同一个便宜模型上，只看 `model` 分不出来。
- 起标题的消耗两种 agent 都记，都由 `agent.TitleOutput` 从命令输出里拆出用量：
  - claude 的 `TitleCommand` 用 `--output-format json`（不是 `text`），标题在
    `result` 字段，同一对象带着 usage；
  - codex 的 `TitleCommand` 把 `--json` 事件流写进临时文件，正文之后补一行
    `---abox-usage---` 分隔符再接 `turn.completed`；`TitleOutput` 从**末尾**找分隔符，
    这样标题里恰好出现这串字符也不会吞掉用量行。
  **改这两处的输出格式会直接让标题消耗重新变成漏账。**
- 回合跑完一行用量都没记到时会打 `usage: … 未记到用量` 警告。见到它说明有 agent
  版本报用量的形状没被认出来，别忽略。
- `ttft_ms` 是**我们自己掐的表**，provider 不报：`runTurn` 在 `startSession` 之后开表，
  第一个模型输出事件（`isOutputEvent`）停表。判定必须排除会话初始化事件（claude 的
  `system`/init、codex 的 `thread.started`）——它们在模型被调用前就发出来了，认了会把
  首字延迟量成一个恒定的小数字。掐表要在 `IsPartialEvent` 的早返回**之前**，最早的
  输出往往就是个增量事件，放后面量到的是「整段话说完」。
- `provider` 取自 claude `modelUsage` 里的同名字段（实测 `firstParty`），只用于在使用
  记录里区分官方直连与中转，别让别的逻辑依赖它——codex 根本不报这个字段。
- **耗时有两块表，别混用**：`wall_ms` 是我们量的（`turnStart` → 回合收尾，与 `ttft_ms`
  同源，含 CLI 启动），`duration_ms` 是 provider 自报的模型侧耗时（**不含** CLI 启动）。
  实测容器里跑一趟 haiku：墙钟 4534ms，claude 自报 `duration_ms` 2335ms，差的 2.2 秒
  全是 Claude Code 自己的启动。`wall_ms` 由 `flushUsage` 在回合真结束的那一刻盖到
  回合第一次请求那一行上（回合中途量不到；那一行已当场结算的话经 `FinishUsageRows` 补上）。使用记录页的「延迟」列显示**首字 + 总耗时**，两个数同源
  （都是我们量的），所以首字必然 ≤ 总耗时；「总耗时」必须用 `wall_ms`——早先拿
  `duration_ms` 当总耗时，出过「首字 3.1s / 总耗时 2.3s」这种看着不可能的记录。老数据
  没量过墙钟（`wall_ms == 0`），那种行退回显示 `duration_ms` 并把标签换成「模型」，
  不能顶着「总耗时」的名字混口径。`duration_ms` 平时不上表，但仍在记、仍进 CSV 导出。
- `duration_ms` / `wall_ms` / `ttft_ms` 都是**回合级**指标：新记录只放在回合第一次请求
  那一行，其余行为 0；升级前按模型拆的旧行在同回合各行上重复。聚合时只能按 `turn_id`
  取 MAX，绝不能 SUM。`store.UsageTotals` 因此故意不含这几项。
- **终端行例外**：`wall_ms` / `ttft_ms` 是这一次请求按 CLI 日志时间戳估的耗时与首字
  （`usage.termTiming`，照 cc-switch 的 session_usage），每行各有一份，`duration_ms` 恒为 0。
  Claude 起点优先 2.1.302 起的 `api-request` 行（assistant 的 `requestRef` 指回它），没有时
  沿 `parentUuid` 往上跳过 attachment 取上一行；首字只在第一块是思考时用写完时刻减
  `thinkingDurationMs`；没有 `stop_reason`、最先出现的不是第 0 块都不估。计时线索用
  `recentMap` 只留最近几千行，淘汰只看放入顺序，续读与整份重读结果仍相同。Codex 的
  `codexTimer` 照 cc-switch 的 RequestTimer：结束优先 `token_usage_record`（用量须与
  `last_token_usage` 对上），首字取 `item_completed` 里思考/回复项的 `started_at_ms`，
  重发的 token_count 不结算。估不出或越界（<100ms、>1h、首字不在耗时内）记 0，
  `UpsertTerminalUsage` 的 ON CONFLICT 会把后补的计时写到同一行。没有实测计时的终端行在网页上显示
  「首字 ≈ / 耗时 ≈」。
- **每次请求的实测计时（CLI 遥测，schema 20）**：`api_ttft_ms` / `api_duration_ms` 是 Claude Code 自己在
  实时流上量的这一次请求（OTel 日志的 `api_request` 事件：发出 → `message_start` / → 流结束，重试只算
  最后一次；2.1.303 实测与流事件到达时刻差几十毫秒），对话行与终端行都有，按 `api_request_id`（provider
  requestId：终端取 transcript 的 `requestId`，网页取流里 assistant 的 `request_id` 或 transcript）对上。
  接收端 `server/usage_telemetry.go` 监听 `usage_telemetry.bind`（默认 `172.17.0.1:1084`，启动时绑定一次），
  路径 `/otel/<空间>/<MAC>/v1/logs`（MAC 由 `auth_token` 派生），只收 OTLP/HTTP JSON，只取请求 ID 与两个数，
  同批其他事件解析后丢弃、不落库不写日志。`execEnv` 末尾 `usageTelemetryEnv` 只给 Claude 空间注入
  `CLAUDE_CODE_ENABLE_TELEMETRY` 等变量（接收端没起来不注入；账号 env 已有 `OTEL_*` /
  `CLAUDE_CODE_ENABLE_TELEMETRY` 时尊重管理员自己的收集器、不注入），并把主机补进 `NO_PROXY`；变量名在
  `usageTelemetryEnvNames`，`tmuxEnvSync` 据此清除。已开着的终端 shell 是旧环境，新开 tmux 窗口或重启空间后
  才上报。`store.RecordRequestTimings` 按 (用户, 请求 ID) 匹配——跑腿在隐藏空间跑但记在属主空间，所以不按
  空间；行还没写就暂存 `request_timings`，`insertUsageTx` / `UpsertTerminalUsage` 写行时 `claimRequestTimingTx`
  取走；首个计时为准，终端重扫的 upsert 只会从无到有、不会冲掉；暂存每用户上限 2 万条、72 小时清理。
  网页上有实测计时的行一律显示单次请求的「首字 / 耗时」（不带「≈」），对话行的回合级数挪进悬停说明。
  输出速度（`usage-math.ts` 的 `outputSpeed`）= 输出 ÷（耗时 − 首字）：实测的不带「≈」；终端估算有首字时同
  算法带「≈」，两者输出 <100 或生成 <0.5s 不算（几十个 token 常在首个事件后一下子到齐）；估算没有首字时退回
  输出 ÷ 整个耗时（含首字等待，<200 或 <1s 不估）；没有实测的对话行跨整回合，不算速度。CSV 另有「请求首字ms」
  「请求耗时ms」。
- **Codex 的实测计时**（`server/usage_telemetry_codex.go`）：Codex 没有遥测 env 开关，`credentials.codexTelemetryConfig`
  在 `codexSessionConfig` 末尾给空间 `.codex/config.toml` 写 `[otel]`（otlp-http + json，`log_user_prompt=false`；只写空间副本，
  不进账号池），接收端没起来时删掉；按 endpoint 含 `/otel/<空间>/` 认自己的段（Codex/TUI 会把它改写成展开表），指向别处的
  `[otel]` 是管理员的收集器、不动。`usageTelemetryEnv` 对 Codex 只把接收端主机补进 `NO_PROXY`。Codex 的一次请求是两条记录、
  没有请求 ID：发出时 `codex.websocket_request`（订阅/WebSocket，duration=发送用时）或 endpoint `/responses` 的
  `codex.api_request`（API Key/HTTP，duration=到响应头），结束时 `codex.sse_event` 的 `response.completed`（带 token 数与
  `ttft_ms`，后者从请求记录写下那刻算，所以首字要加上请求记录的 duration）；耗时 = 完成记录时间 −（请求记录时间 − duration）。
  `codexPairing` 按 (空间, conversation.id) 记住在途请求（两条常在不同批次），预热请求（无 ttft_ms）与中断（没有完成记录、
  被下一次请求覆盖）不出计时。对行键 `usage.CodexRequestKey`（`codex:<会话>:<含缓存的输入>:<缓存>:<输出>`）：app-server 收尾
  事件带 `thread_id`（`attachUsage`，只在有 requests 时）由 `expandCodexRequests` 写进每行，终端补记用 rollout 的
  session_meta id；exec 回退与起标题没有线程 id，不带键。HTTP 下 Codex 每个流事件一条日志，接收端解码时就只留
  `telemetryKeys` 里的属性（账号 ID、邮箱等不进内存结构）。实测与回归见 `TestCodexTelemetryPairs`。
- **Codex 后台请求**（`kind=background`，`recordCodexBackground` + `store.InsertBackgroundUsage`）：只在遥测里出现、别处都不记的
  请求由完成记录直接成行，新行入库即扣额度（同终端补记，见「额度与扣减」），关掉遥测就没有。两类：① 预热（完成记录无 `ttft_ms` 且 output 0）——0.163
  实测网页 tokenUsage、终端 rollout 的 token_count、起标题的 turn.completed 都不含它，所以不论会话一律记；② `originator=codex-tui`
  且会话在空间 home 里**没有** rollout 的请求（TUI 用小模型另开的小会话）。其余一律不从遥测造行：网页行要到回合结束才写，接收时
  无从查重；有 rollout 的会话归终端补记 / 网页结算 / 起标题。rollout 是否存在由 `usage.CodexRolloutExists` glob，查不清按「存在」
  处理（宁可少记不重记），肯定结果缓存在 `codexRollouts`。req_id 为「来源空间:会话:完成时刻:输入:输出」，重发的导出不重复；同一会话
  每轮预热的 token 相同，不能用 `CodexRequestKey` 当键。非预热行另把 `CodexRequestKey` 写进 `api_request_id`：同一批导出里它的
  计时随后进 `RecordRequestTimings`，见行已有计时就不进暂存表（预热没有计时，不带）。隐藏跑腿空间的行记到属主空间。前端「后台请求」用 cpu 图标、最浅墨色。

### 价格目录维护

- `internal/pricecatalog` 管理独立、版本化 JSON 候选与缓存；拉取不修改生效价格。旧前端快照迁入 `catalog.json`，明确未重新核验，不能填虚假的核验时间。远程目录要求四项显式单价、HTTPS 来源与核验时间；维护流程见 `docs/pricing-catalog.md`。
- 管理接口 `/api/pricing`、`/check`、`/apply`、`/restore` 均为 admin；应用/编辑/回退带修订号防并发覆盖。旧配置行默认自定义；手动改价转自定义，目录应用不能静默覆盖自定义或删除消失模型。
- `pricing_catalog`、`pricing_managed`、`pricing_history` 必须一起进入 Config 的 mutate/persist；价格历史最多 10 次，回退不改历史用量或目录地址。后台每日检查通过 server 生命周期运行，默认不联网、不自动应用。`modelsdev.go` 为精确 URL `https://models.dev/api.json` 提供第三方转换：Claude 5m 写入价校验后转 1h、GPT 明确 context tiers；缺项/未知规则进入 issues，不能填假核验时间。`auto_apply` 显式启用后仅在每日新成功拉取时更新已绑定当前 URL 的跟随模型；单价变化超过 25%、零价切换或长档规则变化留待手动核对。手动检查只预览；回退价格暂停自动跟随。
- 网页回合与起标题用 `usage.Service.NewTally()` 在 CLI 调用前锁定整张表，Flush 不得重新读新价；终端仍首次入账锁定。用量 JSON 快照增补修订与目录来源，schema 无需加列。

### 额度与扣减

`internal/store/quota.go`（账本）+ `internal/server/quota.go`（定价、拦截、管理接口）。

- **没有 `quotas` 行 = 不限额。** 老库升上来一行都没有，所有人照旧畅通；管理员给谁
  开额度谁才被计。别把「没开额度」写成「余额 0」，那等于全员断服。
- **扣减和 `usage_events` 的插入同事务**（`store.InsertUsage`）。不存在「用量记了但
  钱没扣」的中间态。想绕过它单独插用量行时先想清楚这一点。
- **幂等键是 `credit_ledger.ref`，带 UNIQUE 索引。** 消耗流水用 `usage:<行id>`，
  充值用 `grant:<管理员填的或服务端生成的>`——前缀是故意的，防止管理员填个
  `usage:1` 撞掉一条扣款。重放同一个 ref 一分钱都不会动。
- **余额可以是负数，这是设计。** 回合中每次请求结束就扣，但一个回合还要发多少次请求
  事先不知道，所以拦截只发生在**回合开始前**（`handleChatWS` 的 `user_message`
  分支），余额见底的那个回合允许超支、不中途掐断。宁可多花一个回合，也不把用户跑到一半的任务
  腰斩。起标题这趟服务端自发的消耗在余额见底时直接跳过。终端例外：一个终端回合能连跑几个小时，
  扣穿后立刻停掉终端里的 Agent（见「终端」）。
- **Claude 网页对话按独立消息用量查价目表**，独立起标题才可用 CLI 报价；不报价的走 `config.json` 的 `pricing`
  按 token 折算——codex 的全部回合，以及从 transcript 补记的**终端行**（那里只有
  token 没有美元，claude 也一样要查表）。价目表单位是「每百万 token 多少美元」，
  微美元成本正好等于 `tokens × rate`（两个 1e6 约掉）。查表顺序：**精确模型名 →
  去掉 `-YYYYMMDD` 日期后缀再查 → agent 名兜底**（codex 事件不报模型名，兜底那条要
  配成账号 `config.toml` 里的默认模型）。日期回退是必须的：provider 会报
  `claude-haiku-4-5-20251001`，而价目表里配的是系列名。**没配价目表的模型按 0 计**，
  只记不扣。
- 价目表在「系统设置 → 模型管理 → 价格」标签页编辑（`web/src/pricing.ts` + `SettingsPatch.Pricing`；旧路由 `#/settings/pricing` 跳转到 `#/settings/models/pricing`）。「账号模型」标签页每行显示命中的单价（`pricing.ts` 的 `priceLookup` 与 `config.LookupPrice` 同序，仅管理员设置页展示），单独设价走 `saveModelPrice`（读最新修订后整表 PUT 并标自定义）或 `followCatalogPrice`（`/pricing/apply`）；`/api/pricing` 的 warnings 与 `in_use` 计入各账号可用模型及仍被无列表账号使用的系统模型列表。
  **整表提交**而不是逐键合并——删行没法用增量表达。`sanitizePricing` 卡住负数、NaN、
  离谱大的单价（手滑多打几个零会一次扣穿余额）、非法键，以及「配了长上下文单价却
  没有阈值」这种安静失效的组合。
- **Claude 的 `cache_write` 取 1 小时档**（= 2× 输入价）而不是 5 分钟档（1.25×）：
  Claude Code 实际用的就是 1h 缓存，实测 transcript 里
  `cache_creation.ephemeral_1h_input_tokens` 有值、`ephemeral_5m_input_tokens` 是 0。
  我们的用量只有一个「缓存写入」桶，两档合不了，只能取实际用的那档。
- Claude 4.6 及之后的模型 1M 上下文按标准价计费，所以 claude 各行**都不配长上下文档**。
- Claude 0 费用按表补算时，新记录保存 table 来源；旧记录没有价格快照，仍只能按旧规则推断来源。不要把事后参考价当作历史入账价格。
- **长上下文是「过线整轮翻倍」，不是对超出部分加价。** 提示词超过
  `long_context_over`（OpenAI 现为 272000 input token）后，这次请求的四个桶都按
  `long` 那一档算。判定用的是「喂进去多少」= 未命中缓存的输入 + 命中缓存的
  输入，两者相加正好还原 codex 报的 `input_tokens`；`cache_write` 不计入，它是否
  含在 `input_tokens` 里没实测过，而这家 provider 一直报 0。**判档以单次请求为准**：
  每次请求都重发整段上下文，回合合计的提示词动辄几十万，按合计判档会把整回合错算
  成长档。新记录一次请求一行，自然逐次判档；只剩 `codex exec` 回退等只有合计的行
  按整行判。升级前合并保存的 Claude 行快照标 `per_request`（当时逐条计价再求和）。
- `quotas.balance_micro_usd` 是账本的物化缓存，两者永远同事务更新；对不上账用
  `store.RecomputeBalance` 按 `credit_ledger` 重算核对。
- 管理接口：`GET/PUT /api/users/{name}/quota`、`POST /api/users/{name}/credits`、
  `GET /api/usage`（普通用户只能看自己的）。前端在 `js/quota.js`：系统设置 → 用户
  管理每行的「额度」按钮开弹窗（余额、三种模式、充值、流水），侧栏给用户显示自己
  的剩余额度。**金额在前后端之间一律传微美元整数**，前端只在显示的最后一步除 1e6；
  别把美元浮点传回服务端，绕一圈会把分账算歪。充值按钮每次点击生成一个 `ref`
  幂等键，连点或重试不会重复入账。

### 使用记录（流水明细）

`internal/server/usagelog.go` + `web/src/usage.ts`，侧栏「使用记录」，管理员与普通
用户都有入口。`GET /api/usage` 出的是聚合，这里 `GET /api/usage/events` 出的是一行行
明细，带筛选、翻页、合计与筛选可选值。

- **一行 = 一次 provider 请求（一条 API 响应），也是计费与扣额度的单位**（每行一条
  `usage:<id>` 流水）。回合里 CLI 每调一次工具就再请求一次、每次重发整段上下文，按回合
  合并时缓存读取逐次累加、远超上下文窗口，用户看不懂也对不上官方账单，所以全部来源都
  逐次成行：Claude 网页（按 message.id，raw 是单条消息）、Codex app-server（raw 是
  `codex.request`）、终端补记（见下）。同回合各行共享 turn_id；`store.TurnPositions`
  用窗口函数按 (session, turn, kind) 算「第几次 / 共几次」，行视图的 `turn_seq` /
  `turn_requests` 在类型下方显示（跨页也按整回合算）；只标 `usage.SingleRequest` 认得
  的单次请求行，升级前按模型拆的同回合合计行不是几次请求。回合级耗时只在第一次请求上，其余
  行延迟显示 —。**升级前的 Claude 网页行是按回合合并的**（raw = `claude.messages`），
  账本已按整行扣款且每条流水带 `balance_after` 余额链，拆行会破坏账本，所以不拆，行视图
  的 `merged_requests` 标「合并 N 次」。中转站面板上的「端点 / API 密钥 / 分组 / IP」
  我们没有对应物，别为了凑齐列去编。
- Token 格照 sub2api：↓ 输入 ↑ 输出给完整数字，缓存读取（archive 图标、`--info` 蓝）与
  缓存写入（edit 图标、`--warn` 黄）用 `usage-math.ts` 的 `fmtTokens` 缩写成 K/M/B，
  ⓘ 悬停给完整数字；汇总卡片同样缩写。颜色只用各风格都定义了的全局令牌，别写死色值；
  CSV 一律导出完整数字。
- **合计与筛选可选值都按「筛选条件」算，不按「当前这一页」算。** 否则翻页时表头的
  总花费跟着变，没法用。三者共用 `UsageFilter.where()`，不会各算各的。
- 跑腿模型的用量仍以 `kind=chat` 记账，入账时就记在属主空间与主线程下并带 `delegation_id`；明细接口只读投影为 `delegation`，`kind=chat` 的网页筛选排除这些行，列表/合计/facets 共用条件。不得为展示补写委派总额或改写原种类，以免重复扣款或破坏 Claude 去重。委派时的 Jev 判断仍为独立 `decision` 类型并带同一委派 ID。
- **可见范围与筛选项是两回事。** `scopeUser` 是硬边界（普通用户只能是自己），`f.User`
  是用户自己选的筛选项。`FacetsUsage` 会为了「选了还能改回来」把每列自己的过滤放宽，
  放宽时必须重新按 `scopeUser` 收口——否则普通用户能从用户下拉里读到全部用户名。
- 一页上限 `usageRowsMax`，这个接口没有游标、全靠 OFFSET 翻页，放开上限等于允许一次
  拖走整张表。CSV 导出走的也是这个上限，超出会提示用户缩小时间范围分批导。
- 使用记录与全站时间统一走 `config.timezone`（默认 `Asia/Shanghai`）。筛选框提交的是不带
  offset 的墙上时间，必须由服务端用该 IANA 时区 `ParseInLocation`；不要在浏览器里用
  `new Date(localValue).toISOString()`，那会偷偷套用访问者电脑的时区。同一时区也从 `/me`
  下发给普通用户，并写入明细接口响应，表格、快捷日期与 CSV 必须保持同一口径。
- 前端筛选条整条可折叠，首次进入桌面默认展开、窄屏默认收起（手动切换后按浏览器记忆）。时间区间由
  `web/src/date-range.ts` 的独立组件管理，使用记录默认与重置均选系统时区的当天；
  当天/昨日快捷范围在取值时重新按系统时区计算，避免模块先于 `/me` 加载或跨天导致日期过期。
  popover 里左侧编辑日期/时分，右侧选日历，
  **草稿与已应用值分离**，只有确定才更新查询。时/分仍用 number + min/max，避免
  原生 time 控件在 0/23 之间绕回；留空补起始 00:00、截止 23:59。组件输出系统时区的
  墙上时间，`usage.ts` 查询时给 until 加一分钟以适配服务端开区间。
  「跟随当前时刻」在页面可见时每 30 秒刷新；相对天数快捷范围滚动起止两端，自定义
  范围只更新截止。日历的键盘移动和月份计算使用 UTC 做日历运算，不套浏览器时区。
  页面由筛选/合计、独立滚动的明细、常驻底部分页组成，不能把滚动放回 `.usage-body`。
  默认每页 20 条，可选 50 / 100 条；翻页/改筛选重置列表滚动位置，自动轮询保留位置。
  页大小只影响明细请求，合计与 CSV 仍按整个筛选范围计算。
- 合计条（`usage.ts` 的 `SUMMARY_MAIN` / `SUMMARY_DETAIL`）：卡片只建一次、之后原地改数字，轮询和推送重建节点会丢掉 `?` 的键盘焦点；退出时 `buildSummary` 换新节点，带账号数据的提示随旧节点丢弃。命中率共用 `cacheHitText`，四个桶的顺序让缓存读取落在命中率正下方。合计与趋势图同在 `#usage-stats` 一张卡：四个主指标（`SUMMARY_MAIN` 的 `metric`）是图的指标开关，按钮 `.us-pick` 只包名称、`::after` 铺满整格，`?` 靠 z-index 叠在上面（按钮里不能套可聚焦元素）；选中态是格上的 `.active`，下划线是 `#us-main` 上 `ink.ts` 的 `.ink`，`buildSummary` 重建卡片时要留着它。指标状态归 `usage-trend.ts`（`setUsageTrendMetric`，收起时点指标顺手展开并取数一次）。
- **使用趋势图**（`server/usagetrend.go` + `store/usage_trend.go` + `web/src/usage-trend.ts`，照 cc-switch 的
  `get_daily_trends` / `UsageTrendChart`）：`GET /api/usage/trend` 与明细共用 `usageFilterFrom`，范围一致、普通用户钉死自己。
  SQLite 不认 IANA 时区，所以 SQL 只按 UTC 刻钟分组（`UsageSlots`，时区偏移都是 15 分钟的倍数），Go 再折叠成
  `config.timezone` 的钟点/日历桶；别改成按 UTC 小时分组（半小时时区会错位），也别把全部行读进 Go。折叠用按序双指针，
  柱子之和恒等于合计。范围上限在未来时只画到现在（「当天」不铺后面的空位），两天内按小时、半年内按天、更长按月；
  `start` 是墙上时间字符串，前端只切片不换算时区。前端无图表依赖，柱子是 flex 里的 div，只有横轴刻度随 ResizeObserver
  重排；指标是费用 / 请求 / Token / 缓存命中率（每桶自己的输入算命中率，无输入的桶不画、提示写 —，轴顶钉 100%），标题写「指标 · 粒度」；换指标不重新请求、翻页不读趋势、收起时不读。窄屏和高度 ≤760px 首次默认收起，手动切换后按浏览器记忆。
  计费方式并入费用列；窄屏明细纵向展示，字段名来自 `<td>` 的 `data-l`。缓存命中率与 CSV 共用 `usage-math.ts`，分母为未缓存输入 + 缓存读 + 缓存写，无输入显示 —，输出不进分母。
- **每行「费用」旁的 `?` 是费用明细弹窗**（`usage.ts` 的 `openCost` + `dlg-cost`）：把
  四个 token 桶各自的 `token × 单价` 摊开，末尾对上实收金额，脚注写清计价算法。单价
  由服务端随行下发（`usageRowView.Rate` ← `rateFor` ← `config.PriceLookup`，顺带给出
  命中的键与档位），**别改成前端自己查价目表**——普通用户根本拿不到 `settings`。两件事
  不能含糊：① 新行使用入账价格快照（rate.snapshot=true），旧行才回退当前参考价并明确提示；② CLI 报价的起标题/历史行总额拆不出分项，`basis=reference`；新 Claude 网页行 `per_request=true`，逐请求计价后汇总，不能拿整行输入判长上下文档。
- **终端消耗靠事后扫 transcript 补记**（`internal/usage/terminal.go`，`kind=terminal`）。
  终端里的 CLI 是容器内进程、输出直接进 PTY，`runTurn` 看不见；但 Claude Code 把完整
  记录落在 `<会话home>/.claude/projects/<cwd目录>/<provider会话id>.jsonl`，而会话 home
  是宿主机 bind mount，所以读文件就够，不用 hook、不用反代、不用进容器。要点：
  - **`entrypoint` 是分水岭**：`cli` = 用户手敲的 TUI（要补），`sdk-cli` = 我们自己发的
    `claude -p`（已记账，漏掉这个过滤就是对话消耗记两遍）。
  - transcript 里的 `usage` 是**最终值**，不是流式 `assistant` 事件里那个恒为 2 的
    `output_tokens` 占位——所以这条路看得见单次 API 调用，与对话行一样一次请求一行。
    回合边界用最近一条 `user` 记录的 `uuid`（老版本 CLI 的 `promptId` 是 null，不能用），
    同回合各行共享回合首个 requestId 作为 turn_id。
  - 按 `message.id` 去重（旧日志缺 ID 才回退 requestId）：优先完整 stop_reason，再选 output 较大者；时间取最早一份。不能让晚到占位记录覆盖最终用量。
  - 一次请求一行，去重靠 `usage_events.req_id`（这次请求的 requestId；Codex 为回合/模型
    哈希、第二次起追加 `:序号`）上的**部分唯一索引**。旧版按回合合并、键是回合首个
    requestId，正好等于新版该组第一次请求的键：升级后重扫时第一次请求原地覆盖旧合并行，
    其余请求新增，并沿用同回合同模型已有行的价格快照。部分索引的条件是
    `WHERE req_id != ''`（对话行的空串必须排除），`UpsertTerminalUsage` 的
    `ON CONFLICT` 必须把这个 WHERE 原样带上，否则 SQLite 认不出这条约束。upsert 而非
    insert 是因为扫描时请求可能还没写完，下一轮要把最终用量更新到同一行上。
  - **扣额度，只扣增长**（schema 23，`store/terminal_billing.go`）：同一请求流式写长、重启重扫都会
    重写同一行，`usage_events.settled_micro_usd` 记着这一行已结清的金额，每次写入在同一事务里只扣
    `cost − settled`；首笔流水键 `usage:<id>`，之后 `usage:<id>:2`、`:3`…（按已有条数取号，范围查询走 ref
    唯一索引）。**「结清」不等于「扣款」**：没开额度的用户、`ts` 早于 `terminal_billing.since`（迁移时刻）
    的请求只把 settled 推到当前费用、不写流水，所以之后开额度或重扫都不会追扣；迁移时已有的终端/后台行
    一律视为已结清。费用变小不退，settled 保持最高值。后台请求（`kind=background`）同样入库即扣。
    `billingMode` 对 `terminal` 特判——哪怕是 claude 也只能标「价目表 / 未定价」，不能标「官方报价」。
  - 扫描按 (size, mtime) 跳过没动过的文件；只遍历库里存在的会话，磁盘上已删除会话的
    残留目录不补（补了也是归不到人头上的孤儿行）。
  - **动过的文件只续读**（照 cc-switch 的字节游标）：`termFileState` 记着读到的字节偏移、
    续读点前 64 字节与文件身份（inode），新写完的行交给有状态的解析器
    （`claudeTermParser` / `codexTermParser`，`rows()` 必须等于整份解析的结果，
    `TestTerminalIncrementalMatchesFullParse` 按各种切法核对），只把内容指纹变了的行
    upsert——没有新用量的写入不碰库、不发推送。换了 inode、比续读点短、续读点前的尾巴
    对不上都从头读；没有换行结尾的最后一段只在它本身是完整 JSON 时才吃（JSON 对象的
    真前缀不可能合法），写到一半的行留到下一轮。闲置 30 分钟丢掉解析状态、全量扫描后
    忘掉已删除的文件，之后再写从头读，与重启后一样。状态只在内存，不落库。
  - 触发有三条路，都汇到 `usage.Service` 的扫描器（扫描进度上锁，同一时刻只有一趟在跑）：
    **inotify**（`termWatchLoop`，主力，写入后攒 300ms 再扫）、`termUsageLoop`
    每分钟的全量兜底、以及 `handleUsageEvents` 进来时先补一趟。
  - **inotify 能收到容器里的写入**：会话 home 是 bind mount，容器与宿主机是同一个
    inode，写操作走同一个内核 VFS（实测 CREATE/WRITE/REMOVE 都到）。监听的是
    `projects/` 及其各 cwd 子目录，`syncTermWatches` 每 30 秒与库里的会话对齐一次；
    watch 加不上（`fs.inotify.max_user_watches` 有上限）只记日志，定时那趟仍然覆盖。
  - 写入攒 `termWatchSettle` 再扫，而且只在一波的**第一下**开表——每次事件都重置的话，
    一个持续写文件的长回合会把补记无限推迟。
  - **延迟压得小但消不掉**：终端流量不经过服务端，我们永远是在读 CLI 事后写的文件。
    回合进行中扫到的是半截，upsert 保证下一轮补齐同一行。
- 终端页顶栏的「本会话已花」（`term.ts` 的 `termSpendPolling`）直接复用
  `GET /api/usage/events?session=<id>&limit=1` 的 `total`，没有单独的接口——那个 total
  本来就是「按筛选条件算、与翻页无关」，正好是这个数。只在终端页刷新：收到本空间的
  用量推送就读，推送断开时才退回 15 秒轮询。
- **用量变更推送**（`server/usage_live.go` + `web/src/usage-live.ts`，照 cc-switch 的
  `usage-log-recorded`）：store 在 `InsertUsage` / `InsertUsageMessages` /
  `UpsertTerminalUsage` 提交后调 `OnUsageWritten` 钩子（只给用户与空间 ID），推送中心按
  连接合并 200ms，经 `GET /api/usage/live`（WS，`s.auth`）发 `{type:"usage",sessions:[…]}`，
  超过 64 个空间发 `null`。普通用户只收自己的，管理员收全部；30 秒心跳复查令牌与角色，
  失效以 4001 关闭、前端不重连。推送只带 ID、不带金额或行数据，页面照常走
  `/usage/events` 重读，可见范围仍由那边判断——别往推送里塞数据绕过它。前端只在使用记录页
  或终端页开着时连（`watchUsageLive` 按界面计数），重连成功后补发一次 `sessions=null`；
  使用记录页连续通知至少隔 1 秒重读、后台标签页回到前台再读。轮询都保留作兜底：使用记录页
  「跟随当前时刻」仍每 30 秒前移时间窗。
- Codex 终端补记见 `internal/usage/codex_terminal.go`：仅 codex-tui 来源（认 `originator`；`source` 0.154 前是 `cli`，0.160 起 TUI 跑在 app-server 上写 `vscode`，与网页对话的 `agentbox`+`vscode` 靠 originator 区分），每个非零累计差值是一次请求、一行（键见上）；累计 token 差值去掉重复 token_count，reasoning 不重复加，缓存输入是 input 子集。数据库 req_id 加空间前缀，防止复制 rollout 跨空间覆盖；扣额度同 Claude 终端行（按增长补扣）。远程压缩的那次请求从 `compacted` 记录补（见上「Codex 压缩上下文那次请求」）。
- 终端推理强度只读历史日志：Claude assistant 顶层 `effort`（不回退 `perTurnEffort`），Codex `turn_context.payload.effort`；schema 17 的 `usage_events.effort/effort_control` 随原行 upsert，每次请求取它自己记录的档位，缺失留空。重启后重扫现存日志可补历史强度，不拆分原去重键、不替换价格快照，费用不变就不动余额；禁止用当前账号配置推断历史。网页强度仍取冻结聊天回执，起标题不借用网页回合强度。升级前保留 schema 16 兼容备份，回退使用匹配旧版本恢复到新目录。

### 终端

- `GET /api/sessions/{id}/term` 自动启动会话后 `docker exec` 进容器。
- 默认 attach 到持久 tmux 会话 `main`（老镜像回退 bash），断线重连不丢 shell/agent 状态。
- WebSocket 二进制帧是原始 PTY 字节；文本帧只接受 `{"type":"resize","cols":...,"rows":...}`。
- **额度见底的用户进不来**，口径与对话页一致（没额度行 = 不限额；只计不拦照常进）。
  两道关：进门前查一次（在 `startSession` 之前，欠费用户连容器都不拉起），以及每个
  ping 周期（30s）复查一次——余额是在对话页扣穿的，挂着的终端不会自己发现，不复查
  的话把标签页一直开着就绕过了入口检查。
- **余额见底时终端里的 Agent 当场停下**（`server/quota_terminal.go`）：断开网页终端停不住 tmux 里
  跑着的 CLI，所以每次用量入账（`OnUsageWritten`，含对话扣穿）后，用户若被 `quotaBlock` 拦住，就给他
  每个运行中空间 docker exec 一段脚本，对**终端启动的** `claude`/`claude.exe`/`codex` 发 SIGTERM，
  并在其 pts 上写明原因（先退备用屏、显光标）。「终端启动」按祖先判断：一路往上先碰到父进程 1
  （tmux 服务端、nohup/setsid 出去的都挂在 docker-init 下）才停；先碰到父进程 0 的是服务端 docker exec
  直接拉起的网页回合/起标题/保活，不碰（网页回合照「见底的回合允许超支」跑完）。Codex 只认原生进程，
  node 外壳转发信号后随之退出。同一空间 15 秒内只停一次。实测 Claude Code 2.1.309 收到 SIGTERM 正常
  退出、留会话记录并打印 `claude --resume <id>`，Codex 0.164 TUI 与 node 外壳一起退出。
- 拒绝用私有关闭码 `closeQuota`（4003）+ reason 送达，**不是** HTTP 错误：浏览器的
  WebSocket 拿不到升级失败的状态码和响应体，只会收到无原因的 1006，前端分不清是
  欠费还是网络抖动，于是无限退避重连。前端 `term.js` 见 4000–4999 就把 reason 写进
  终端画面并停止自动重连。控制帧上限 125 字节，reason 由 `truncReason` 按 rune 截断。
- 断开只停得住新的输入：tmux detach 不杀进程；额度见底时由上一条停掉终端里的 Agent。
- 网页终端标签（`term.ts` 的 `TermPane`）：第一个标签是主终端（上面的 `/term`），其余复用桌面的
  `client-terminals` 接口（见「桌面项目与终端」），每个一个 tmux 服务，可并行、互不顶号。网页新建的挂在
  path 为 `.` 的项目下（有就复用，含桌面建的 `Root`；没有就建，名字「工作区」，同路径 409 时重读）；
  进终端页和独立标签断开时 GET 列表对齐，别处关掉的标签收起，桌面在其他项目开的也列出（标签带项目名），
  只在第一次切到时才建 xterm 并连接（隐藏容器量不出字宽，也免得把桌面那边顶下线）。每个标签各有
  WebSocket、代际与重连计时；`S.term`/`S.fit` 指向当前标签（测试经它读缓冲区），粘贴、上传、手机辅助键
  只作用于当前标签。服务端以 4005 关闭（终端已关闭）与其他 4000–4999 一样不自动重连。回归
  `scripts/test-term-tabs.mjs`（经 `test-browser.mjs`，合成 API）；放在终端用例最后，结束时只剩主终端——
  前面的用例按「页面只有一个 xterm」写选择器。
- 终端的「记录」视图（`term-record.ts`，后端 `server/term_record.go` + `internal/termrecord`）：同一个标签的另一种看法，
  不起任何 CLI 进程。内容来自 CLI 写在会话 home 里的 transcript（宿主机直接读，经 `safefs`），状态来自
  `~/.claude/sessions/<pid>.json`（只读数字文件名的 `.json`，同目录的 `.key` 含令牌，不碰），哪个 pid 在哪个终端由容器内
  `recordLocate` 脚本按 tmux pane 对上。
  - **不变量：用户往上翻着的时候，记录区的 DOM 和滚动位置都不能变**——新事件进 `held` 只计数，收起过程、子代理状态、
    耗时也等回到底部再画。回归会比对 `innerHTML` 与 `scrollTop`。
  - 看记录时关掉这个空间所有 Claude 标签的 PTY 连接（不传画面，也不顶掉另一台设备），`S.term`/`S.fit` 置空。
  - 输入是往原 tmux pane 逐段 `send-keys -l`，换行用 `C-j`，不用括号粘贴：多行粘贴会被 Claude Code 包成 `<pasted_content>`。
    每段末尾的 `;` 要转义，否则被 tmux 当分隔符吃掉。输入前退出 tmux 复制模式、清掉输入行残留，并重新核对对话 id 与状态。
  - 停止就是一次 Esc，后台子代理照 CLI 自己的规矩继续跑，界面不要说它们停了。还没开口就停下时 CLI 不写中断记录，
    前端按「只有一句话、没有任何输出」补「已停下」。
  - 状态有 `busy` / `idle` / `waiting` / `shell`（停在输入框，但有命令在后台跑，可以照常输入）。以上在 Claude Code 2.1.337
    实测；这些文件是 CLI 的内部格式，升级后认不出的状态显示「请在终端里操作」。
  - 额度见底时拒绝发送和选择，停止放行。回归 `scripts/test-term-record.mjs`（经 `test-browser.mjs`，单独跑设
    `AGENTBOX_BROWSER_ONLY_TERM_RECORD=1`）与 `internal/server/term_record_test.go`（本机 tmux）。
- 程序复制的文字（`term-clipboard.ts`）：Claude Code 在 tmux 里复制走 `tmux load-buffer -w`，tmux 经 OSC 52 交给 xterm；shell 里拖选、双击/三击是 tmux 自己的复制，靠 `set-clipboard external` 同样经 OSC 52 送出（off 时只进 tmux 缓冲区）。该项除了写在 `images/agent/tmux.conf`，服务端每次接入（主终端 `termCommand`、桌面独立终端 attach）都在 tmux 命令后串一句 `set -s set-clipboard external`（`termws.go` 的 `tmuxClipboard`）：网页镜像更新不会重新拷 tmux.conf，老镜像与已在跑的 tmux 服务也照样生效。xterm.js 不认 52，由 `parser.registerOscHandler(52)` 写进浏览器剪贴板。只写不读（查询不回应），只认用户在终端里按下/拖选/按键后 3 秒内的请求，防 Agent 静默改写本机剪贴板；`set-clipboard` 不能开成 on——external 下程序直接打印的 OSC 52 仍不转发、也不进缓冲区。Safari 不允许无手势写入，退回终端底部「复制到剪贴板」条在点击里写。
- 复制粘贴快捷键（同一模块的 `attachCustomKeyEventHandler`）：Windows / Linux 上 xterm 把 Ctrl+V、Ctrl+C 当 ^V、^C 发给程序，浏览器粘贴/复制不发生，Win+V 剪贴板历史（系统代按 Ctrl+V）同样失效。现在 Ctrl+V 交还浏览器原生粘贴（文字括号粘贴、图片走上传），xterm 有选区（Shift+拖选）时 Ctrl+C 复制并清选区，否则仍是中断；按虚拟键码认，Mac（Cmd 复制粘贴）不拦。代价是程序收不到 ^V（Claude Code 的读图片快捷键在容器里本就读不到用户剪贴板；vim 列选择改用 Ctrl+Q）。回归 `scripts/test-term-clipboard.mjs`。
- xterm 6 会丢掉 iOS 中文键盘直接上屏的标点（「，」等，上游 xtermjs/xterm.js#3070），也不认连按标点键时 iOS 不带按键事件的删除/替换（「，。？！」循环）。`term.ts` 的 `bridgeDroppedInput` 在 xterm 所有发送时机（keydown、keypress、229 差分定时器、输入事件）都过去后，若这次按键 xterm 一字未发且不在组字，才按 textarea 前后差异补发（先退格再插入，最多删 8 个字符）；升级 xterm 后若上游已修复（PR #5614），删掉它并保留 `test-browser.mjs` 的「恰好发送一次」断言。真机事件顺序用地址参数 `?imedebug` 打开 `term-input-debug.ts` 的诊断面板，上传到 `/shared/.file/`（只在开启期间记录，含期间输入的字符）。
- xterm 6 没有触摸滚动，单指拖动原本落给浏览器滚走整页。`term-touch.ts` 把单指纵向滑动换算成滚轮事件派发给 xterm，与桌面滚轮同路：tmux（`mouse on`）下是鼠标滚轮上报，tmux 进历史模式、一次翻 5 行（所以每 3 行手指位移发一次），普通屏才直接 `scrollLines`。单指 touchmove 一律 `preventDefault`（页面放大时除外），双指交还浏览器缩放；滑动过的触摸抬手吞掉点击，免得弹出键盘。历史模式里打字会被 tmux 吞掉，Esc 或滑回底部退出，与桌面滚轮翻历史一致。长按 500ms 由同一模块回调 `term.ts`，用 `menu.ts` 的 `openMenuAt` 在手指上方弹「粘贴」（不挪焦点，否则软键盘收起）：触屏上 xterm 输入框只是光标处一个点，系统粘贴菜单出不来，只能 Clipboard API 读剪贴板（要 HTTPS），图片走与桌面粘贴相同的上传，文字走 `term.paste`（括号粘贴）。Android 长按的 contextmenu 在捕获阶段拦下，不能让 xterm 当右键处理。iPhone / iPad（UA 含 iPhone/iPad/iPod，或 Mac 且多触点）读剪贴板时系统必弹「粘贴」气泡确认，所以按住时不弹菜单、只显示「松开粘贴」：按在输入光标附近且键盘开着时 iOS 会接管长按（touchcancel）并在抬手时弹原生编辑菜单，原生粘贴一次就成，此时什么都不做；正常抬手先试读，但 WebKit 把长按后的 touchend 只当「可能的手势」，读取立即被拒且无界面（真机实测），`REFUSED_MS` 内被拒即在手指处弹「粘贴」菜单，较晚被拒是用户点掉了系统气泡，不报错。安卓读剪贴板无确认，仍先弹菜单防误触。真机事件顺序可用 `?imedebug`（含触摸、粘贴与读剪贴板结果）。回归在 `scripts/test-term-touch.mjs`（CDP 真实触摸，iOS 路径改 UA 模拟）。

### 桌面项目与终端

- 顶部/侧栏状态只取服务端sessions结果，不从WebSocket已连接/断开推导容器运行/停止。
  TerminalPane经ProjectWorkspace向App通知连接变化；SessionRefresh串行合并并补一次尾随读取，
  可见时5秒轮询、focus/visibility恢复刷新，stop/start代次拒绝旧账号结果，刷新不重建现有终端。
- `desktop/` 为独立 Tauri/Vue/xterm 构建；Rust 原生 HTTP/WS 管令牌，Go `cmd/abox-sync`
  提供私有 stdio 预检及显式同步批次命令，服务端 sync 默认关闭。管理员显式设置
  `desktop_sync_enabled=true` 后通告 sync v1；该字段须同时保留在 Config mutate/persist/settings。
  开关控制能力发现与新计划，不强杀在途写入，恢复管理独立。桌面不进入服务端 Go 构建依赖。
- `internal/syncproto/syncclient/syncfs` 是便携同步基础层。scan 失败不能变空清单，规则变化
  不能当删除，冲突必须暂停项目；写入用预期哈希、受限句柄与恢复副本，不跟随链接/硬链接。
  Windows 原生实现不得依赖 Unix safefs；本地预检路径只由原生 picker 经私有管道授权。
  执行器与尚未完成的验收边界见 docs/architecture/desktop-sync.md；sync capability 默认仍为 0。
- 登录与两条配对通道发 token 时用 `CreateTokenIfUserUnchanged` 原子核对用户的密码 hash 与
  CreatedAt；HTTP 改密通过 `ResetPasswordIfUserUnchanged` 同事务更新密码和失效其他 token。
  不能退回先校验再无条件 CreateToken，或拆开改密与撤销；否则重置/同名重建期间能续签旧登录。
  配对码满额仍允许属主替换自己的旧码，两个通道的码不能互换。
- 服务端 client_manifest 使用 safefs 而非客户端绝对路径遍历，最多两项并行、空间锁内有界
  扫描；错误不返回部分清单。client_lease 进程内 30 秒租约协调重叠目录，校验设备/令牌/代次，
  重启全部失效。持有租约时禁止编辑/移除项目。
- client_mutation 的 apply 支持 replace/delete/mkdir/rmdir；接收上传不占空间锁，最终检查与
  写入在空间锁内，发布前复核租约。新建不覆盖、rmdir 仅空目录且 AT_REMOVEDIR，不递归。
  日志与 before 在 sessions/<id>/client-sync（容器挂载外），uncertain 不盲目重放；applied
  仅历史收据，执行器仍须重扫。每空间 1000 活动操作/256 MiB 旧内容，到限停写，无自动清理。
  状态/恢复 GET 仍按空间属主；完整备份包含日志，默认系统备份不包含；sync 默认仍为 0。
- `sync_recovery_gc=1` 只宣告显式回收协议，不能作为开启 sync 的授权。`GET sync/storage` 统计当前
  空间；`POST sync/operations/{id}/retire` 要求原实例头、原 device、意图 digest 与实例/空间绑定的
  confirmation，只清理 applied，无需项目仍存在；空间存在活动租约则拒绝。先持久化 retiring，再校验/
  删除旧字节、同步目录，最后记 retired；原 ID 的 applied 收据永久保留，旧服务端也不能将其当新操作重放。
  每空间最多 100000 永久收据（retiring 已预占），到限拒绝新的回收；只释放旧内容与活动名额，
  不释放永久收据元数据。容量缓存绑定 journal 根 inode，空间锁内更新，错误失效；冷扫描有界且限 60 秒，
  大量收据时可能慢，扫描失败停写，不降级为空统计。metadata 为逻辑字节，不含 inode/目录分配开销。
- `client_file` 条件下载核对项目 revision、规则 hash 和文件 hash/size/executable，校验完快照
  才发送。与清单共用两个读取槽，文件各限 64 MiB；网络发送不持有空间锁。Go Remote 只提供
  原生传输，禁重定向、验证 TLS、请求头传令牌；读取失败不能当空树；Engine 已接入显式执行和 IPC，pending 禁止重放。
- `client_projects.go/client_terminals.go/client_pair.go` 新 API 保持 auth + withSession 属主检查；
  元数据通过 workspace.WithSession 与 purge 串行，目录通过 safefs 固定句柄校验。
- 每个终端以稳定 ID 使用独立 tmux socket，旧 `/term` 仍是默认 socket 的 `main`。在空间锁内
  ExecCommandEnv 等待 tmux 创建完成，再 ExecPTY 仅 attach；不能改成延迟 new-session，否则
  并发结束可能确认成功后再产生孤儿终端。参数逐项 shellQuote，凭证只经 Docker exec Env。
- 关闭先持久化 closing，再停止对应 tmux，失败保留可重试记录；输入/心跳复查资源状态和账号
  权限。项目改路径/删除必须先结束所有终端；移除项目映射不删除文件。终端用量照主终端补记扣款。
- clientidentity 将 server_id 放 data/client-instance-id（0600），不进系统/完整备份；恢复实例
  生成新身份，客户端重新确认基线。损坏身份只阻止能力/同步接口，不阻断旧业务 API。
- syncclient.StateStore 是原生专用应用目录的 SQLite，保存设备、绑定、基线、pending 与历史，
  不存令牌/内容。prepared→started→verified，崩溃 started 不重放；完整重扫符合计划才在同
  事务提交基线和归档。目录/祖先实际 ID 防重叠；Engine/IPC/UI 已接通核对/收尾/副本导出，sync 默认保持 0。
  1024 绑定/每绑定 1000 完成批次/全库 256 MiB 逻辑元数据，到限停写，无自动清理。
- 待定批次核对重新获租并重扫，finish 必须全树符合且远端收据全部 applied；replan 只归档
  不改文件或旧基线。副本按批次/操作 ID 导出到原生选择的映射外目录，不覆盖现有文件；
  收据错误不变成 missing，哈希失败不发布，renderer 不能提供本地源路径。
- 同步进度只观察状态，不参与收据/基线。Go 私有 IPC 的 progress=true 为可选，100ms
  合并快照；Rust Channel 一条未 ACK 加一个最新值，ACK 限定原生任务 ID/序号。取消/退出
  登录关闭转发，Vue 代次丢弃旧事件。传输读满不等于已发布，N/N 操作不等于基线已提交。
- 本地同步 schema 5 支持 archived、逐文件选择、abandoned 未知结果与本地/远端清理审计；schema 1/2/3/4
  迁移保留设备/记录，旧 sidecar 拒绝重新打开 schema 5。远端清理先持久化 retiring，成功后记 retired，
  不修改基线。当前绑定有 pending 或历史为 replan/abandoned 时禁止；只允许全部 verified，或由 finish
  及有效核验摘要证实完成的 started。旧能力不发送 storage/retire 请求，身份变化不发送旧操作 ID；失败
  重新加载 revision 并预览续做，无自动重试。原本无恢复引用的历史也必须所有远端操作 retired 才可删除，
  避免丢失回收入口。解绑须核对 revision、拒绝 pending，仅归档不删文件/旧基线/历史；新绑定
  不继承基线。活动映射按实例或同 URL 排除重叠，不能换 server_id 绕过旧 pending。
- 同 URL/认证用户可以发现本机旧实例记录；身份变化时只允许历史/本地副本恢复，禁止将旧
  远端恢复引用发往新实例。历史目录仍排除为导出目的地，归档仍计容量，移动副本不自动定位。
- schema 10 仅新增项目/终端表，Store.Delete 同事务清理。回退须兼容备份；不得改变旧账号绑定。
- 回归：`go test ./internal/store ./internal/server ./internal/dockerx`；真实 Linux PTY/tmux 用
  `AGENTBOX_CLIENT_TEST_IMAGE=<client.Dockerfile 镜像> go test ./internal/server -run TestClientTerminalsContainerLive`。
  原生桌面 smoke 有 legacy/projects 两种合成模式；`TestDesktopSyncNativeSmoke` 通过
  AGENTBOX_SYNC_SMOKE_BINARY 指定显式测试包，使用真实 Go 路由和私有 sidecar 验证同步/
  恢复 UI。临时目录注入仅编译进 desktop-smoke，不能进入正常 picker 路径或接受 renderer
  提供目录。此服务端测试包不能在 Windows 构建；平台、真实 picker 与安装验收另行记录。

### 文件/共享目录

- 默认操作为会话 `workspace`；`?scope=shared` 操作用户级共享目录（挂载到所有会话容器 `/shared`）。
- 上传落在 `?path=` 指定的子目录（前端传当前浏览目录，服务端用 `safefs.Root.Sub` 逐级固定，拒绝符号链接）；
  `clear=1` 只清空这个目标目录，前端只在「⋯ → 清空当前目录后上传」并二次确认后才带它。
- 上传支持普通文件与 `.zip/.tar.gz/.tgz/.tar`；一律在容器挂载外的 staging 完整验证，
  `archivex.ExtractRoot` 限制解压量并拒绝路径逃逸，再用目录句柄合并；属主通过
  `ChownRoot` 调整为 1000:1000。合并不是跨目录事务，遇到冲突/磁盘错误可能部分完成。
- 新建文件走 `POST files/create`（`safefs.Root.CreateFile`，O_EXCL），同名返回 409；不要用编辑器的 PUT 新建，它会覆盖。
- 复制走 `POST files/copy`（`files_copy.go`）：先核对剩余空间，在容器挂载外的 staging 完整复制，再不覆盖地重命名到位，
  同名加「 (2)」；目录内的符号链接原样重建、不跟随，管道/套接字跳过并计数，请求取消就中止并清理。`archive?path=` 只打包一个文件夹。
- 列表排序在 `file-sort.ts`（图片翻看共用），选中在 `file-selection.ts`；剪贴板、拖动、快捷键在 `files.ts`。快捷键一律先过
  `filesFocused`（文件页可见、没有弹窗、不在输入框里）。复制时同时把路径写进系统剪贴板，粘贴事件带文件就上传，否则粘贴本页复制的项。
- 右键菜单是 `menu.ts` 的 `openContextMenu`，项目在 `files.ts` 的 `entryMenu` / `newItems`。图片翻看在 `preview.ts` 的
  `gallery`：同目录、按列表顺序，只留当前和左右各一张，`seq` 防止慢图盖住新图；左右按钮到头用 `aria-disabled`
  而不是 `disabled`，否则刚点过的按钮丢焦点后方向键失灵。回归 `scripts/test-file-manager.mjs`（`browser.file-manager`）。
- 文件路径必须经 `safefs` 目录句柄访问；禁止恢复「Lstat 校验后返回绝对路径再调用
  os.Open/WriteFile」的写法。读取只接受普通文件，保存通过随机临时文件原子替换，
  保留权限位、避免覆盖原硬链接 inode。边界与已迁移入口见
  `docs/architecture/filesystem-boundaries.md`。

### 变更审查（Git）

- `internal/server/git.go` 负责 HTTP 与仓库选择；`internal/gitx` 通过 `dockerx.ExecCommand`
  在会话容器里以 uid/gid 1000:1000 执行 Git。**禁止回退宿主机 Git**：仓库 hook、
  过滤器等是用户代码，曾确认宿主机 root 的 commit 会执行用户仓库 hook。
- Git 请求通过 `prepareGitSession` 按需启动空间，先检查与终端一致的额度拦截，
  并持有活动引用避免空闲回收。文件查看/下载仍可独立使用。
- Git 命令由 argv 传入，容器内用 `timeout` 限时 15 秒、再给 2 秒终止宽限；Docker
  exec 断连不会杀进程，不能只依靠请求 context。stdout 上限 4 MiB，超限明确报错。
- 网页 Git 使用清理后的环境，不注入账号/代理凭证；禁用 hook、fsmonitor、签名和
  自动维护，需要 hook/签名时用户可在终端操作。容器里的已有凭证仍可被用户代码读取。
- **必须挡住 git 的向上仓库发现**：`data_dir` 通常就在服务端自己的 checkout 里
  （默认相对路径 `data`），workspace 自己没有 `.git` 时 `git -C <ws>` 会一路向上找到
  **服务端仓库**——曾经的表现是每个会话的「变更」页都显示 agentbox 自己的改动，
  而「提交」会把服务端仓库整棵工作树 `add -A` 进去。`.gitignore` 里的 `/data/` 挡不住，
  ignore 只管文件跟不跟踪，不管仓库发现。两道防线：`repoRoots` 只认真实存在 `.git`
  的目录，`gitx` 再用容器内的 `GIT_CEILING_DIRECTORIES`（**必须绝对路径**）
  把发现范围钉死在目标目录。
- **工作区根几乎从来不是仓库**，项目一般 clone/解压在子目录里，所以 `repoRoots` 往下
  找两层（跳过隐藏目录与 `node_modules`/`__MACOSX`/`vendor`，符号链接目录不跟随），
  返回相对 workspace 的斜杠路径列表（`""` = workspace 本身），多个时前端下拉切换。
  接口的 `repo` 参数只接受这个列表里的值：**写操作（commit/discard）遇到不认识的
  `repo` 一律报错，不能回落到别的仓库**——用户选的是 A，别把 B 给提交了。
  status 是读操作，可以回落到第一个并把权威列表带回去让前端重新对齐。
- 变更列表与 `?path=` 都是**相对仓库根**，不是相对 workspace。
- 右侧支持「差异 / 完整内容」两种视图：新文件（`??`）相对 HEAD 根本没有 diff，
  只能走 `git/file` 读工作树里的内容，所以选中新文件时默认就是完整内容视图，
  「差异」按钮置灰；删除的文件反过来（没内容可读，只有 diff）。`git/file` 通过
  `safefs` 固定目录句柄读取普通文件，并按 `maxFileViewBytes` 拒绝大文件、
  按 NUL/非 UTF-8 拒绝二进制——它渲染成一个个 DOM 行，不能由着文件大小来。
- `status` 必须带 `--untracked-files=all`：默认口径会把整个未跟踪目录折叠成一条
  `dir/`，用户看到的是「.claude/」而不是里面那个新文件，单文件的 diff 和丢弃都无从下手。
  代价是未跟踪的大目录（没 gitignore 的 node_modules）会撑爆列表，所以服务端按
  `maxStatusFiles` 截断并回 `truncated`。
- Git 全局配置隔离使用 `env -i`、`GIT_CONFIG_GLOBAL=/dev/null`、
  `GIT_CONFIG_NOSYSTEM=1` 和 `-c core.excludesFile=/dev/null`。仓库自己的 `.gitignore`
  与 `.git/info/exclude` 照常生效；`GIT_LITERAL_PATHSPECS=1` 保证文件名不被当成通配表达式。
- 写操作由容器用户执行，不再用宿主机递归 chown 修补属主。无 HEAD 的新仓库 diff
  使用 `--cached`；Docker、启动等其他错误必须向用户报告，不能回空 diff 掩盖。
- `discard` 先用 `ls-files` 判断是否含已跟踪文件，需要时执行 `checkout HEAD -- <path>`，
  成功后才 `clean -fd -- <path>`；仅未跟踪文件跳过 checkout。破坏性操作，
  前端有二次确认。

### Git 远程连接

- 侧栏「Git 管理」（与使用记录、系统设置并列）进入独立 Git 管理页（`#/git/guide|profile|connections`）。`git-management.ts` 管分区与说明，`git-surface.ts` 管页内详情及清理；工作空间的远程操作仍留在空间内。切换分区、离页或退出登录时清理表单和记录轮询；身份、连接异步响应需校验登录 token 与挂载状态。

- 用户私有 HTTPS 连接独立于 Agent 账号池；入口 `/api/git/connections`，账号与绑定持久化在 SQLite schema 5。创建空间可选 `git_connection_id`，省略采用用户默认，空串表示不绑定。
- Token 由 `internal/gitaccess.Vault` 加密保存；主密钥在 `data/git-secrets/master.key`，不可放进会话挂载或模板。系统备份/恢复必须验证密文能由配套密钥解开，不可把缺密钥当成自动生成新密钥的机会。
- Git 执行留在容器；HTTPS smart HTTP 通过 `gitaccess.Grant` 按次转发，长效 Token 不交付容器。只读仅 upload-pack；写 grant 校验 old/new/ref，禁止多 ref/删除，且每次请求重查连接修订和启用状态。
- `push-preview` 与 `push` 分开；推送必须核对预览的分支/本地 SHA/远端 SHA，并检查快进关系。`pull` 只快进、要求工作区干净；不自动 stash/rebase。绑定 URL 改变需重新绑定，不能按域名轮试账号。
- 当前网桥复用 proxy_bridge 主机配置并分配临时端口；network 指定直连/用户隧道和专用 CA，绝不回落其他路由。SSH 使用服务端 Go SSH + 固定主机公钥，长效私钥不交付容器；native Git grant 继续约束 push old/new/ref。完整进展见 `docs/architecture/git-management.md`；本机 Git smart HTTP fixture 不等于 Linux Docker 验收。

- Git OAuth 应用在 config.git_oauth_apps，经 mutate/persist 同步保存；secret 为 Vault 密文，不能通过 GET 下发。state/PKCE/verifier/Cookie/原登录 token 短时绑定，回调不能用查询参数指定用户。刷新按连接串行，重新授权需原应用/修订且保留连接 ID；撤销区分本地停用与上游成功。
- Git 审计 schema 6 增加 finished_at，重启残留 running 标记 interrupted_unknown；历史未量过的结束时间留空。活动查询/取消按 actor 硬隔离。Docker Git 使用 python3 -I 监督进程组，取消先 EOF，再等待 TERM/KILL 收尾；不能以网络断开证明远端回滚。

- Git network 是连接/OAuth 应用不可变身份，schema 7 保存并加入密文认证数据；备份必须按 schema 兼容验证，不能用新 AAD 去解旧无 network 的密文。公司 CA 只影响该连接的 TLS trust，不能关闭域名/证书验证。OAuth 交换/续期/撤销使用授权用户自己的路由。

- 分支动作必须核对 expected_head/expected_branch/target_head，创建/切换要求工作区干净；删除先检查目标是当前 HEAD 祖先，再用 branch -d，禁止 force 删除或自动 stash/rebase。分支列表取 for-each-ref，最多 500 条，纯本地不 fetch。

- PR/MR 客户端只根据已绑定仓库构造 GitHub/GitLab API URL，不跟随 redirect；查询/预览不创建，确认再 POST，未知结果不得自动重试。GitLab API scope 由用户单独勾选，SSH 需同平台 HTTPS API 连接。当前只支持同仓库分支，服务端重新核对 HEAD/目标 SHA 和重复请求。
- 网页 Git 网络操作走后台：POST 带 `X-Git-Async: 1` 时 `gitOperation` 在 `spawn` 里跑原处理器（`WithoutCancel` + `workContext`，可经 cancel 接口取消），回 202，结果由 `GET /api/git/operations/{id}` 取（查询恒为 200）；Git 导入同理并持有 `creationWork`。原因：经隧道的内网大仓库要几分钟，而 Cloudflare 单次响应约 100 秒且会替换源站 502/504 正文。所以上游失败用 `gitUpstreamStatus`（424），别改回 502；终端网桥与旧客户端仍同步。单条网络命令上限 `gitx.NetworkTimeout`（30 分钟），容器 `timeout`、HTTP/SSH 网桥与处理器期限要一起改。GitLab 连接的仓库地址由 `gitRepositoryURL` 补 `.git`（项目页地址会被重定向，网桥不跟随）。
- Git 共享 ACL（schema 8）仅管理员自己的 PAT/SSH，可按用户只读/写；OAuth 私有。使用入口走 GitConnectionFor，管理仍走所有者 GitConnection；不得因为 admin 角色绕过私有账号。共享执行 actor 和凭证 owner 分开，路由/审计按 actor，AEAD 身份按 owner。撤权增修订、清默认但保留失效绑定；删除用户清名单，重建同名不继承。

### 附件与清理

- 粘贴图片/附件落在用户共享目录的 `.images/`、`.file/`，48 小时 TTL。
- `cleanExpiredImages` 删除前会扫描该用户全部线程转录（`chats/*.jsonl`）
  收集仍被引用的文件名并跳过它们——历史对话里的图片不该随时间烂掉。
  为省开销，只有存在过期候选时才读转录。

### 空闲休眠

- reaper 停机时写 `stop_reason="idle"`；用户手动停止与再次启动都会清空该字段。
- 前端据此把「休眠」与「已停止」分开展示，并在发消息时自动重连唤醒
  （chat WS 的 `startSession` 是幂等的）。

### 账号出口 IP 代理

`internal/config`（代理池 schema + 账号 `proxy_id`）+ `internal/server/proxydial.go`
（socks5 / http CONNECT 拨号）+ `proxybridge.go`（容器侧桥接与 env 注入）+
`proxies.go`（管理接口）。前端在 `web/src/proxies.ts`。

- **为什么要有本地桥接，而不是把 socks5:// 直接塞给容器。** 代理池基本都是 SOCKS5，
  但容器里的 claude 是 Node/undici，`HTTPS_PROXY` 只认 http(s)——给它 socks5:// 它
  **不报错、直接忽略**，照原样打官方接口。表现是「配了代理但 IP 没换」，且没有任何
  日志。codex 是 Rust reqwest 认 socks5，两个 CLI 行为不一致。所以服务端在网桥网关
  上起一个普通 HTTP 代理（`proxy_bridge.bind`，默认 `172.17.0.1:1081`），容器只说
  HTTP 代理协议，SOCKS5 那段由 `dialThrough` 走完。
- **注入的是全局 `HTTP(S)_PROXY`，且大小写各一份。** curl 只认小写 `http_proxy`，
  Node/Go 读大写；只给一半的后果是部分请求悄悄走了服务器自己的 IP，而不是报错。
  变量名列在 `proxyEnvNames`，`tmuxEnvSync` 靠它在解绑后清除终端里的残留值——
  加变量必须同步这个列表。这与隧道**刻意不设全局代理**的取向相反：隧道是「按需访问
  内网」，这里是「这个账号的一切请求都必须从这个 IP 出去」。
- **全链路 fail-closed。** 代理停用 / 悬空 / 桥接没起来时，`proxyEnvList` 照样注入、
  `bridgeAuth` 返回 502、`acctClient` 直接报错。**不要改成回落直连**：直连等于把
  服务器真实 IP 交给 provider，正是绑代理要防的事，而且是静默发生的。
- 桥接的账号口令是 `auth_token` 对账号 ID 的 HMAC（`proxySecret`），不落盘。没有它，
  同一台机器上任何容器都能白嫖别人账号的出口 IP。轮换 `auth_token` 会一起换掉。
- 服务端自己发的官方请求（OAuth 换令牌、profile、Key 探测）走 `acctClient`，
  与容器同一个出口。登录来源 IP 和推理请求 IP 对不上是订阅号被风控的典型形状。
- 域名一律在代理侧解析（socks5h 语义 / CONNECT 请求行），不在服务端本地解析——
  否则 DNS 查询会从服务器自己的解析器漏出去。
- 删代理会连带解绑账号，且在**同一次 mutate 里**完成：留下悬空的 `proxy_id` 会让之后
  任何一次配置写入都卡在校验上，那时已经看不出是哪一步埋的。

### 受限出网

- `container.egress`：空/`open` 是历史行为；`restricted` 由 `internal/server/egress.go` 在网络钩子（`workspaceNetwork`，先锁出网再起透明辅助进程）里调用 `dockerx.LockEgress`：一次性 NET_ADMIN 容器共享工作空间网络命名空间，用网络辅助镜像里的 `sh` + `iptables-restore` 执行 `netaccess.EgressScript`，规则文本由 `netaccess.EgressPolicy.Rules` 生成。复用镜像而不加子命令，是为了不重建镜像就能上线。
- 透明模式的 nat OUTPUT 把 agent 的 TCP/DNS REDIRECT 到 127.0.0.1，但 filter OUTPUT 里这些包的出接口仍是原来的（不是 lo），所以 `ABX_EGRESS` 必须有 `-d 127.0.0.0/8 -j RETURN`（IPv6 `::1`），只写 `-o lo` 会把透明空间的全部连接和 DNS 拒掉（2026-10-23 生产事故，约 1.5 分钟）。命名空间测试要带上这条 REDIRECT。
- 规则对命名空间内**所有 UID** 生效（含透明辅助进程）：它的隧道流量去控制端口（已放行），直连回落按设计失败。不要改成只匹配 UID 1000。
- 已锁状态按「容器 ID → StartedAt|规则哈希」缓存在内存；Docker 每次启动容器都新建命名空间，StartedAt 变了就重装。`networkLoop` 在 restricted 时也运行，负责给切换前已运行的空间补锁并清理缓存。
- 放行端点来自 `egressPolicy`：代理桥、隧道（启用时）、网络控制（透明时）、模型网关、用量回传（未停用时）的广播地址和端口，外加 `proxy_bridge.dynamic_ports`。**新增给容器的宿主机监听必须加进这里**，按请求开的临时监听用 `s.listenDynamic`，不要再 `net.Listen(host:0)`。
- 未绑代理的账号在 restricted 下也注入代理变量，`bridgeAuth` 返回 `directProxy`，`dialThrough` 走 `dialPublic`：服务端解析后只拨公网地址（`publicTarget` 排除私网/保留/嵌 IPv4 的 IPv6 前缀和本机网卡地址），且拨检查过的 IP，防 DNS 重绑定。`container.unbound_egress=none` 时改为 502 拒绝（`UnboundServerDirect` 为假），用于连服务器出口 IP 都不暴露的场景。开放模式下未绑代理仍是 502，不变。
- `container.egress_exempt_users`：名单内用户的空间 `ensureEgress` 直接返回、`proxyEnvList` 按开放模式处理。`ApplySettings` 整块替换 `container`，所以补丁里该字段为 nil 时保留旧名单、非 nil（含空列表）才替换——给 `ContainerLimits` 加字段时同样要考虑旧前端保存会不会把它冲掉。该结构体含切片，不能再做 map 键或用 `==` 比较。
- 本地无 Docker 时，可用 `unshare -rn` 建两个网络命名空间（一侧当宿主机、一侧当工作空间），在 Alpine 的 iptables 根文件系统里跑 `EgressScript` 做真实验证；生产镜像是 alpine + iptables（nft 后端）。

### 内网隧道

- `tunnel.transparent` 未指定时默认 true，JSON 必须保留显式 false（不能 omitempty），保证兼容模式保存后不会重载成透明模式；客户端同样默认 true，CLI 用 `--transparent=false` 选择兼容。总开关 disabled 时不启动辅助网络。
- `tunnel.transparent` 启用工作空间透明 IPv4/TCP：`internal/netaccess` 管理规则、虚拟 DNS 与辅助进程，`internal/server/netaccess.go` 管理按用户策略和按空间认证的控制端口，`internal/dockerx/netaccess.go` 管理无用户目录挂载的网络辅助容器。仅辅助容器有 NET_ADMIN，Agent 仍为 UID 1000。
- 客户端 `--transparent` / 面板开关通过能力协商上报规范化放行规则。透明授权仍由客户端白名单最终检查；账号 HTTP 桥接必须按实际工作空间归属选择隧道，不能仅按共享账号分流。
- `self.abox-link:<端口>`（`tunnel.SelfHost`）是 abox-link 本机的保留名：服务端当普通域名分配虚拟地址，客户端 `resolveAndCheck` 只认带同一端口的 self 规则并改拨 `127.0.0.1`，不查 DNS、不被网段规则命中；`splitRule`/`ParseWhitelist` 拒绝不带端口的 self 规则。客户端在 `X-Abox-Link-Features: self-target` 上报能力，状态接口返回 `client_self_target`。设计见 `docs/architecture/remote-host.md`。
- `data/users/<user>/network.json` 保留历史捕获目标与不复用的域名虚拟 IP。掉线、规则撤销、服务重启不能删除捕获规则后静默直连。透明模式退出前停止空间，让网络命名空间重建；不要热清空规则。
- 透明模式不依赖说明文件或专用代理 env；旧客户端仍保留兼容代理。配置、部署和验收见 `docs/architecture/transparent-network.md`、`docs/networking.md`。真实合成容器测试用 `scripts/test-transparent-network.py`。

- 管理端开启 `tunnel.enabled` 后，`applyTunnel` 热启动/停止/重绑 SOCKS5 代理；绑定失败只记错误，不打垮主服务。
- abox-link 通过 `GET /api/tunnel` 拨入，服务端以 yamux client 维持连接；每个用户一条隧道、一份稳定 SOCKS secret。
- 隧道本身不设置全局 `HTTP_PROXY`（账号出口代理另有该变量）；兼容模式在 exec env 注入 `AGENTBOX_INTRANET_PROXY` / `AGENTBOX_INTRANET_MAPS`，由 agent 按需使用。服务端与客户端均启用透明模式时，不依赖且不注入这组专用变量。
- exec env 只到达 exec 出来的那个进程。终端附着的是常驻 tmux，已有会话的 shell 是更早的
  exec fork 出来的，所以 `termCommand` 在 attach 前用 `tmux set-environment -g` 把当前
  env 镜像进 tmux 全局环境（隧道变量缺失时 `-gu` 清除）——否则「会话先开、隧道后连」时
  终端里的 agent 永远看不到代理变量。运行中的窗格改不了，须重连后新开 tmux 窗口；在旧 Shell 内仅重启 agent 仍会继承旧环境。
- 端口映射按来源 IP 鉴权：只有属主用户自己的容器（和宿主机）能连映射端口。

### 登录与活跃

- 「系统设置 → 登录与活跃」（`server/login_activity.go`、`store/login_activity.go`，前端 `features/settings/user-activity.ts`）。读接口 `GET /api/user-activity`、`GET /api/login-events` 全部走 `s.admin`；不要把这些字段加进 `/api/me` 或任何普通用户能读到的接口，用户看不到自己的记录是需求本身。
- 登录记录：每发放一个登录令牌记一行（密码登录 `password`、桌面端配对 `desktop`、abox-link 配对 `abox-link`），新增发放令牌的路径要补 `recordLogin`。失败的登录不记，用户名框里可能是输错位置的密码。写失败只打日志，不挡登录。IP 取 `clientIP`，保留 180 天（`tokenJanitor` 顺带清理）；删除用户时一并删除，同名新账号不继承。
- 最后活跃 = 用户最后一次在网页上点击或输入，所有页面都算。只认浏览器的真实事件：`human-activity.ts` 在 `document` 捕获阶段监听 `isTrusted` 的 pointerdown/keydown/input/paste/drop，经 `POST /api/me/activity` 上报（不走 `api()`：不闪进度条、失败不打扰用户）。**不能**改用业务信号：Agent 流式输出、终端里跑命令都不是人在操作；xterm 的 `onData` 尤其不行，程序查询光标位置、设备属性时它会自动应答，焦点、鼠标上报同样走这条路。每个标签页 15 秒最多报一次（窗口内的操作在窗口结束时补报，时间最多晚一个窗口），服务端每用户再限 10 秒一次写库（`activityGate`）。上报值由浏览器决定，用户可以自己伪造，只能当参考，不是审计证据。滚动、鼠标移动不算；iframe 里的操作（HTML 预览 `#fv-frame`）事件传不出来，也不算。桌面客户端（`desktop/`）有自己的界面，还没有上报。回归 `scripts/test-user-activity.mjs`、`scripts/test-human-activity.mjs`、`TestActivityReportRecordsTheTokenOwnerAndAnswersNothing`。

### 系统通告

- 单条全站横幅（`internal/announce` + `server/announcement.go`，前端 `announcement.ts` 横幅、`announcement-admin.ts` 设置页，用户文档 `docs/announcements.md`）。存 `<data_dir>/announcement.json` 而不是 SQLite：一条记录不值得一次 schema 迁移，迁移会让回退旧版本先得恢复备份。文件**刻意不进系统备份**，恢复不能带回过期的「即将发版」。
- 写入方有两个：网页 `PUT/DELETE /api/announcement` 与宿主机 `agentbox announce`（给 `release.py`，不需要登录）。服务端 `announcementLoop` 每 3 秒比对文件摘要，任何写入方的变化都经 `usageLiveHub.announce()` 推 `{"type":"announcement"}`；网页写入时立刻推一次。不要另开推送通道。
- `/api/usage/live` 因此在登录期间常连（`announcement.ts` 用 `watchUsageLive("announcement", true)` 占住）；`usageLiveHub.online()` 的连接数就是「开着的页面数」，系统通告页的在线列表来自这里。推送只带类型，用量与通告各自按 `usage`/`announce` 标志发送，只有通告变化时不能发空的 usage 通知（`take()` 返回三元组）。
- 「升级完成」只在服务启动时由 `Service.Complete(buildinfo.Version, startedAt)` 判定：发布早于本次启动、版本与 `from_version` 不同（没有 `from_version` 时以启动晚于 `starts_at` 为准）。完成后保留 10 分钟（`CompletedVisible`）；从未完成的发版通告在计划时间 24 小时后不再返回（`StaleAfter`），由 `Visible` 在读取时判断，不改文件。
- `release.py activate --announce-minutes N`：先跑 `compatible`，再用**目标版本**的二进制 `announce --release --from-version <current/build.json 的 version>`，sleep N 分钟后再 `compatible` 一次。停服务之前的任何异常（含 Ctrl+C）都 `announce --clear` 后再抛出。目标二进制写文件、旧服务读文件，所以文件格式（`version:1`）只能向后兼容地扩展。
- 「现在重启会影响谁」= 在线连接 + `workspace.Activity.Snapshot()`（holds 即挂着的终端/对话连接）+ `store.ActiveChatTurns()`（accepted/starting/running 的网页回合）。终端里 CLI 自己跑的任务看不到回合，只体现在 holds 与最后活动时间上。
- 隐藏带 `.btn` / `.field` 等自带 `display` 的元素要用 `.hidden` 类，`hidden` 属性会被覆盖；横幅本身用 `.announce-bar[hidden]` 显式处理。

### 扩展（Extensions）

- 设计、已定决策与 P1 实施记录见 `docs/architecture/extensions-spi.md`。界面叫「扩展」；「插件」专指 Claude Code 插件市场（`market.go`），不要混用。内网隧道刻意保持内嵌，不是扩展。
- SPI 核心（`extspi.Handler` / `Host`）不认识任何具体功能：钩子统一登记在 `extspi.Hooks()`（所需权限、分组、依赖的基础设施、可用的绑定方式），清单校验、启用检查、`requires` 与网关启动条件都从登记表读。宿主 `instance.go` 是与钩子无关的生命周期和通知队列（`notice`），模型钩子的分发、中断与流状态都在 `model.go`。
- 第三方代码不进服务端进程，不用 Go `plugin`。`runtime=builtin` 只给 `agentbox.*` 官方扩展；container 运行时与市场在 P3/P4，清单校验目前直接拒绝。
- 网络这一跳归宿主：扩展只拿授权数据（文字增量、加盐指纹），只能放行/拒绝/中断，错误码必须在清单 `errors` 里声明；协议错误由 `modelgw` 写，扩展不能拼 SSE。拒绝不带 `Retry-After`（Codex 会等冷却后重发）。不做自动续跑（已定）。
- 模型网关（`internal/server/modelgateway.go`，配置 `model_gateway`）是 `model.request` / `model.stream` 钩子的基础设施，不是扩展框架的一部分：只有已启用、且批准了模型钩子权限的扩展存在时才监听（`Host.Uses`），状态与独占连接开关在「系统设置 → IP 代理 → 模型网关」（`settingsView.ModelGateway` / `SettingsPatch.ModelGateway`）；扩展详情页只通过 `requires` 显示依赖状态。旧配置的 `extensions.gateway` 在 Load 时迁到 `model_gateway`。
- 只改道 Claude 与 Codex 的 API Key / 中转账号（`gatewayEligible`；Codex 由 `credentials.CodexUpstream` 从账号池判断并解析真实上游），Claude 订阅与 ChatGPT 登录不改道（已定）。`execEnv` 末尾 `modelGatewayEnv` 给两种 Agent 的 `NO_PROXY` 补网关主机，只给 Claude 改写 `ANTHROPIC_BASE_URL`；`modelGatewayEnvNames` 在 `tmuxEnvSync` 的清除列表里，解绑后新窗口不残留网关地址。Codex 的 base_url 在空间 `.codex/config.toml`：`credentials.codexSessionConfig` 在 `codexConnectionConfig` 之后换成网关地址（内置 `openai` provider 换成自定义 `agentbox`），写入点是 workspace 连接钩子（种子与 `SeedDefaultModel` 之后、运行中每次准入）、凭证播发、`applyExtensions` 后台对齐；credsync 只同步 `auth.json`。账号池文件绝不能写进按空间生成的网关地址。
- 网关路径 `/x/<空间>/<MAC>/<原路径>`，MAC 由 `auth_token` 派生（HMAC 域串仍是 `agentbox-extension-gateway`，改了会让运行中 CLI 持有的地址失效）；每个请求重查 `sessionAccount`，上游按当前账号解析，出口与 `acctClient` 同规则（绑定代理不可用 → 502，不回落直连）。默认 `172.17.0.1:1083`，与隧道 1080、代理桥 1081、透明网络控制 1082 错开，`validateModelGateway` 拒绝冲突。网关起来后不随停用关闭：老 CLI 还拿着地址，此时只转发不检查。`model_gateway.dedicated_connections` 让每次上游请求独占 HTTP/1.1 连接（`modelgw.DedicatedTransport`），传输缓存键含此开关。错误码前缀 `model_gateway_`。
- 作用范围 `bindings`：`none` / `all` / `selected`（`accounts` 与 `users` 命中其一），旧值 `accounts` 在 Load、`SetExtension`、`Normalize` 处改写成 `selected`。清单 `bindings` 声明可用维度，且必须被它每个钩子的 `HookSpec.Bindings` 支持（模型钩子只能按账号）。删账号在同一次 mutate 里剪掉绑定，删用户由 `users.go` 调 `PruneExtensionUser`。
- 事件钩子：`workspace.lifecycle` 由 `workspace.Service.SetLifecycleHook` 报告（只报真实状态变化：冷启动才算 started，停止前须在运行；隐藏的委派跑腿空间不报，钩子在空间锁内调用、不能阻塞），`chat.turn.ended` 由 `chat.Runtime.TurnEnded` 在用量 flush 之后报告（委派跑腿回合不报）；服务端在 `extension_events.go` 转成 `Host.Emit`，宿主按订阅、权限与绑定投递，`eventNotice` 进实例队列，满了丢弃并写日志，没有失效策略。启用扩展只要求至少批准一个钩子的权限。`agentbox.webhook` 是官方内置、允许出站的扩展，URL 常含机器人密钥，日志与错误里不能出现 URL（`url.Error` 只保留原因）。
- 失效策略默认放行（已定），必须在扩展页可见；`fail_closed` 时网关没起来也照样改写，让请求失败而不是绕过检查。中断/拒绝记录 P1 只在内存（最近 200 条）。
- 设置走 `Host.Normalize` → `Config.SetExtension(expected_revision)` → `applyExtensions`；`extensions` 段必须随 mutate/persist 保留。新增官方扩展：`internal/extension/builtin` 加清单 JSON 与 `extspi.Handler`（并发安全；订阅了哪组钩子就实现对应接口，如 `extspi.ModelHandler`，宿主在 initialize 时核对）并登记进 `All()`，清单过 `ParseManifest`，测试里用 `PipeBuiltins` 再跑一遍 NDJSON 一致性。
- 回归：`go test ./pkg/modelgw ./pkg/extspi ./pkg/loopguard ./internal/extension/... ./internal/config`、`go test ./internal/server -run 'Extension|ModelGateway'`、`race.extensions`、`browser.browser`（含 `scripts/test-extensions.mjs`）。真实 CLI 验收是 `cli.model-gateway`（`AGENTBOX_GATEWAY_CLI_TEST=1`，本机 claude/codex 经真实网关打合成上游）；指纹不计顶层 `stream`/`max_tokens` 等投递字段，否则 Claude Code 中断后的非流式兜底会绕过冷却，改指纹规则须重跑它。从独立 `abox-loop-guard` 迁移的步骤见 `docs/loop-guard.md`。

## 代码约定与注意事项

- Go 版本见 `go.mod`：当前 `go 1.26.11`。提交前至少跑 `go build ./...` 与 `go test ./...`。
  这个补丁号不是随手写的：CI 的 govulncheck 用 `go-version-file: go.mod` 决定用哪个
  工具链，stdlib 漏洞（`crypto/tls`、`net/http`、`net/url`、`encoding/asn1` 那批）只能靠
  抬这一行修——它们没法进豁免清单。宿主上的 go 比这行旧时，`go build` 会按
  `GOTOOLCHAIN=auto` 自动下载对应工具链，所以生产机上不必手动升级 `/usr/local/go`，
  但机器得能连 proxy.golang.org。
- 现有测试集中在 `internal/agent`、`internal/linkapp`、`internal/server`、`internal/store`、`internal/tunnel`；`dockerx`、`config`、`gitx`、`archivex`、`safefs` 也有测试。文件安全改动须跑链接替换、归档与播种回归。
- 配置变更是“副本上修改 → 校验 → 原子写盘 → 替换内存状态”的模式；不要绕过 `Config.mutate` 直接改字段。
- SQLite 变更走 `internal/store/migrations.go` 的连续版本迁移与 migrations/*.sql，事务内更新 user_version；先拒绝高版本，再迁移，不能再靠忽略 duplicate column 错误补列。旧未版本化库由基线迁移检查列后补齐。
- 前端不要用原生 `alert/confirm/prompt`：用 `util.js` 的 `askConfirm`/`askPrompt`
  （Promise 化的自定义对话框）或 `toast`。
- 弹窗按 `.dlg-head` / `.dlg-body` / `.dlg-actions` 分段（可包在 `<form>` 里）：`dialogs.css` 据此把弹窗排成纵向 flex，
  只有 `.dlg-body` 出滚动条，其余兄弟节点（标题、说明、底部按钮、状态行）固定。新弹窗——包括 TS 里拼出来的——照此分段；
  缺 `.dlg-body` 的弹窗会退回整体滚动，标题随内容滚走。改内边距要设 `--dlg-pad-y` / `--dlg-pad-x`：表头靠它们铺满顶边成一条
  色带（`--dlg-head-bg`，取 `--panel-2` 压淡，玻璃风格用满色；MCP、文件预览表头同用），正文靠左右值把滚动条拉到弹窗边缘。
  标题下的一行说明放进表头的 `.dlg-title-block`，和标题一起留在色带里。
- 令牌只在 GET 请求接受 `?token=`（WS 升级与下载直链需要）；写操作一律走
  `Authorization` 头，别在新接口上放宽这一点。
- API 增加路由时明确鉴权层级：公开、`s.auth`、`s.admin`、会话资源还必须套 `s.withSession` 做属主校验。
- 所有会话内文件/目录属主都要保持 `dockerx.AgentUID/AgentGID`（1000/1000），否则容器内 agent 用户可能写不了。
- 容器安全边界：非 root、`no-new-privileges`、内存/CPU/PID 限额、固定挂载 `/workspace`、`/home/agent`、`/shared`。不要轻率改挂载路径或容器用户。
- 主控制台前端是 TypeScript：源码在 `web/src/*.ts`，`npm run build`（tsc，无打包器）
  逐文件编译成 `internal/web/static/js/*.js`，产物提交进 git 并被 `go:embed` 吃进二进制。
  **改了 `.ts` 一定要重新 `npm run build` 并提交产物**，CI 会校验两者一致。
  刻意不打包：服务端启动时算内容哈希，把 `index.html` 的 `{{BUILD}}` 替换成 `/_v/<hash>/`
  前缀，其余模块靠原生 ES Module 的相对 import 继承该前缀（详见 `server.go` 的
  `staticHandler`），一个 .ts 对一个 .js 才能维持这套长缓存。
- 单选下拉统一走 `web/src/select.ts` + `css/select.css`：入口 `enhanceSelects()` 增强现有 `<select>`，原元素继续提供表单值与 `input/change` 事件。动态插入控件后调用 `enhanceSelects(root)`；代码赋值用 `setSelectValue(select, value)`，因为原生 `.value` / `.selectedIndex` 赋值不触发 MutationObserver。选项列表和禁用/隐藏属性变更自动同步，不要另写一套菜单。
- 自定义界面主题（`internal/theme` + `server/themes.go` + `web/src/themes.ts`）= 内置风格做底子 + 白名单令牌改写，不接受任意 CSS：控制台没有 CSP、令牌在 localStorage，CSS 也能外连、探测和伪造界面。取值走 `checkSafe` 字符集 + 函数白名单（无引号/反斜杠/分号/花括号，`var()` 只引用白名单令牌），服务端读回时同样复核；前端 `theme.ts` 与 `index.html` 首屏脚本再挡一道同一条规则。选中的自定义主题写成 `<html>` 内联变量并记 `data-skin-custom`，`data-skin` 仍是底子；`agentbox_skin` 存 `site:<id>`/`user:<id>`，整份缓存在 `agentbox_skin_custom` 供首屏。只有服务端成功返回的列表（authoritative）缺少所选主题时才落回琥珀，读失败/退出登录沿用缓存。全站 `data/themes.json`（管理员写）、个人 `users/<user>/themes.json`（删除用户时一并删除），都进系统备份。新增「十套都写全」的令牌须加进 `internal/theme` 的 `tokenList`（`TestTokenAllowlistCoversSkinTokens` 会查），同时在 `web/src/theme-tokens.ts` 补分组与三语说明（`test-themes.mjs` 核对两边一致）；动效、品牌色、色卡令牌刻意不开放。编辑器（`theme-editor.ts`）用 `theme.ts` 的 `setThemePreview` 把草稿写到整页做预览：不写存储、不改选择与明暗偏好，取消/保存/退出登录都必须撤掉；取值规则只认服务端 `POST /api/themes/validate`，前端不复刻一套校验。
- 图标统一管理（`web/src/icon-slots.ts` + `icons.ts` + `icon-manager.ts`，服务端 `internal/iconset` + `server/icons.go`）：代码与 `data-icon` 只写**位置 ID**，不写图形；新增用图标的地方先在 `icon-slots.ts` 登记（独立默认 `icon: "tabler:xxx"`，或 `base` 跟随语义位），新 label 补 en/zh-TW 动态词条，再跑 `npm run build`（会执行 `scripts/gen-icons.mjs` 生成 `icon-builtin.ts`）。`npm run test:icons` 查 `data-icon` 都已登记、base 无环、默认图形存在、翻译齐全。图形只来自 `static/vendor/icons/*.json`（`scripts/vendor-icons.py` 按 npm 锁定版本+integrity 生成，`--check` 可复核），渲染只建白名单元素、不走 innerHTML；`PUT /api/icons` 只收「位置→库:名字」并按库校验，`GET /api/icons` 不需登录（登录页也要用），覆盖存 `data/icons.json` 并进系统备份。
- **图标一律从图标库查询选用**（新增功能、页面设计、改版都适用）：要用图标时，先看 `icon-slots.ts` 里已有的语义位（无点号，如 `refresh`、`plus`、`search`）能否用 `base` 跟随；没有合适的，再到随仓库分发的图标库 `internal/web/static/vendor/icons/{tabler,tabler-filled,lucide}.json` 按名字和 `tags` 查（Tabler 优先，Lucide 补充，实心风格用 `tabler-filled`），选定后按上一条登记位置 ID。不要手写或内联 SVG path，不要用 emoji / Unicode 符号充当图标（照抄 CLI 输出的 `●`、`⎿` 这类文本字符除外），不要从 CDN、Figma 或其他图标集拷图形。库里确实找不到合适的，先说明并和用户确认，不要自己画。查询与图标管理页的搜索同一规则（名字或 tags 包含全部关键词），例如：

  ```bash
  python3 -c "import json,sys;[print(f,[n for n in d['icons'] if all(w in n or w in d['tags'].get(n,'') for w in sys.argv[1:])]) for f in ('tabler','tabler-filled','lucide') for d in [json.load(open(f'internal/web/static/vendor/icons/{f}.json'))]]" cloud upload
  ```
- 界面风格（`<html data-skin>`）与明暗（`data-theme`）正交。琥珀就是 `base.css` 的默认令牌；其余五种在 `css/skins.css` 各写全明暗两套，新增颜色令牌须十套都补（`scripts/test-skins.mjs` 查漏回琥珀）。风格专属形态在 `css/skin-effects.css`，选择器必须挂 `:root[data-skin=…]`。像素圆角写 `calc(Npx * var(--radius-scale))`，胶囊用 `--radius-pill`、大号圆形按钮用 `--radius-round`，否则直角风格收不成 0。压在正文上的层（弹窗、菜单、下拉、气泡、抽屉、吸顶表头、保存条）一律用不透明的 `--panel-solid`，不能用 `--panel`：玻璃风格的面板半透明，底下的字会透上来和上层文字叠在一起。玻璃只给弹窗/抽屉背后的遮罩磨砂，面板不挂 `backdrop-filter`，画布不做动画。手机端按钮不统一拉到 44px：普通按钮与桌面同为 38px，小按钮 34px，图标按钮点按区 36px（`actions.css` 的 `--action-size`）。偏好只存 localStorage（`agentbox_skin`），改键名或取值要同步 `index.html` 首屏脚本。
- 动效时长与曲线取 `base.css` 的 `--dur-fast/--dur/--dur-slow`、`--ease-*` 令牌，「减少动态效果」时令牌统一归零；只动 opacity/transform/translate，不过渡会引起重排的宽高。弹窗、弹层与页面切入用 CSS（`@starting-style` 进场；顶层元素的退场靠 `overlay` 离散过渡，只包在 `@supports (overlay: auto)` 里，否则不支持的浏览器关闭时会掉回文档流闪一下）。脚本挂载/摘除的节点（「⋯」菜单、提示条）用 `motion.ts` 的 `enter`/`leave`；每次轮询整列重建 DOM 的列表用 `ListMotion` 按 key 记开始时刻，重绘接着播、不重播。标签下划线、二级导航、分段按钮的选中块由 `ink.ts` 跟随 `.active` 滑动，模块照旧只切 `.active`；宿主变尺寸时直接落位不滑动。ResizeObserver 回调里不要同步改会影响布局的东西（排到下一帧）：改了被观察元素或其滚动溢出，WebKit 会报 ResizeObserver loop，浏览器回归把它当页面错误。终端与远程浏览器面板只淡入不位移。浏览器回归默认以 `reducedMotion: 'reduce'` 运行（`playwright-launch.mjs` 的 `reduceMotion`，新增启动处也要套上），动效本身在 `scripts/test-motion.mjs` 开着动效单独验收。
- 文档本身不滚动：`html, body` 是 `overflow: hidden; overscroll-behavior: none`（手机上拖顶栏或内层列表滚到头不再整页回弹、不触发下拉刷新），外壳 `.app` 定高、各区域用自己的滚动容器，登录页在 `.login` 内部滚。新页面不要指望 window 滚动（`scrollTo`、`window.scrollY` 恒为 0），长内容放进区域容器。主要的区域滚动容器在 `shell.css` 的一条规则里统一设 `overscroll-behavior: contain`：滚到头时在区域内回弹/拉伸，给用户「到头了」的反馈，又不串到外层；新增整页级滚动容器要加进这条规则，并同步加进 `responsive.ts` 的 `PULL_REGIONS`：内容不满一屏时浏览器没有原生回弹（真机上下拉毫无反应），由那里用 touch 事件让内容跟手位移、松手弹回；内容超出一屏时交给原生效果。手机上 `responsive.ts` 给外壳常驻 `.visual-viewport`，把它钉在 `visualViewport` 上（top/height 跟随），键盘弹出时顶栏不被推走（终端页另有 `.term-viewport`）；不要改回「innerHeight 比可视区域高多少」来猜键盘——2026-10 在真机 iPhone 上用这个判断，键盘弹出时没有识别出来，顶栏照样被推走。页面放大时不接管。
- 可滚动的弹层/列表不要在 `pointerdown` 上无条件 `preventDefault()`：Safari 26.5 起这会取消这次触摸的滚动。只对 `pointerType === "mouse"` 拦截。
- 获焦提示与按钮焦点环只给键盘操作：iOS / Safari 点按钮不获焦，随后 `showModal()` 或菜单用程序挪过去的焦点会被判成 `:focus-visible`（手指点开的弹窗，关闭按钮上带框带「关闭」气泡）。`modality.ts` 在 `<html data-input>` 记最近一次是键盘还是指针；新写「获焦就显示」的逻辑要同时核对 `keyboardInput()`。
- 窄屏顶栏的分区切换（系统设置 / Git 管理，`responsive.ts` 的 `mobile-section-menu`）是导航菜单，不是表单下拉：条目照桌面导航按钮生成，一次列全、竖屏不滚动，没有搜索框（获焦就弹键盘、把列表挤成一小截）。别把它并回 `select.ts`；分区多到一屏放不下时再考虑分组。
- 用户弹层的语言、风格各占一行（`pref-picker.ts`）：右侧是当前选择 + 向右箭头，展开后在这一行上方列出全部选项，同样不并回 `select.ts`（登录页语言仍用它）。菜单是弹层的子节点，鼠标移进去不算离开弹层；鼠标悬停展开、移出这一行与菜单收起，触屏点按开关，第一次 Esc 只收菜单。弹层里点过东西、或从展开的菜单移出后（`shell.ts` 的 `userMenuEngaged`）不再随鼠标移出收起，不靠焦点判断——Safari 点按钮不获焦。
- 前端类型约定：`web/src/types.d.ts` 是 API/WS 报文的接口定义，每个接口对应 Go 侧一个
  结构体，改服务端报文时两边一起改；`web/src/globals.d.ts` 声明 xterm/KaTeX 等
  `<script>` 引入的全局。两个纯类型文件用 `.d.ts`，不产生多余的 js。
  `util.ts` 的 `$()` 返回非空断言，需要具体元素接口时写 `$<HTMLInputElement>("id")`。
- 两套前端互相独立：主控制台在 `internal/web/static`（进 `agentbox`），abox-link 面板在
  `internal/linkapp/static`（进 `abox-link`）。改了面板要重跑 `scripts/build-clients.sh`
  才能让下载按钮发新版；主控制台不受影响，服务端也不用重启。
- 面板端口被占时，`RunPanel` 用 `/api/state` 的 `version` 判断：同版本交给已有实例并打开它的面板；不同版本（旧版没有这个字段，读到空串）不开浏览器，打印 `replaceNotice` 并等回车后退出。开浏览器会让旧面板盖住提示，看起来像新版没生效；别退回成一律交接。`--daemon` 不打印提示，交给操作系统重试。
- 改 abox-link 面板前先读 `app.js`：它按 id 直接抓 DOM（`wire`、`wire-rules`、`st-title`、
  `card-pair`、`allow-list`、`savebar` 等），并自己拼类名（`$("wire").className = "wire " + cls`）。
  动 `index.html` 结构时这些 id 必须留着，样式也别挂在被 JS 覆写的类上，否则轮询下一轮就被抹掉。
- 面板颜色一律走 `style.css` 顶部的令牌，别写死色值——浅色主题（`prefers-color-scheme`）
  只覆盖会变的令牌。琥珀分两支：`--amber` 画线与文字（浅色下压深才有对比度），
  `--accent` 是实心块底色（两个主题下都要够亮以托住 `--on-accent` 的深色文字），与
  `internal/web/static/css/base.css` 的约定一致。
- 会话镜像内禁用 CLI 自升级（`DISABLE_AUTOUPDATER=1`）；默认版本由 `images/agent/Dockerfile` 管理。网页「Agent 镜像更新」（旧名「客户端更新」）由 `internal/imageupdate` + `internal/dockerx/image_update.go` 执行，服务端生命周期内按系统时区每日调度；旧 `scripts/auto-update-image.sh` / systemd timer 仅供旧部署手动选择，网页管理时保持停用。
- `GET /api/updates/components` 仅管理员，只观察当前构建/schema、配置镜像标签与服务端桌面能力，最多 3 秒 Docker inspect；不访问发行/npm 源或运行 CLI。labels_only 不证明协议兼容，更不代表运行中空间版本；网页不能读取本机桌面安装版本。前端离开页面/退出必须作废请求，三个升级动作仍归原更新器。
- `image_updates` / `previous_agent_image` 必须进入 Config 的 mutate/persist；存量镜像先同版本压平（不启动/不挂载用户数据的临时容器），后续按 image-update-state.json 登记的不可变固定底座 ID 构建并保留浏览器环境，验证 CLI 版本及隔离合成行为、同步报告后通过 `SwitchAgentImage` 比较原镜像与策略再原子切换，不能覆盖构建期间的新设置。回退暂停自动更新。任务单飞、可取消、30 分钟超时，失败不切换、不全局 prune。状态落在 data_dir/image-update-state.json，含不可变 ID 关系、维护排程与回退暂停；不能清作缓存。每日维护可在关闭自动追新时同版本迁移，七天后仅定向回收登记的旧更新镜像，保护当前/回滚/底座及所有容器引用。完整流程和空间闸门见 docs/agent-image-validation.md。
- `config.json`、`accounts/`、`data/` 含密钥和运行时状态，已在 `.gitignore`；不要提交。
- 若改动影响用户可见行为、部署步骤、API 或配置字段，同步更新 `README.md` 与 `README_CN.md`，保持中英文内容一致（必要时也更新 `deploy/README.md`）。

## 开源重构

目标模块、运行目录迁移与逐阶段验收见 `docs/architecture/opensource-refactor.md`。
每完成一个实施单元更新记录，明确本地验证与 Linux Docker 实测的区别。

### 备份与恢复约定

- `agentbox backup` / `backup-verify` / `restore` 在服务初始化之前分流，不能为了备份调用 `store.Open`，否则会迁移正在备份的旧数据库。
- 数据库通过 modernc SQLite Backup API 取快照，只将临时快照切为 DELETE journal 模式，源库 WAL 不改。
- 默认系统备份含配置、数据库、全部凭证与双层模板；`--full` 再含 users 全量，必须取得 data_dir flock 并验证 Docker 中无运行容器挂载源目录。命令不自动停容器。
- Manifest 校验内容和元数据，符号链接不跟随；恢复仅允许不存在的新目录，配置中的 data_dir/credentials_dir 重写为恢复目录内相对路径。恢复目录发布使用不覆盖 rename，不能混入旧 WAL。
- `scripts/backup.sh` 只负责编排内置命令、SHA-256 文件、同类型轮转和可选 rsync；`AGENTBOX_BIN`/`AGENTBOX_CONFIG` 支持独立部署路径。仅用户已授权运行该脚本的远端传输时才使用 BACKUP_REMOTE。
- 验证：`go test ./internal/backup ./cmd/agentbox`、`scripts/test-backup.sh`；需要实际 Docker 检查时设置 `AGENTBOX_BACKUP_DOCKER_TEST=1`。同 daemon 上不能同时启动带相同 session ID 的旧实例与恢复实例。

### 首次使用与创建入口

- `GET /api/onboarding` 只读并按请求身份过滤，返回授权账号的最小字段及新空间默认模型；凭证存在不等于登录/模型可用，`can_create` 只表示有获准使用的支持账号，不作服务端准入凭据。
- `web/src/onboarding.ts` 由 app 生命周期初始化/清理；诊断观察仅在本次登录保留，普通用户不显示实例配置动作。离开空间回首页须发 navigation-changed，以同步 URL 和准备状态。
- 创建弹窗由 `features/workspaces/create.ts` 管理，不把状态再放回全局 S。打开/提交前刷新账号，无账号或读取失败禁止提交；仅一种可用 Agent 时自动选中。撤权不能静默换账号提交，退出清理草稿/账号选项，旧请求不得覆盖新弹窗。
- 创建流程使用 `PUT /api/session-creations/{request}` 的 schema 11 持久收据，按用户创建身份隔离；ID 与请求参数冲突必须拒绝，删除/放弃保留 tombstone，不能因重试分配新空间。浏览器会话存储只保存待确认 ID/创建参数，不保存文件、Git URL 或凭证。
- 项目上传在容器挂载外完整校验/计总大小，再不覆盖重命名到新目录；Linux chown 失败拒绝发布。Git 导入复用原 gitx/授权/审计链路，不增加宿主 Git fallback。每次导入另有持久 attempt 收据，running/uncertain 阻止新尝试，先查看文件再显式 review；不能把确认丢失当失败自动重跑。
- 创建/导入与会话销毁共用原生命周期边界；旧 POST /sessions 仍兼容但不声称具备新协议保证。构建产物、三语词典、browser.onboarding 和 Go/迁移/权限回归一起维护。
- 创建配置摘要的模型取收据保存的空间值，`container_resources` 只公开 CPU/内存/进程上限，表示当前新容器配置；不把它当作已有容器的实测值或每空间冻结值。摘要与收据返回值不一致时网页先停在核对状态，再允许导入。首任务引导只在用户点击后填入输入框、不覆盖已有输入、不自动发送；工作区 ZIP 显式固定 scope，不能随上次共享目录选择改变下载范围。

### 分层环境诊断

- `internal/diagnostics` 提供固定白名单的 passed/failed/not_checked 观察；不能根据配置、凭证或镜像存在声称模型可用。不得刷新 OAuth、启动容器、调用模型或修复现有文件。
- `check-config` 默认保持离线配置校验及 schema/compatibility 字段；只有显式 `--environment` 才访问 Docker 和临时写入探测。不得把扩展检查自动加入 release.py 的兼容校验；不创建数据目录/数据库、不执行迁移。
- `GET /api/diagnostics` 为管理员只读导出，`POST` 才执行独立临时文件探测。空间 `POST …/diagnostics` 严格按属主、持 workspace 锁做只读检查，授权失败不读取账号凭证；不能返回实例计数、路径、账号或其他用户信息。
- 临时探测使用固定 safefs 根和独立 `.agentbox-diagnostic-*` 目录；只对新文件验证 Linux 1000:1000 chown，失败如实报告。空间根目录元数据检查不替代文件全量权限/真实容器运行验证。
- `/diagnostics/ws` 和空间对应路径仅回复固定探测帧，仍需登录、同源/属主校验，纳入 server 生命周期；不能加入聊天房间或计费。服务端报告的 WS 保持未检查，浏览器收到匹配编号的响应后才记录 `client_checks`，日志 sent 不等于浏览器已收到。
- 网页诊断窗口负责请求取消和关闭清理，导出再次白名单过滤；词典/合成协议样本/构建产物同步。验证 `npm run test:diagnostics`、完整浏览器、Go diagnostics/credentials/server/cmd 及 Linux root/非 root 权限回归。

### 错误契约与关联 ID

- `internal/server/problems.go` 的 v1 错误保留 `error`，增补 `code/operation_id/hint/action/retryable`，公开消息和关联日志均走白名单，禁止拼接底层 err.Error/URL/路径/凭证。类型映射覆盖 Docker、镜像、磁盘、容量、授权和聊天准入；新故障优先保留 typed/sentinel error，不能按文案猜类别。
- HTTP 关联中间件不能包装掉 Hijacker/Flusher；聊天每条提交单独生成 ID，不能复用整个连接 ID。浏览器握手参考仅接受 32 位小写十六进制 `connection_id`，不作身份或幂等凭据；到达服务端前的网络失败可能没有日志。
- 聊天错误字段随 JSONL 保存并在新旧历史中兼容；嵌入的 `ProblemDetails` 必须导出，否则 encoding/json 无法为历史分配嵌入指针。保留参数拒绝的 retry_text 语义，不据 retryable 自动重放任务。
- `web/src/problems.ts` 按稳定码翻译，旧/未知码回退服务端文案，纯文本展示；词典、TS、构建产物和 `testdata/problems-v1.json` 同步维护。回归 `npm run test:problems`、`scripts/test-browser.mjs` 与 Go `TestProblems*`；Linux 完整启动回归需要生产 chown 权限。

### 管理员离线密码恢复

- `admin-reset-password --config CONFIG --user ADMIN` 必须显式指定目标，取得 `data_dir/agentbox.lock` 后重新核对配置，只处理已存在的管理员；不能自动停服、建号、提权或删除锁文件。
- `store.OpenForMaintenance` 仅打开已存在且 schema 与二进制一致的数据库，不迁移、不导入 JSON、不创建空库。密码与全部令牌撤销复用 `ResetPasswordIfUserUnchanged` 事务；不修改空间、额度和流水。
- 网页与 CLI 共用 `internal/password` 的原 PBKDF2 格式。密码从 `/dev/tty` 两次隐藏输入，不接受 argv/env/stdin；SIGINT/SIGTERM 取消须恢复终端回显。macOS `/dev/tty` 不可靠支持 poll，使用可取消的非阻塞读取。
- 回归入口 `go test ./cmd/agentbox ./internal/store ./internal/server`；CLI 测试里的 Python 伪终端仅使用隔离的合成数据库，覆盖实际 main 分流、无回显、输入不一致、无终端及信号取消，不连接生产。

### 开源发布约定

- 项目采用 Apache-2.0；保留 LICENSE、NOTICE 和 `third_party/` 中第三方许可。内置资源哈希及 Go 链接模块清单经 `scripts/verify-third-party.py` 校验；更新 Go 依赖后运行 `scripts/collect-go-licenses.py` 并审查变化。
- v0.1.5 起正式发布、安装与更新统一到 `devilcoolyue/agentbox`；`agentbox-releases` 保留为旧版更新兼容镜像，同版本只构建一次、同步相同附件和 SHA256SUMS。历史包原样迁移，构建提交映射及发布顺序见 `docs/releases.md`，不能仅更新旧库说明或删除旧发布地址。
- `scripts/build-release.py` 在干净 checkout 构建 7 个平台包，含 `--version`/build.json/校验和。Tag 工作流只生成候选 artifact，不自动公开 Release 或包含 Claude Code 的镜像。
- 发布包验证用 `scripts/test-release.py`；真实 Linux Docker 会话冒烟用 `scripts/test-release-server.py --image <已构建镜像>`，仅合成数据，不发模型请求。两者创建自己的容器并清理。
- `scripts/scan-secrets.py` 扫描全部已获取 refs、当前跟踪文件和解包产物（含二进制 printable strings）；报告必须保存在仓库外，内容脱敏。扫描前先 fetch 分支和标签；扫描通过不是不存在敏感信息的证明，生产域名等仍需人工审查。
- CLI/基础镜像默认版本在 versions.env 与 Dockerfile；构建覆盖参数使用 `AGENTBOX_CLAUDE_VERSION` / `AGENTBOX_CODEX_VERSION` / `AGENTBOX_BASE_IMAGE`，避免运行环境同名变量污染。`scripts/test-image-policy.py` 验证缺省无追新且版本固定。
- 自动追新仅 `AGENTBOX_AUTO_UPDATE=1` 启用；install.sh 默认禁用更新 timer，显式 `AGENTBOX_ENABLE_AUTO_UPDATE=1` 才启用。保留旧镜像，禁止自动全局 prune。

### 生命周期

- `cmd/agentbox` 接收信号并调用 `internal/app.Run(ctx,cfg)`，数据目录锁最后释放；初始化失败需释放已打开的 SQLite/Docker 客户端。维护命令仍先于服务初始化分流。
- `server.Handler` 只组装路由；`Serve/Run` 绑定运行生命周期，`Close(ctx)` 幂等。请求和后台任务的准入与 WaitGroup.Add 同锁，退出后拒绝新任务。
- 后台任务走 `spawn` 和 `workContext`，长连接走 `track`；不能新增无法停止的 sleep 循环或脱离生命周期的模型任务。Docker hijack 必须显式随 context 关闭。
- 退出先拒绝新工作，尝试中断在途聊天并最多等 2 秒收尾，然后取消上下文、关闭连接、等待任务和已有用量事务，最后关闭依赖。超时返回错误，不提前关库或解数据锁；CLI 将退出，嵌入调用者的清理仍继续。
- 不杀会话容器/tmux，不承诺强制终止已脱离输出连接的 CLI 子进程或收到未发回的用量。关闭测试不使用真实凭证；`scripts/test-release-server.py --binary <Linux binary> --restart --image <image>` 验证 SIGTERM、WS 关闭、原卷重启、容器与 tmux 保留。

### 工作区服务

- `internal/workspace.Service` 持有会话锁、活动引用、创建/启动/停止/删除和回收。HTTP 层保留属主鉴权、参数校验和响应转换，业务包不能反向依赖 server。
- 同一会话的启停删都必须经过服务的可取消锁，不能单独调用 Docker 后更新 SQLite。Stop/Remove 失败时保留记录和状态；Docker 404 是幂等成功。模板→凭证→默认模型的顺序保持。
- 活动引用仍由聊天/终端/Git 执行持有，删除后迟到的 release 不重新创建活动记录。目录挂载/UID 保持原约定；Linux 测试覆盖需要 root chown 的并发创建/删除。

### 凭证服务

- `internal/credentials.Service` 管理池文件、续期/同步/保存与每账号锁；HTTP 层保留 OAuth 发起/回调参数和响应转换。账号网络出口通过注入客户端工厂提供，失败不能静默直连。
- 日常双向同步沿用 2 秒 mtime 容差；服务端续期成功后的播发改为单向立即写入已有凭证副本，不用该容差，避免刚播种的会话遗漏新链。刷新与后台同步、OAuth 保存、Codex Key 保存共用账号锁，锁等待可取消。
- 续期仍先回收会话新令牌，再判断/刷新，最后立即播发；合并保留订阅档位、scopes 及未知字段。每次同步/播发重查授权，不向撤权空间交付新凭证。未播种的 home 不由后台同步创建凭证树。
- Codex auth/config 各文件使用受限原子写入，但跨文件不构成事务；后一个文件失败时可能已更新 Key，API 返回错误，重试完成配置。

### 用量、迁移与 Agent 接口

- `usage.Service` 是解析、定价和终端扫描的业务入口，不能反向依赖 server。Store.InsertUsage 仍一次事务写用量与扣额度；终端 UpsertTerminalUsage 与后台 InsertBackgroundUsage 也在写行的同一事务里按 `settled_micro_usd` 补扣增长。
- 新行 `PriceSnapshot` 包含来源、价格键、普通/长上下文档和阈值。终端 upsert 在同一事务读取首份快照，续写不能改用新价；旧行没有快照时不要伪造历史单价。Claude 0 费用按表补算时保存 table 来源。
- 当前开发工作树 SQLite schema=21（17 补终端推理强度；18 删除旧协作表并新增主管委派表与 `usage_events.delegation_id`；19 重建 chat_requests 加 `queued` 状态与 `merged_into`；20 加每次请求的实测计时列与 `request_timings`；21 加空间缓存保活设置表 `workspace_keepalive`；迁移明细见 docs/architecture/database-migrations.md），user_version 在迁移事务内更新；未知更高版本必须在建表/改 journal 前拒绝。版本 1 接收旧库，版本 2 加价格快照。旧二进制可能无版本检查，不应连接已迁移库，回退使用兼容备份副本。
- `agent.Adapter` 提供能力、聊天/标题命令与事件解码，Event 统一 session ID、partial/output 标记及原始 JSON。server 按能力决定 app-server 优先/exec 回退，不在 Handler 内新增 provider 事件形状判断。
- 协议样本放在 agent/usage 的 testdata，全部为合成脱敏数据。Linux 测试脚本必须复制这些 testdata；禁止读取真实用户 rollout 当测试夹具。

### 阶段 D 维护约定

- 在线升级入口为 `internal/server/upgrade.go` + `deploy/update.py` + `web/src/updates.ts`。只支持经过探测的 Linux/systemd 版本目录布局；开发版（含预发布、dirty）可切换到最新正式版而不比较版本高低，正式版之间仍禁止降级/重装，配置与 schema 兼容检查不可跳过；管理员只能提交已检查的版本号，不能传 URL/路径/命令。独立 systemd 临时服务执行下载与激活，复用 `.deploy.lock`、`release.stage/activate` 和兼容检查，状态落 `<app>/.update/state.json`；禁止在主服务子进程里直接停自身单元。发布包必须携带 update.py。校验和必需，归档拒绝链接/穿越/超限；版本切换后不自动回退数据库。`scripts/test-update.py` 模拟 systemd/下载，不代表真实 systemd 验收。

- 独立部署入口 `deploy/release.py`；路径、迁移停机与回退条件见 `docs/architecture/deployment-layout.md`。install 不覆盖其他布局单元或已有版本；activate 先查 schema 和 compatibility_epoch，再备份/停机/切换。不能对旧库调用 store.Open 来做只读兼容检查。
- cache_dir 缺省兼容 data_dir，配置 mutate/persist 必须保留原始路径；备份恢复重写 cache_dir，避免恢复实例碰原实例缓存。
- workspace 的启动闸门串行容量检查与容器创建，检查实际 Docker 运行状态；resources 的 0 为不限，不强杀已运行任务。
- 用量 HTTP 只调用 RequestScan，禁止重新引入同步 Scan；同步进度只描述完整扫描，不承诺 provider 已写完文件。
- 新运维接口均为 admin：storage、diagnostics、DELETE cache/marketplace。诊断严格字段白名单，不能拼接配置、环境、原始日志或 Docker inspect。
- chat/settings 通过 app/lifecycle 显式初始化和清理；聊天连接、设置缓存与轮询 timer 不得放回全局 S。新嵌套 TS 模块仍保留原生相对 .js 导入及哈希前缀。
- 浏览器测试 `scripts/test-browser.mjs` 使用合成 API；部署测试 systemctl 是模拟调用，记录时不得声称真实 systemd 已通过。

### Git 密钥与终端授权补充

- Git V2 密文嵌入 key ID，`git-secrets/keyring.json` 与旧 master.key 必须成套备份。`git-key-rotate` 只在停服并取得 data_dir 锁后执行，先全量验证再新增密钥，DB 事务/Config.mutate 重写；`--resume` 续写，保留旧密钥，不宣称销毁泄露密钥。
- `git_terminal.go` 的能力网桥固定用户登录/空间/仓库/remote/连接与绑定修订；长期凭证不进 home。只开放 status/fetch/pull/push-preview/push/cancel；命令必须复用原 Git handler 的准入/锁/审计。锁内和传输准入再检查 scope，不能只在控制请求开始时检查一次。
- 终端控制监听由 server 生命周期管理，到期/撤销取消所有下游请求。Python helper 用隔离模式、禁用环境代理/重定向，取消 ID 限定该授权；交互确认不是权限边界，同空间程序可使用已授予的写能力。只在容器执行 Git，不回退宿主机。


### 远程浏览器

- 工作空间浏览器入口为 `internal/server/browser.go` / `web/src/remote-browser.ts`；可选 `images/browser` 镜像叠加到 Agent 镜像，amd64 默认固定 Chrome for Testing，ARM 明确使用 Chromium。启用和边界见 `docs/remote-browser.md`。
- VNC 仅监听容器回环，经 Docker exec 原始流和鉴权 WebSocket 转发，禁止发布 VNC/CDP 端口。所有操作按空间属主、账号授权和额度准入；长连接随 server 生命周期关闭并持有空间活动引用。
- 使用 `workspaces.UseRunning` 串行浏览器启动/停止与空间停止/删除；不得在持锁回调里等待整个 WebSocket 生命周期。Python 控制端另用 flock 防止同空间重复启动。
- Chrome 保留自身沙箱；仅带 `agentbox.browser=1` 镜像使用附带来源/许可的 user-namespace seccomp 配置，不加 privileged / SYS_ADMIN，不使用 `--no-sandbox`。
- 只注入浏览器专用代理 env，不传账号 API Key。账号代理桥不可用须失败；Chrome 的本机适配器处理代理认证，网络配置改变须重新启动浏览器。网页 Cookie 与 CLI OAuth 凭证互不转换。
- profile 存 `home/.agentbox-browser`，与空间同 UID；不承诺对同空间 Agent 隔离。备份须 `--full`。noVNC 使用原生 ES module，第三方哈希与许可证必须一起更新。UTF-8 剪贴板走单独接口，不依赖旧 VNC Latin-1。
- 真实浏览器测试 `scripts/test-remote-browser-live.py` 用独立卷与合成站点，禁用空间外网，不访问真实用户网页或调用模型。`scripts/test-browser-runtime.py` 验证代理 HTTP/CONNECT/WebSocket 转发和失败不直连。

- Chrome DNS 规则须显式 `EXCLUDE 127.0.0.1`，通配 `MAP * ~NOTFOUND` 也会阻止本地代理 IP。修改代理参数必须跑 `scripts/test-browser-proxy-live.py` 的真实浏览器回归，不能仅验证 Python 代理本身。

### Claude MCP 管理

- `internal/mcpconfig` 管理用户/空间独立配置、脱敏、修订和原生配置同步。源文件在容器挂载外的 users/<user>/mcp.json、sessions/<id>/mcp.json，均进入系统备份。不得复用 home 模板的整文件 mtime 覆盖规则。
- 工作空间 MCP hook 覆盖已运行分支；网页当前回合期间跳过附带启动同步，runTurn 在执行 CLI 前显式同步并阻止冲突回合。终端保留修复入口。空间编辑通过 WithSession 防止 purge 后重建目录。
- 只接管明确授权的原生用户级条目，记录 Applied/Pending 后通过容器 Claude 原生配置命令修改，取消后可重试。未知字段不做有损接管。当前终端 CLI 不承诺热更新；项目批准与插件仍由 CLI 管理。
- `helper.py` 嵌入服务端，通过 python3 -I -c 在目标容器执行，敏感载荷走 stdin。stdin EOF 取消，独立 28 秒闹钟兜底，清理检测进程组；禁止宿主机执行 MCP 或返回原始 stderr。HTTP 支持 Streamable HTTP 的 JSON/SSE 响应，不含旧 SSE transport；首版检测不读取 CLI OAuth 凭证。
- 回归：`go test ./internal/mcpconfig ./internal/server ./internal/workspace ./internal/backup`；`scripts/test-mcp.mjs` 纳入浏览器合成 API 测试；`python3 scripts/test-mcp-live.py` 使用固定镜像、隔离临时 home、network=none 与本地模拟模型验证真实工具调用，不发付费请求。`scripts/test-mcp-server.py --binary <Linux binary>` 验证真实 Go API→Docker 同步与检测，使用独立卷并清理。

### 桌面附件、文件与更新边界

- `desktop/src-tauri/src/attachments.rs` 从原生 picker/剪贴板/DragDrop 获取文件；renderer 只收
  两分钟、单次、绑定当前 Remote 实例的 ticket，不提供任意绝对路径读文件命令。最多 32 个/
  总 64 MiB，单附件 19 MiB（旧服务端 20 MiB 上限包含 multipart）。上传确认后走旧 images API，
  返回路径限定 `/shared/.images|.file/<安全名字>`，只通过用户点击插入终端，不写入伪终端输出。
- 附件与下载共用原生互斥及按 task ID 取消；退出登录先取消并等待网络任务收尾。取消/断流不能宣称
  服务器回滚，未知结果不自动重试。手动下载当前限 64 MiB，原生保存路径、不覆盖、收到完整内容才发布。
- 剪贴板图片经 `attachments/clipboard_image.rs` 原生取 PNG/TIFF（Mac）或 PNG/DIB（Windows），
  先检查同一快照的头与尺寸再解码，不得改回 `clipboard-rs::get_image` 的解码后限额。输入 ≤128 MiB、
  ≤32 Mpx、单边 ≤32768、解码像素 ≤128 MiB、输出 PNG ≤19 MiB；库分配限额不是进程 RSS 上限，
  Mac 系统物化 NSData 前的开销不受此限制。BigTIFF 拒绝；文件剪贴板仍优先。
  Windows packed DIB 用虚拟 BMP 头显式给像素偏移；image 0.25.10 的无文件头解码对 V4/V5
  BI_BITFIELDS 会多跳 12 字节，不能直接改回 new_without_file_header；标准手写样本覆盖行序和透明度。
- `updates.rs` 固定桌面专用清单、编译时更新公钥及版本绑定签名，不能读取服务端 releases/latest。
  更新与文件/同步排他，安装保留 keyring；开发包不配置公钥时明确禁用更新。
- `desktop-release.yml` 只生成 artifacts；正式签名需独立 Apple/Windows/更新密钥且验证成功，不静默降级。
  versioned release 和 desktop-stable feed 发布均须 make_latest=false。验收门槛见
  `docs/architecture/desktop-release.md`，安装探针不等于 GUI/升级/最低系统实机验收。

- 目录手动上传走 `file_upload.rs`：预览消耗原生 ticket 并保存 ≤19 MiB 字节快照，两分钟确认摘要绑定
  目标空间/范围/目录、文件内容和目录列表；执行重读列表，变化即拒绝。旧 upload API 无 CAS，UI 必须
  明示覆盖/解压合并及部分完成风险，不传 clear，不假称同步恢复副本。与 sync_work/attachment_work 排他。
- 持续同步组件跨空间保留；`SyncScheduler` 统一排队进入 native sidecar，队列最多 64。取消排队项只让
  该项不再派发，不发全局 sync_cancel；当前运行项仍由 Rust 互斥/EOF 取消。退出登录卸载所有空间监督器。
- 只读预览的明确瞬时网络/HTTP故障经 Go `sync_preview_retryable`→Rust 原命令核对后传给循环，
  仅预览阶段按1/2/4/8秒最多重试四次；证书/身份/协议/取消不重试，写入阶段任何错误都暂停。
  Windows原子替换仅对sharing/lock violation有界重试，每次重验租约/目录/目标，等待后重验暂存哈希。
  不能重试ACCESS_DENIED、先删除目标或重新创建恢复副本来掩盖失败。
- `TestLinuxDiskFullPreservesOriginalAndRecovery` 只对显式、≤8 MiB tmpfs 注入真实 ENOSPC；不得传普通
  项目目录/宿主临时盘。原生 Smoke.app 单实例，只能串行运行 legacy/projects/sync 场景。

- 本地副本清理 `sync_recovery_discard` 只接受绑定/批次/操作 ID 和 revision，不收路径。只允许完整核验
  且非 replan/abandoned 的历史（verified 或有 finish 核验摘要的 started），拒绝 pending；先 FULL 事务提交 discarding，再核对根身份/哈希/大小/
  单链接普通文件，unlink + 目录同步后写 discarded。中断重试须重新加载 revision；保留原 Recovery 引用
  和历史，不修改基线或服务器收据。远端副本另经显式预览与 retire 协议回收，不得直接删除目录绕过重放隔离。
  新增清理实现不代表 P3～P5 已全面验收，sync 默认保持 0。
- 更新器 tests 用 mock Tauri runtime + 真实 loopback HTTP/插件 minisign 校验，只保留合成公钥与签名；
  不运行安装器，不触碰 keyring。更新下载 URL 必须属于清单版本的精确 desktop-v 标签；失败复查清空旧候选，
  下载限制还要在返回字节时复核，避免短响应在 select 观察超限信号前完成。
- 冻结兼容回归为 `desktop/scripts/test-server-compat.py`；默认固定 eb845db 全提交，临时 archive/
  Docker 卷构建旧 server/link，验证升级、旧接口/隧道/重启/离线完整备份/purge。`--browser-smoke`
  只冻结静态资源，实际 HTTP/WS 连新服务端；`--desktop-smoke` 只在测试构建接受 loopback fixture。
  正常产品不得接受 `AGENTBOX_SMOKE_COMPAT`。同一 Smoke.app 原生场景必须串行。
- 安装探针可传 `--previous`，使用旧包真实 sidecar 生成隔离状态并由新包读回；未提供旧包必须报告
  skipped，不能算升级通过。Windows NSIS 即使临时 /D 路径也会改注册表，只在明确标记的托管 CI
  临时账号执行。探针不证明 GUI 偏好/keyring/Tauri更新安装或中断恢复。
- 独立服务器恢复管理能力 `sync_recovery_inspect=1` 不启用同步；四个 `sync_orphan_*` IPC 可在
  sync=0 下核对/导出原日志，清理额外要求 recovery_gc。固定当前登录实例、空间属主与原 device，
  每页50条，未知日志可见但不得猜测状态；uncertain有真实且校验通过的before也可导出，不可清理。
  retire复核当前比较摘要，先持久化 inspection_confirmation 再沿原协议清理，保留永久applied收据；
  SQLite IMMEDIATE检查本机同实例/用户/空间/操作的pending引用，不能凭不同URL绕过。该维护入口
  不更新文件或基线；新前端独立于绑定历史，所有导出路径仍由原生picker给出。
- macOS syncfs.Open只允许系统元数据正向核验的内部固定卷，固定diskutil路径、无shell、限时/限输出；
  guard附属于固定Root，CheckIdentity及子Root用fstatfs校验原卷，禁止嵌套挂载到另一卷。热路径不得
  逐文件运行diskutil，也不按diskN缓存成功。卷策略/实测见docs/architecture/desktop-volume-policy.md。
- 整体缩放使用受限 desktop_set_zoom（80%～200%、main WebView），成功才保存renderer偏好；
  原生drop位置须同时除以系统scale factor和应用zoom。IME期间暂缓缩放，Windows Ctrl+C仍中断。
  终端右键/更多/Shift+F10菜单复用受控粘贴，不增加本地路径读取权限。
- Windows↔Linux CI必须由原生Windows PE侧车连接WSL2内实际Linux ELF peer，核对内核/架构/
  本地Linux文件系统及随机run_id，WSL1、跳过或假peer均失败；只用托管临时账号，清理固定临时目录。
  这不替代Windows最低版本、实体设备、真实Explorer/IME或物理断电验收。

### 界面多语言

- 三端共用 `web/src/i18n/core.ts` 的简中/繁中/英文检测与本地偏好；网页与 Vue 适配分别位于
  `web/src/i18n.ts` / `desktop/src/i18n.ts`。不修改服务器语言、时区、协议枚举或用户内容。
- 网页仅翻译显式标记和绑定的 UI 文案；禁止全局扫词替换、DOM 原型拦截或重载页面切语言。
  翻译带用户值时保留转义，聊天附件协议标记不可本地化；日期仍按服务端系统时区查询。
- 词典与编译产物一并维护；`npm run build` 同步生成独立 abox-link 的 `i18n-core.js`。
  改文案跑 `npm run test:i18n` 及合成浏览器/桌面 locale 回归，既有中文断言显式固定 zh-CN。
  详细约定见 `docs/i18n.md`。

### M4/M5 首批维护约定

- `internal/chat.Executor` 不依赖 server；Environment 必须在每次 exec 前重新授权。只有 app-server 提交回合前失败才可回退；取消/中断或无法保持推理选项时不得启动 exec。收据/用量事务仍沿 server 原顺序收尾。
- 错误与聊天字段优先改 `contracts/chat-errors-v1.schema.json`，运行 `python3 scripts/generate-contracts.py`；Go `protocol`/store、TS 运行时解析与三语字典一起核对。不是全量 API 生成，未知协议不能降级重发。
- `features/chat/history.ts` 拥有请求、deadline 和代际；重载/切换/退出须 cancel，异步 prepare 和收尾均要核对当前代际。禁止只按空间对象引用判断是否切换。
- 桌面 remote.rs 仅转发校验后的错误码/操作编号/retryable，不透传原始 error/hint。网页与桌面状态共用 contracts/workspace-state.ts；running 优先，stop_reason=idle 才是休眠。共享契约改动须跑桌面测试。
- 验证层为 pr / linux-integration / release-full；后者不替代签名、实机、付费或人工门槛。race.chat 包含关闭生命周期。新 npm 子测试在 verification_catalog.COVERED 登记。
- 冻结兼容脚本按 checkout SchemaVersion（可显式 --expected-schema）校验迁移，不能从待测 DB 自己推断预期；旧二进制应拒绝高 schema。冻结静态页的 Chromium 测试仅可向已校验 loopback 源授予 local-network-access，不能放宽生产浏览器策略。

### M4 候选镜像行为门槛

- `internal/agentprobe` 嵌入固定合成驱动器，Docker ValidateCLIImage 使用不可变 ID、network=none、UID 1000、只读根、受限 tmpfs/caps/资源与清空的镜像 ENV；禁止挂账号、宿主目录或 Docker socket。每次正常/失败/取消均清理本次容器，清理失败不得切换。
- 实际 CLI 输出需经现有 Adapter/RunCodexTurn/usage 解析核对；固定合成用量只进入内存记录器，不能接真实 store/ledger。未知格式失败并记录白名单 image_validation_failed，不能当作零费用成功。
- imageupdate 手动/每日自动/回退共用门槛，报告与父目录同步成功后才 Config CAS 并保存验证过的 image ID；保留候选标签，不靠可变标签激活。新报告字段不是已发布协议，真实 provider/MCP 仍另行验收。
- 独立 `--check-agent-image <本地镜像>` 在配置/服务初始化前分流，旧二进制未知 flag 必须失败；旧自动脚本先构建唯一候选，调用此命令后才改标签，不能提前覆盖活动或旧版本标签。该脚本最后复查不是 Docker CAS，不与其他镜像写入者并发。
- 可发现入口 docker.cli-candidate（显式 --image）与 ui.image-update-gate；发布候选工作流构建运行时后执行门槛并保留失败证据。独立检查不修改配置/DB、不拉镜像、不使用真实凭证。

### M5 桌面错误与实时语言

- remote.rs 的 JSON/上传/下载 HTTP 错误只读 ≤16 KiB、最多额外 2 秒；超限/断流/停顿仍保留 HTTP 分类和合法响应头操作编号，不透传原始 error/hint。WS 握手复用白名单解析已有正文，连接期限不变；不得按关闭帧原文猜错误码。
- 桌面显示错误用 errorNotice → messageRef，保留结构化键到渲染时翻译，嵌套 msg 参数也延迟翻译；诊断等需要固定字符串时才用 errorMessage。只捕获安全字段，不保存原始错误对象或重读后来变化的任务参数。
- native-problems.json 是常见本机 HTTP/网络提示白名单，kind＋文案都匹配才翻译；任意路径/服务器/终端原文保持字节含义。错误 retryable 只能收窄原有重连规则，不授权重试同步/上传写入。
- Smoke.app 三语场景只在 desktop-smoke/VITE_AGENTBOX_SMOKE=1 中运行：合成失败登录验证实时错误/编号与输入保留，已有终端验证切语言不重开/改写内容。legacy/projects 串行执行，结束恢复普通 renderer；这不是正式签名、真实 IME 或最低系统验收。

### M4 生命周期、恢复与稳定性

- chat.Service 不依赖 HTTP/server，Observation.Finish 必须直接 defer 以保留 panic recover；用量结算先于最终回执，room.end 最后执行。server 保留属主/持久接收准入和具体 Runtime 适配，不新增第二条执行路径。
- features/chat/sender 冻结输入与 owner，异步校验/旧连接唤醒后重新核对；stream 清理实时和回放 RAF，回调不得操作后来 block。设置 controller 属于一次登录，requests 串行写入、前后废弃旧 GET，退出阻止排队写入；取消已提交请求不等于服务端回滚。所有 disposer 必须幂等且不能清理新实例。
- docker.recovery-drill 使用显式 --recovery-image，自有 privileged/private-cgroup 的真实 systemd 容器，挂 Docker socket 仅供现有挂载检查；不挂宿主应用/systemd/cgroup 目录、不调用宿主 systemctl、不全局 prune。release.deployment 的 systemctl 仍为模拟。规模/计时/备份排程假设不等于管理员已接受 RTO/RPO。
- verification_stability.py 在同一 Linux runner 连续执行完整 PR profile；Go 用 -count=1，允许编译缓存，禁止结果缓存。保留全部失败，少于20次/缺步骤/源码工具平台变化/超过600秒不能通过。聚合单测不代表实际采样，新增 CI 不代表已执行。

### 工作台首次分步引导

- first-task.ts 使用原生 manual popover 浮层与独立高亮，不能再给工作台预留大面板高度；首次创建后自动展示，按 draftScope（旧端回退 origin/user）保存已展示标记，禁止用 bearer token 作为偏好键。更多操作可主动重看；示例仅在显式点击后填入且不覆盖已有输入。
- 关闭/切换/退出取消定位 RAF，销毁 ResizeObserver 和监听；支持 Escape、焦点返回、visualViewport 与 reduced-motion。三语、首次/刷新/后续空间、窄屏和无自动模型调用由 browser.onboarding 回归。
- 草稿设置在「系统设置 → 界面与提示」；存储失败、禁用保存、附件问题及恢复通知仍在输入区显示。不可为了压缩布局隐藏阻止发送的问题。

- 消息确认区默认单行（标题 + 原因 + 需要时的「重试 / 已查看，继续」），只有已完成任务时整行隐藏；详情是平铺行（状态与原因、单行原文可点开、模型设置、行尾操作），列表限高滚动。待确认/结果不确定优先于执行状态，错误文本不能被省略号隐藏（原因可截断，展开后完整显示）。不确定原因按回执 `error_code` 映射（`outbox.ts` 的 `unknownReasons`），新增 uncertain 代码要同步补文案。新消息被接收后同对话已结束的行自动移除。查询按钮只查不展开，不改变原 ID 重试/准入规则；切换空间/线程和发送新任务收起详情，轮询保留展开和键盘焦点。附件、语音入口统一 18px 图标与 34px 点击区。

### 共享工具与用户缓存

- `tool_storage` 为操作员配置，默认关闭；Root 必须是受信任的绝对目录。Config 的 Load/validate/mutate/persist 一起保留，备份恢复删除外部路径配置。
- `internal/toolstore` 仅准备受服务拥有的挂载父目录；用户可写叶目录不能由宿主机路径遍历。缓存身份含实例与用户创建身份，同名重建不得继承。
- `dockerx/tool_storage.go` 将公共库只读挂载、用户缓存单独可写挂载，按架构/发行版隔离浏览器；运行中容器不因工具设置变化重建，停止后比较挂载/环境修订。新增固定 env 键须进入 hasBakedEnv 白名单，账号 env 仍仅 exec 注入。
- `tool_storage.py` 是容器内 UID 1000 的有界初始化脚本，以目录 FD 拒绝缓存父级链接；只添加缺失的公共浏览器链接，不改用户下载，不碰旧 home/cache。PLAYWRIGHT_SKIP_BROWSER_GC 防止跨空间安装器互删版本。
- 公共工具只由 `scripts/tool-storage.py` 的操作员发布流程写入，不从任意用户缓存提权复制。Go 官方 SHA256、ELF/版本检查；浏览器官方 npm 下载器隔离运行，原子发布并保存树摘要；公共版本不可覆盖。
- 回归入口 `policy.tool-storage` / `docker.tool-storage`；后者使用私有卷及 Docker socket 运行独立 Linux 测试，不挂用户数据、不全局清理、不调用 provider。具体配置、迁移保留和验收限制见 docs/shared-tools.md。

### 本地容量治理

- `storage_policy` 默认关闭，操作员配置并重启。配置须进 Load/validate/mutate/persist，恢复删外部挂载策略。`storage-config` / `storage-prepare` 只在离线持锁并检查容器挂载后运行；路径迁移保留实例身份，不能双实例同时写。
- 每用户上限（`users` / `cache_users`）是唯一可在线改的部分：`internal/server/user_storage.go` 持 `storageUsersMu` 先 setquota 再 `SetUserStorageLimits` 落盘，失败回滚内核限额；预算判断以 quota.py 为准，Go 侧预检只为给出可读提示。删除用户走 quota.py `retire`：限额清零、登记保留并标 `retired`，预算按已用计；根目录清空前不得分给同名新用户。服务端测试通过 `storageEnsure/storageReadReport/storageRetire` 替身，不触碰真实配额。
- 项目配额按实例及用户创建身份区分 data/cache，不能按共享 UID 1000 限额；新用户和存量根均须准备。挂载 UUID/项目配额能力在创建 data_dir 前验证；root 服务必须去除 CAP_SYS_RESOURCE，防止服务端写入绕过。
- ext4 属主可清继承标记，quota-managed 容器必须带 ioctl seccomp 限制，保留 Chromium 沙箱；不得仅凭 setquota 成功宣称硬限额。上传/导入暂存放在服务拥有的用户父目录，保持同项目重命名且计入配额。
- 缓存回收在 workspace 启动锁内确认所有已知容器停止，限 Go 编译/npm 下载缓存，不碰私有模块/浏览器/profile/SDK；扫描不完整不得继续删除。发布保留持部署锁并保护 current、引用和回退版本。
- 磁盘写入准入分三档（`internal/server/storage_policy.go`）：`storageExemptRoutes` 永远放行，`storageRoutineRoutes` 只守下限 `ResourceLimits.FloorBytes`，其余路由守完整 `min_free_bytes`。两张表按 `r.Pattern` 匹配，改路由要同步（`TestStorageRouteTablesMatchRegisteredRoutes` 会查）；只有确实几乎不写盘或用于止损的路由才能加进去。缓存回收按用户跳过（`workspace.MaintainUser`），不要退回“有一个空间运行就全部跳过”。
- 专题与验收见 docs/storage-capacity.md、docs/milestones/storage.md；Linux 实测入口 linux.storage-quota 使用独立临时 loop 文件系统，不能对生产目录运行。

### 主管委派

- 设计、路由与边界见 `docs/architecture/delegation-supervisor.md`。只有 Claude Code 空间能当主 Agent；回执 `ChatRequestInput.delegation`（`store.DelegationVersion=1`，最多 8 个跑腿）随正文冻结并参与指纹，`/me` 的 `delegation_protocol` 是能力入口。无可用跑腿时按普通对话执行并发 `delegation_notice`。
- 开启委派的回合由 `server/delegation.go` 的 `openDelegation` 授权：helper 写到会话 home `.agentbox/delegate-mcp.py`，在 proxy_bridge 主机开临时端口，Bearer 票据绑定本回合，回合结束撤销；`agent.ChatExtras` 追加 `--mcp-config`、`--append-system-prompt`、`--allowedTools` 两个委派工具、`--disallowedTools Agent,Task` 与 `MCP_TOOL_TIMEOUT`；`chat.Input.Preface` 只给 CLI 在用户消息前加 `delegation.TurnReminder()`，历史与标题保留原文。不要去掉这段提醒：仅靠系统提示词时，续聊会话里主 Agent 会沿用前几轮自己读代码的做法，且 MCP 工具默认延迟加载。Codex 适配器拒绝这些参数。跑腿不带委派工具，不能递归。
- 路由顺序固定：额度 → continue 续派 → 标签硬过滤（`config.ModelDelegation` 的 can/avoid，受控词表在 `config/delegation.go`）→ Jev（候选 + `self`，模板 `delegation-worker-choice-v1`）→ `delegation.Pick`。不得按模型名字推断能力或自动改标签；全局 `models` 拒绝 delegation 字段。
- 同账号同 CLI 的跑腿在主容器内另起 headless CLI（独立 PID 文件）；其他账号/CLI 用 `delegation_workers` 隐藏会话，`/workspace` 挂属主工作区，经 `workspace.CreateWorker`/准入，删除属主时一起删。隐藏会话不出现在空间列表，不能单独操作。
- 改动列表来自委派前后的工作区清单比较（有上限，超限标未知），不在宿主机运行项目 Git，也不采信跑腿自报的测试结果。跑腿用量经 `chat.Service` 的 `Meter` 记到属主空间；完整过程存 `sessions/<id>/delegations/<委派ID>.jsonl`，线程 JSONL 只写 `kind:"delegation"` 开始/结束记录。启动时 `RecoverDelegations` 把未结束委派标为 uncertain，不重跑。
- Jev 配置仍在「智能决策」（`config.DecisionConfig`，密钥只在服务端，修改走 Config.mutate 与 expected_revision）；`gateway=typesafe|mindshub` 端点固定，Mindshub 请求别名 `jev`、响应校验 `jev-1.13.0`、`User-Agent: agentbox/decision`。Jev 用量记 `kind=decision` 并带委派 ID，未知费用按预留上限计。
- 回归：`go test ./internal/delegation ./internal/decision ./internal/store ./internal/workspace`、server 的 `TestDelegation*`、`browser.chat-delegation`；真实主 Agent 委派意愿、跑腿质量与费用收益只能用真实账号另行验收。
