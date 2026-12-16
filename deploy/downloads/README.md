# Agentbox 下载与安装

Agentbox 提供浏览器中的 AI 编码工作空间，支持 Claude Code / Codex CLI、对话、终端、文件、Git、账号池及内网反向隧道。

本页提供预编译包的安装与维护说明，完整源码与贡献入口见 [agentbox](https://github.com/devilcoolyue/agentbox)。下载页面：<https://github.com/devilcoolyue/agentbox/releases>。

## Linux 一键安装

在目标服务器执行（root 用户可以去掉 `sudo`）：

```bash
curl -fsSL https://raw.githubusercontent.com/devilcoolyue/agentbox/main/install.sh | sudo bash
```

默认安装最新正式版本。固定版本或只监听本机：

```bash
curl -fsSL https://raw.githubusercontent.com/devilcoolyue/agentbox/main/install.sh | sudo bash -s -- --version v0.1.21 --listen 127.0.0.1:8180
```

要求 Linux x86_64 / arm64、systemd 和本机 Docker Engine。Ubuntu 22.04+、Debian 12+ 自动安装缺失依赖和 Docker；其他发行版需预装 Python 3.9+、Git、curl、CA 证书、tzdata 和 Docker。服务端使用预编译包，宿主机无需 Go 或 Node。

首次安装会校验发布包、构建固定版本的 Claude/Codex 工作空间镜像、自动安装随包附带的五个平台 abox-link 客户端、生成管理员密码、安装 systemd 服务并设置开机自启。镜像构建需要访问基础镜像仓库、Debian 软件源和 npm，可能耗时数分钟。

工作空间使用 Debian 12（Bookworm）和 Node.js 22，镜像包含彩色 Bash 提示符、彩色 `ls`、`ll` 别名及完整 Vim（`vi` / `vim`）。默认配置不依赖会话 home 中已有文件，新空间开箱即可使用；个人设置可写入 `~/.bashrc` / `~/.vimrc`。安装器从所选发布包构建这些配置，镜像标记为 `agentbox-agent:<发布版本>`；旧发布包仍使用旧配方。

完成后访问 `http://服务器IP:8180`，使用终端显示的 `boxadmin` 和随机初始密码登录，在「系统设置 → 账号池」添加账号，再创建工作空间。默认监听 `0.0.0.0:8180`；远程访问需在防火墙/安全组放行 TCP 8180，公网长期使用请配置支持 WebSocket 的 HTTPS 反向代理。管理员密码首次创建后保存在数据库中，修改配置里的初始密码不会重置已有账号。

## 一键卸载与重新安装

适用于默认目录的一键安装，兼容 v0.1.0。默认停止并禁用服务、移除本安装的工作空间容器，把程序、配置、凭证和数据移到 `/var/backups/agentbox-uninstall/<时间>/`（仅 root 可读），让原目录可用于全新安装。保留 Docker、镜像、其他容器和防火墙规则。备份目录与安装目录需在同一文件系统；自定义目录/服务覆盖配置会拒绝自动卸载。

```bash
curl -fsSL https://raw.githubusercontent.com/devilcoolyue/agentbox/main/uninstall.sh | sudo bash -s -- --yes
curl -fsSL https://raw.githubusercontent.com/devilcoolyue/agentbox/main/install.sh | sudo bash -s -- --version v0.1.21
```

新安装会生成新密码，旧数据保留在备份中，不自动导入。只预览卸载计划用 `--dry-run`；确定不需要数据时加 `--purge --yes` 永久删除本次安装的配置、凭证及工作区（不删除以前的卸载备份）。没有 `--yes` 时从终端询问确认。

v0.1.1 安装器自动恢复 SELinux 程序标签，无需关闭 SELinux。SELinux 启用时需提供 `restorecon`（`policycoreutils`）。旧包启动失败可以先执行 `sudo restorecon -R /opt/agentbox` 后重试激活。

## 运行维护

| 内容 | 位置 |
| --- | --- |
| 配置 | `/etc/agentbox/config.json`（仅 root 可读） |
| 数据与工作空间 | `/var/lib/agentbox` |
| 缓存 | `/var/cache/agentbox` |
| 程序版本 | `/opt/agentbox/releases/<版本>` |
| 当前版本 | `/opt/agentbox/current` |

```bash
sudo systemctl status agentbox
sudo journalctl -u agentbox -f
sudo systemctl restart agentbox
```

安装器仅用于首次安装：发现已有目录或服务就退出，不覆盖数据。下载或构建镜像失败且尚未写入部署目录时，可以重跑。已写入配置的失败安装需保留文件并查看日志；若版本目录已安装完成，用对应版本的 `deploy/release.py activate --version <版本>` 重试激活。

停止服务端不会停止工作空间容器或终端 tmux。一个数据目录只允许一个服务端实例。不要移动运行中容器挂载的数据目录。

## 手工安装与升级

从 Releases 下载匹配架构的包与同一版本 `SHA256SUMS`。例如 Linux arm64：

```bash
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf agentbox_v0.1.21_linux_arm64.tar.gz
```

必须确认所选安装包校验为 `OK`。SHA-256 检查完整性，不是独立数字签名。新安装可以运行解压包中的安装器，仍会下载并验证所选版本：

```bash
sudo bash agentbox_v0.1.21_linux_arm64/install.sh --version v0.1.21
```

后续升级时，将新包解压到新的目录，使用包内工具（把路径和版本替换为实际值）：

```bash
sudo python3 /绝对路径/新版本包/deploy/release.py install --package /绝对路径/新版本包
sudo python3 /绝对路径/新版本包/deploy/release.py activate --version vX.Y.Z
```

升级会检查配置和数据库兼容性、备份、切换版本并重启服务，HTTP/WebSocket 会短暂断开；失败不会自动回滚。不要覆盖已有版本目录。工作空间镜像单独管理，服务端升级不自动更新镜像。回退也使用 `activate`，只允许兼容当前数据库的版本。

### 升级至 v0.1.21

本版把文件页做成桌面式的文件管理（右键菜单、排序、多选、复制剪切粘贴、从电脑粘贴上传、拖动移动、文件夹打包下载、图片左右翻看），Claude Code 的终端标签新增「记录」视图；`abox-remote` 修复了 Windows PowerShell 5.1 上随机卡住和取消无效，额度暂停后的缓存保活更省；另修复对话连接休眠后失效、工具行「预览」按钮无效和登录限速可被并发绕过，Go 升级到 1.26.12。完整分类说明见 [v0.1.21 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.21)。

没有数据库迁移（仍为 schema 26），也没有新增配置项；与 v0.1.20 之间升级和回退都只换程序，无需更新 Agent 镜像或 abox-link 客户端。新版 `abox-remote` 随服务端放进工作空间，已有空间重新启动后生效。

请先结束当前网页任务，升级会备份并重启服务，完成后刷新页面。从 v0.1.18 或更新版本升级时可用 `--announce-minutes` 先向在线用户预告。标准 Linux/systemd 版本目录安装可使用「关于与更新 → 升级并重启」，或在 Bash 中执行下文 v0.1.15 的命令并把 `version` 改为 `v0.1.21`。

### 升级至 v0.1.20

本版让工作空间经内网隧道把编译、渲染等重活交给自己的电脑（`self.abox-link` 与自带的 `abox-remote`），系统设置新增仅管理员可见的「登录与活跃」，使用记录新增趋势图与缓存命中率，同时运行的对话线程数可在「系统设置 → 容器与资源」调整（默认 3）；数据盘空间不足时不再把用户锁在外面；Go 升级到 1.26.11 修复 GO-2026-6859；完整分类说明见 [v0.1.20 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.20)。

从 v0.1.19 升级会执行 schema 24 → 25 → 26 迁移（更早版本连续执行到 26），只新增登录记录与最后活跃两张表并改一个列名，不改已有数据。升级前先保存并验证备份；**v0.1.19 及更早的二进制不能直接打开 schema 26 数据库**，回退须恢复升级前兼容备份到新目录，升级后的登录记录与最后活跃不会保留。新增配置项 `max_parallel_chats`，旧版忽略并在再次保存时丢掉。无需更新空间镜像；`self.abox-link` 与升级提示需要本版的 abox-link 客户端。

请先结束当前网页任务，升级会备份并重启服务，完成后刷新页面。从 v0.1.18 或更新版本升级时可用 `--announce-minutes` 先向在线用户预告。标准 Linux/systemd 版本目录安装可使用「关于与更新 → 升级并重启」，或在 Bash 中执行下文 v0.1.15 的命令并把 `version` 改为 `v0.1.20`。

### 升级至 v0.1.19

本版让同一空间最多 3 条对话线程同时运行（超过时自动排队），终端上方新增标签栏，可同时开多个 Shell 或 Agent 终端；电脑上空间运行中时工作台顶栏自动收起，悬停空间名展开；完整分类说明见 [v0.1.19 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.19)。

从 v0.1.18 升级会执行 schema 23 → 24 迁移（更早版本连续执行到 24），只改聊天回执的索引，不改数据。升级前先保存并验证备份；**v0.1.18 及更早的二进制不能直接打开 schema 24 数据库**，回退须恢复升级前兼容备份到新目录，升级后接收的回执与排队消息不会保留。无新增配置项，无需更新空间镜像。

请先结束当前网页任务，升级会备份并重启服务，完成后刷新页面。从 v0.1.18 升级时可用 `--announce-minutes` 先向在线用户预告。标准 Linux/systemd 版本目录安装可使用「关于与更新 → 升级并重启」，或在 Bash 中执行下文 v0.1.15 的命令并把 `version` 改为 `v0.1.19`。

### 升级至 v0.1.18

本版新增对话刻度（悬停预览、跳到任意回合）、带倒计时的系统通告、可选的受限出网，终端与 Codex 后台用量开始扣额度，管理员可在用户管理里为每个用户设置存储上限；修复登录限速可被伪造 `X-Forwarded-For` 绕过的问题，Claude 订阅的刷新令牌不再下发到工作空间；完整分类说明见 [v0.1.18 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.18)。

从 v0.1.17 升级会执行 schema 22 → 23 迁移（更早版本连续执行到 23），只加列加表。升级前先保存并验证备份；**v0.1.17 及更早的二进制不能直接打开 schema 23 数据库**，回退须恢复升级前兼容备份到新目录，升级后的终端扣款流水不会保留。开启额度的用户从升级起终端消耗也扣余额（升级前的不追扣），超支拦截时余额用完会停止终端里运行的 Agent。新增配置项 `container.egress` 等默认保持开放出网，旧版会忽略并在再次保存时丢掉。反向代理须用 `$proxy_add_x_forwarded_for` 追加来源地址，否则登录限速按代理地址计数。无需更新空间镜像。

请先结束当前网页任务，升级会备份并重启服务，完成后刷新页面。从 v0.1.17 升级时旧服务端还不支持系统通告，`--announce-minutes` 的预告不会显示。标准 Linux/systemd 版本目录安装可使用「关于与更新 → 升级并重启」，或在 Bash 中执行下文 v0.1.15 的命令并把 `version` 改为 `v0.1.18`。

### 升级至 v0.1.17

本版新增 Claude 对话的缓存保活（空间自行开启，默认关闭）与五小时额度暂停，使用记录显示每次请求实测的首字时间、耗时与输出速度，网页对话逐次请求实时结算；Claude 与 Codex 的工具调用按各自 CLI 的样子显示，新增「系统设置 → 图标管理」，回合时限默认 2 小时并会真正停止 CLI；完整分类说明见 [v0.1.17 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.17)。

从 v0.1.14～v0.1.16 升级会执行 schema 19 → 22 迁移（更早版本连续执行到 22），只加列加表。升级前先保存并验证备份；**v0.1.16 及更早的二进制不能直接打开 schema 22 数据库**，回退须恢复升级前兼容备份到新目录，升级后记下的实测计时、保活设置与暂停状态不会保留。新增配置段 `cache_keepalive`、`usage_telemetry` 与 `turn_timeout_min`，旧版会忽略并在再次保存时丢掉。用量遥测接收器默认开启并监听 `172.17.0.1:1084`；该端口另有用途时改 `usage_telemetry.bind`，或设 `"usage_telemetry": {"disabled": true}` 关闭。无需更新空间镜像。

请先结束当前网页任务，升级会备份并重启服务（被打断的回合显示为「已升级」），完成后刷新页面。标准 Linux/systemd 版本目录安装可使用「关于与更新 → 升级并重启」，或在 Bash 中执行下文 v0.1.15 的命令并把 `version` 改为 `v0.1.17`。

### 升级至 v0.1.16

本版新增管理员「扩展」菜单（循环保护、Webhook 通知）、对话回合计时与顶部加载条，网页 Git 网络操作改为后台执行，支持经内网隧道访问 HTTP 内网 Git；完整分类说明见 [v0.1.16 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.16)。数据库仍为 schema 19，无需更新空间镜像；未启用扩展时行为不变，模型网关不监听。请先结束当前网页任务，升级会备份并重启服务，完成后刷新页面。

标准 Linux/systemd 版本目录安装可使用「关于与更新 → 升级并重启」，或在 Bash 中执行下节 v0.1.15 的命令并把 `version` 改为 `v0.1.16`。回退到 v0.1.15 不涉及数据库，但旧版会忽略新增的 `extensions` / `model_gateway` 配置，再次保存配置时会丢掉它们；绑定过 Codex 账号的空间回退前先在扩展页解绑或停用，让空间配置恢复原上游地址。

### 升级至 v0.1.15

本版以 v0.1.14 为基准，修复普通 HTTP 域名或 IP 访问时「配置账号」「系统设置」点击无反应的问题。数据库仍为 schema 19，无需更新空间镜像；升级后刷新页面。请先结束当前网页任务，升级会备份并重启服务。

标准 Linux/systemd 版本目录安装（程序 `/opt/agentbox`、配置 `/etc/agentbox/config.json`）可在 Bash 中执行：

```bash
set -e
version=v0.1.15
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "不支持的架构"; exit 1 ;;
esac
upgrade_dir=$(mktemp -d)
cd "$upgrade_dir"
package="agentbox_${version}_linux_${arch}"
base="https://github.com/devilcoolyue/agentbox/releases/download/${version}"
curl -fL --retry 3 -o "$package.tar.gz" "$base/$package.tar.gz"
curl -fL --retry 3 -o SHA256SUMS "$base/SHA256SUMS"
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf "$package.tar.gz"
sudo python3 "$upgrade_dir/$package/deploy/release.py" install --package "$upgrade_dir/$package"
sudo python3 "$upgrade_dir/$package/deploy/release.py" activate --version "$version"
```

已有实例不要重跑首次安装器。自定义路径需按实际布局设置 `--app` / `--config`，源码仓库布局使用其原有发布流程。v0.1.13 及更早版本直接升级仍涉及 schema 19 迁移，遵守下节的备份与回退约束。

### 升级至 v0.1.14

本版新增 Agent 提问、运行中消息排队与引导、下一步提示，输入框支持 `/` 命令菜单、`@` 引用文件、上下文占用和任务列表；终端里程序复制的文字写入本机剪贴板。使用记录改为一次模型请求一行，并补记此前漏记的 Codex 回合内请求和 Claude Code 压缩等请求；完整分类说明见 [v0.1.14 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.14)。

从 v0.1.13 升级会执行 schema 18 → 19 迁移；从 v0.1.12 及更早升级会连续执行到 19。升级前先保存并验证备份；**v0.1.13 及更早的二进制不能直接打开 schema 19 数据库**，回退须恢复升级前兼容备份到新目录，升级后排队而尚未执行的消息不会保留。

提问、引导与下一步提示按空间镜像内 Claude Code 的参数探测启用，默认固定镜像（Claude Code 2.1.280）已支持；更旧的自建镜像只能排队、不显示提示。标准部署使用「关于与更新」或校验包内的 `deploy/release.py` 升级；原样安装的 v0.1.13 若已启用存储配额，其升级器仍不支持一键升级，需按[存储维护流程](https://github.com/devilcoolyue/agentbox/blob/v0.1.14/docs/storage-capacity.md)手工升级一次。

本版提供两个 Linux 服务端包、五个平台 abox-link 及清单/校验和；桌面安装包和空间镜像独立更新。

### 升级至 v0.1.13

本版新增主管委派功能预览、可选 Jev 智能决策、自定义主题编辑器、共享工具与用户缓存，以及默认关闭的本地容量管理。聊天历史超时默认 120 秒且可配置，长对话支持向上分页，PDF / 图片等附件统一采用实例上传上限；完整分类说明见 [v0.1.13 Release](https://github.com/devilcoolyue/agentbox/releases/tag/v0.1.13)。

从 v0.1.12 升级会执行 schema 12 → 18 迁移，即使不使用委派也会迁移。升级前先保存并验证备份；**旧二进制不能直接打开 schema 18 数据库**，回退须恢复升级前兼容备份到新目录，并保全升级后文件。schema 13–17 开发预览的旧协作任务和参与者空间记录会被删除，旧容器与目录需另行核对清理。

标准部署使用「关于与更新」或校验包内的 `deploy/release.py` 升级。已启用存储配额、带 systemd 附加配置的部署暂不支持网页一键升级，需遵守[存储维护流程](https://github.com/devilcoolyue/agentbox/blob/v0.1.13/docs/storage-capacity.md)。共享工具、容量策略及桌面同步默认关闭；主管委派须主动开启，跑腿直接改当前工作区，真实模型效果和费用收益仍需自行验证。

本版提供两个 Linux 服务端包、五个平台 abox-link 及清单/校验和；桌面安装包和空间镜像独立更新。

### 升级至 v0.1.12

本版加入账号级可用模型与官方模型目录、「模型管理」三个标签页、空间切换同类型账号、五种界面风格和网页动效，并收紧触屏按钮尺寸；Go 与 golang.org/x/net 升级修复新安全公告，服务端和 abox-link 均重新构建。

从 v0.1.11 升级不新增数据库迁移，仍为 schema 12；从 v0.1.10 及更早升级仍会执行 schema 10 → 12 迁移，要求与下节相同。配置新增账号的 `models`、`default_model` 和模型条目的 `hidden`；回退到 v0.1.11 时旧程序忽略这些字段，再次保存配置会丢掉它们，回退前保留配置备份。使用「关于与更新」或已校验包内的 `deploy/release.py` 升级。

v0.1.12 包含 Linux amd64/arm64 服务端与五个平台 abox-link，共七个归档及 `release.json`、`SHA256SUMS`。本次不发布新的桌面安装包，Desktop 0.1.2 仍独立下载；服务端升级不自动更新本机桌面应用或空间镜像。

### 升级至 v0.1.11

本版加入三种项目创建/导入方式、首次任务引导、空间搜索与筛选、聊天草稿和持久消息确认、思考摘要、GFM 文件预览、环境诊断及候选镜像行为验证，并整理侧栏和「关于与更新」。断线或服务重启后先查询原请求，未知结果需要核对，不自动重跑。

从 v0.1.10 升级会自动执行 schema 10 → 12 迁移，保留原有空间、用户、用量和额度。升级前先保存并验证备份；**v0.1.10 和仅支持 schema 10/11 的旧二进制不能直接打开迁移后的数据库**。回退须恢复兼容备份到新目录，并保全升级后的文件变化。系统备份包含已接收聊天正文和回执，项目文件与附件仍需完整备份。使用「关于与更新」或已校验包内的 `deploy/release.py` 升级，不要重复运行首次安装命令。

v0.1.11 包含 Linux amd64/arm64 服务端与五个平台 abox-link，共七个归档及 `release.json`、`SHA256SUMS`。旧网页、abox-link 和桌面接口保留，同步仍默认关闭。服务端升级会更新网页和可下载的 abox-link 文件；本机旧 abox-link 需手动下载替换。本次不发布新的桌面安装包，Desktop 0.1.2 仍独立下载；服务端升级不自动更新本机桌面应用或空间镜像。

### v0.1.8 升级至 v0.1.9

v0.1.9 是 Desktop 0.1.2 的配套服务端，新增桌面能力发现、配对登录、逻辑项目、独立 AI/Shell 多终端及目录同步接口。现有网页和 abox-link 继续使用原有接口；Desktop 0.1.2 连接 v0.1.8 时仅提供登录、空间选择、共享终端和手动文件传输。

标准 Linux/systemd 版本目录安装可在「关于与更新」升级并重启，也可下载校验后使用包内 `deploy/release.py install/activate`。首次启动自动将数据库从 schema 9 升至 10，新增项目和终端元数据，不移动空间文件。先保存并验证配套备份；**不能把迁移后的数据库交给 v0.1.8**。回退须恢复升级前兼容备份到新目录，并另行保全升级后变化的文件。

同步默认关闭（`desktop_sync_enabled=false`，能力 `sync=0`）。准备使用同步时，管理员可在 `config.json` 中设为 `true` 后重启服务，或向管理员接口 `PUT /api/settings` 提交 `{"desktop_sync_enabled":true}`；客户端重新登录后显示同步页。开启入口不会自动建立本地映射，仍需在客户端选择目录并确认同步计划。停用前先停止持续同步并核对未完成批次；恢复记录核对、导出与清理独立可用。

该设置控制客户端能力发现与正常同步入口，不封禁所有底层同步接口，也不会强杀已有租约的在途写入。备份恢复到新安装后会生成新的服务端实例身份，客户端需重新确认同步基线。

桌面安装包在 [Desktop 0.1.2](https://github.com/devilcoolyue/agentbox/releases/tag/desktop-v0.1.2) 单独下载，支持 Mac Apple Silicon、Mac Intel 和 Windows x64；当前为未签名测试版，需手动安装。安装桌面包不会升级服务端，升级服务端也不自动更换空间镜像。主仓库与 `agentbox-releases` 的 v0.1.9 服务端附件使用同一份构建和校验和。

### v0.1.7 升级至 v0.1.8

标准 Linux/systemd 版本目录安装可在「关于与更新」检查更新并升级至 v0.1.8，也可下载校验后使用包内 `deploy/release.py install/activate`。本版沿用 schema 9，不新增数据库迁移，升级会备份并重启服务。

本版优化控制台导航与系统设置保存，修复上传到当前目录及清理范围，改善 iOS 中文标点输入，并新增终端触摸滚动与长按粘贴。长按粘贴需 HTTPS 和浏览器剪贴板授权；终端历史模式可按 Esc 或滑回底部退出。服务端升级不自动更换工作空间镜像。

### v0.1.6 / 开发版升级至 v0.1.7

标准 Linux/systemd 版本目录安装可在「关于与更新」检查更新并升级至 v0.1.7。已包含开发版切换修复的 dev / 预发布 / dirty 构建会显示「切换到正式版并重启」，无需开发版版本号低于正式版；旧开发构建需先手工安装修复版服务端与升级脚本。源码或自定义布局继续使用部署工具。

本版提供统一 Claude MCP 管理、客户端镜像更新与回退，并优化 MCP 手机布局。沿用 schema 9，不新增数据库迁移；升级会校验兼容性、备份并重启服务。客户端镜像的自动更新默认关闭，需管理员在「系统设置 → 容器与资源 → 客户端更新」启用；镜像更新成功后，空间停止再启动时生效。MCP 用户配置与空间覆盖进入系统备份，终端中已运行的 Claude 需重启以读取新配置。

### v0.1.5 升级至 v0.1.6

标准独立部署可使用「关于与更新 → 升级并重启」，或下载并校验新包后使用上面的 `release.py install/activate`。数据库自动迁移至 schema 9；升级前保留备份，不能直接回退到仅支持 schema 8 的程序。升级不会自动重算历史费用或启用远程价格同步。

### 启用远程浏览器

服务端包附带可选浏览器镜像配方。在解包目录运行（基础镜像名按当前配置替换）：

```bash
AGENTBOX_BROWSER_BASE_IMAGE=agentbox-agent:v0.1.10 ./scripts/build-browser-image.sh
```

然后在「系统设置 → 容器」将镜像设为 `agentbox-agent:browser`，停止并重新启动需要浏览器的空间。Linux amd64 使用固定版本 Google Chrome for Testing，ARM 使用 Chromium。推荐每空间 2 GiB 内存、2 CPU、512 PID。服务器需允许非特权用户命名空间，Chrome 沙箱保持开启。

进入空间「浏览器」页签连接桌面；网页登录资料按空间保留，下载进入工作区 `Downloads`，中文输入使用剪贴板。浏览器采用账号代理，网页登录与 CLI OAuth 授权相互独立。完整说明见 [远程浏览器](https://github.com/devilcoolyue/agentbox/blob/main/docs/remote-browser.md)。

### v0.1.4 升级至 v0.1.5

v0.1.5 将安装与更新入口统一到主仓库，并首次提供网页「升级并重启」。旧版没有这个执行入口，先下载并校验 v0.1.5，再手工安装与激活一次；无需卸载，也不要用首次安装命令覆盖原服务。以下以 arm64 为例，amd64 主机选择对应包：

```bash
sudo python3 /绝对路径/agentbox_v0.1.5_linux_arm64/deploy/release.py install --package /绝对路径/agentbox_v0.1.5_linux_arm64
sudo python3 /绝对路径/agentbox_v0.1.5_linux_arm64/deploy/release.py activate --version v0.1.5
```

沿用 schema 8，保留配置、用户、空间和历史；工作空间镜像不变。更早版本仍需遵守下面的数据库迁移与备份要求。旧下载地址继续可用，v0.1.5 在两个仓库的附件逐字节一致；新版本安装后从主仓库检查更新。

### v0.1.3 升级至 v0.1.4

本版优化 Git 独立管理页、手机布局与操作图标，沿用 schema 8，不新增数据库迁移。保留原配置、用户、工作空间、历史与工作空间镜像，下载校验后使用新包升级：

```bash
sudo python3 /绝对路径/agentbox_v0.1.4_linux_arm64/deploy/release.py install --package /绝对路径/agentbox_v0.1.4_linux_arm64
sudo python3 /绝对路径/agentbox_v0.1.4_linux_arm64/deploy/release.py activate --version v0.1.4
```

以上示例为 arm64，amd64 主机请选择对应包。首次安装脚本不会升级已有安装。

### v0.1.2 升级至 v0.1.3

可保留原配置、工作空间、用户与历史直接升级，无需卸载。v0.1.3 首次启动自动将数据库从 schema 3 迁移到 8；`activate` 会在停服后用旧版本备份，并由新版本验证。迁移后不能直接激活 v0.1.2 回退，需恢复升级前的配套备份到新目录。

```bash
# 先下载并校验匹配架构的 v0.1.3 包，再解压到新目录；以下为 arm64 示例
sudo python3 /绝对路径/agentbox_v0.1.3_linux_arm64/deploy/release.py install --package /绝对路径/agentbox_v0.1.3_linux_arm64
sudo python3 /绝对路径/agentbox_v0.1.3_linux_arm64/deploy/release.py activate --version v0.1.3
```

v0.1.2 默认工作空间镜像已经包含 Git/Python，无须仅为 Git 功能重建镜像。自定义镜像需提供 Git、timeout 和 Python 3；客户端与服务端传输网桥必须互通。系统设置中的工作空间镜像不会随服务端包自动切换。首次安装脚本不会升级现有服务。

### 控制台一键升级

先手工升级到包含在线升级功能的版本，后续可由管理员在「关于与更新」点击「升级并重启」。支持以 root 运行的标准 Linux/systemd 版本目录安装，需要 Python 3、systemd-run 和未修改的 agentbox.service（无自定义 drop-in）。不满足条件时页面显示手工升级说明。

升级固定所选正式版本，下载并强制校验 SHA256SUMS，检查配置/数据库兼容性，停服后创建并验证系统备份，再切换版本、更新随包客户端并检查服务健康。工作空间镜像仍单独管理，系统备份不包含工作区一致性快照。网页显示各阶段状态；刷新或断线后可继续查询，核对实际运行版本后提示刷新页面。

升级会短暂断开 HTTP/WebSocket 并可能中断对话，请先结束正在进行的任务。任务由独立 systemd 服务执行，关闭网页不会取消，最长运行 30 分钟。页面提供任务日志命令；服务未恢复时在服务器检查该任务日志及 `journalctl -u agentbox`。下载/校验失败不停止原服务，版本切换前失败会尝试启动原服务；切换后不自动回退，避免数据库不兼容。

新增 Git 连接按用户管理，可跨空间复用，仓库按 remote 绑定；本地提交不自动推送。支持 OAuth/PAT/SSH、公司 CA/内网路由、共享账号和 PR/MR。终端授权有效期 30 分钟，可单独撤销；长期凭证留在服务端。OAuth 需管理员注册对应实例的应用。

## 备份

在线系统备份覆盖数据库、配置、账号凭证与模板，不包含完整工作区：

```bash
sudo /opt/agentbox/current/agentbox backup --config /etc/agentbox/config.json --output /安全备份目录/system.tar.gz
sudo /opt/agentbox/current/agentbox backup-verify /安全备份目录/system.tar.gz
```

完整备份需先结束任务、停止相关工作空间容器及 agentbox 服务，再添加 `--full`；仅停服务端不足以取得完整一致性备份。`restore --to <不存在的新目录> <备份包>` 恢复到新目录，恢复后需检查配置、凭证和容器挂载再启动。安装器不自动配置定时备份。

## abox-link 客户端

下载对应系统/架构的 `abox-link` 包并校验、解压。无参数运行打开本机控制台；通过浏览器中的内网隧道页面取得配对信息。无头模式用 `abox-link --help` 查看参数。

发布平台：Linux amd64/arm64、macOS amd64/arm64、Windows amd64。v0.1.1 起安装/升级会把随包编译好的五个平台客户端放到 `/var/lib/agentbox/abox-link/`，控制台直接提供下载，不需要服务器安装 Go 或用户自行编译。

## 许可证与验证范围

发布包携带 `LICENSE`、`NOTICE` 及 `third_party/` 声明。工作空间镜像由用户本机从官方源下载 CLI 构建，Claude Code、Codex CLI 和模型服务遵循各自条款。

发布验证覆盖包校验、Linux 服务登录、工作空间、文件/Git、终端用量、重启、备份恢复与迁移。v0.1.1 增加客户端安装、默认保留数据卸载、彻底卸载与重装回归。安装器自动化演练中的镜像构建和 systemctl 为模拟调用，干净主机上的 apt 安装与开机自启尚未验收。
