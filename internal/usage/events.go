package usage

// 用量落库：把 provider 在回合收尾时报的 token 与费用写进 usage_events。
//
// 用量和额度扣减仍由 store.InsertUsage 在同一事务中完成。
//
// 两种 agent 报的形状完全不同：
//
//   claude  {"type":"result", "total_cost_usd":…, "duration_ms":…,
//            "usage":{…}, "modelUsage":{"<model>":{…}}}
//   codex   {"type":"turn.completed", "usage":{input_tokens, cached_input_tokens,
//            output_tokens}, "requests":[…]}
//
// app-server 路径的 codex 收尾事件另带 requests（每次模型请求一项），据此逐次
// 计价并在使用记录里展开，见 requests.go。
//
// Claude 网页对话走 claude_messages.go 的消息 ID 去重及 transcript 补全。
// result.modelUsage / total_cost_usd 在续聊时可能累计整段会话，不能用于单轮扣款。
// 只有不 resume 的独立起标题进程可以直接使用其 result。

import (
	"agentbox/internal/config"
	"encoding/json"
	"math"
	"sort"

	"agentbox/internal/store"
)

// claudeResult 是 claude stream-json 的收尾事件里与计费相关的部分。
type claudeResult struct {
	DurationMS int64   `json:"duration_ms"`
	CostUSD    float64 `json:"total_cost_usd"`
	Usage      struct {
		Input      int64 `json:"input_tokens"`
		Output     int64 `json:"output_tokens"`
		CacheRead  int64 `json:"cache_read_input_tokens"`
		CacheWrite int64 `json:"cache_creation_input_tokens"`
	} `json:"usage"`
	ModelUsage map[string]struct {
		Input      int64   `json:"inputTokens"`
		Output     int64   `json:"outputTokens"`
		CacheRead  int64   `json:"cacheReadInputTokens"`
		CacheWrite int64   `json:"cacheCreationInputTokens"`
		CostUSD    float64 `json:"costUSD"`
		// Provider 是 claude 自己说这一段谁服务的（实测 "firstParty"）。存下来
		// 是为了在使用记录里一眼分清官方直连与中转站，别的地方不依赖它。
		Provider string `json:"provider"`
	} `json:"modelUsage"`
}

// codexTurn 是 codex 的回合收尾事件。app-server 路径由 appserver.go 翻译产出，
// exec --json 回退路径由 codex 自己产出——实测（codex-cli 0.145.0）两者形状一致。
type codexTurn struct {
	Usage struct {
		Input      int64 `json:"input_tokens"`
		Cached     int64 `json:"cached_input_tokens"`
		CacheWrite int64 `json:"cache_write_input_tokens"`
		Output     int64 `json:"output_tokens"`
		// Reasoning 已经含在 Output 里，实测同一回合 output=150 / reasoning=143
		// 而答案本身只有两三个 token。单独累加会把思考部分算两遍，所以这里
		// 只解析出来占位、不参与计算。
		Reasoning int64 `json:"reasoning_output_tokens"`
	} `json:"usage"`
}

// microUSD 把 provider 报的美元浮点转成整数微美元。四舍五入的误差在 1e-6
// 美元以内且确定，换来的是报表求和不再受 float 累积误差影响。
func microUSD(usd float64) int64 { return int64(math.Round(usd * 1e6)) }

// ParseUsage 把一行回合收尾事件翻成用量流水；不是用量事件时返回 nil。
// base 提供归属信息（用户/会话/线程/回合/agent/账号，以及回合请求的模型）,
// 其余字段由事件本身填。纯函数，便于直接对着真实事件样本测试。
//
// cumulative 仅用于独立 Claude 起标题进程；网页对话不能调用 result 回退。
func ParseUsage(line []byte, base store.UsageEvent) (evs []store.UsageEvent, cumulative bool) {
	var probe struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(line, &probe) != nil {
		return nil, false
	}

	switch probe.Type {
	case "result":
		if base.Kind != store.UsageKindTitle {
			return nil, false
		}
		var r claudeResult
		if json.Unmarshal(line, &r) != nil {
			return nil, false
		}
		base.DurationMS = r.DurationMS

		// 无 modelUsage（较旧的 claude）时退回顶层 usage，模型记为本回合请求
		// 的那个；此时子 agent 的消耗确实统计不到，属已知精度损失。
		if len(r.ModelUsage) == 0 {
			u := r.Usage
			if u.Input == 0 && u.Output == 0 && u.CacheRead == 0 && u.CacheWrite == 0 {
				return nil, false
			}
			ev := base
			ev.InputTokens, ev.OutputTokens = u.Input, u.Output
			ev.CacheReadTokens, ev.CacheWriteTokens = u.CacheRead, u.CacheWrite
			ev.CostMicroUSD = microUSD(r.CostUSD)
			ev.Raw = string(line)
			return []store.UsageEvent{ev}, true
		}

		// 按模型名排序，保证同一回合的行顺序稳定（测试与人工核对都靠这个）。
		models := make([]string, 0, len(r.ModelUsage))
		for m := range r.ModelUsage {
			models = append(models, m)
		}
		sort.Strings(models)

		out := make([]store.UsageEvent, 0, len(models))
		for i, m := range models {
			u := r.ModelUsage[m]
			ev := base
			ev.Model = m
			ev.InputTokens, ev.OutputTokens = u.Input, u.Output
			ev.CacheReadTokens, ev.CacheWriteTokens = u.CacheRead, u.CacheWrite
			ev.CostMicroUSD = microUSD(u.CostUSD)
			ev.Provider = u.Provider
			if i == 0 { // 原始事件整回合存一份就够，避免每行重复几 KB
				ev.Raw = string(line)
			}
			out = append(out, ev)
		}
		return out, true

	case "turn.completed", "turn.failed":
		// app-server 路径给中断/失败的回合也带上已发生请求的用量；exec 的
		// turn.failed 不带 usage，下面按全零跳过。
		var t codexTurn
		if json.Unmarshal(line, &t) != nil {
			return nil, false
		}
		u := t.Usage
		if u.Input == 0 && u.Output == 0 && u.Cached == 0 {
			return nil, false
		}
		// codex 的 cached_input_tokens 是 input_tokens 的子集，减掉才能和 claude
		// 那侧的「未命中缓存的输入」对齐。实测确认：同一账号连跑两回合，第二回合
		// 多喂约 2000 token 填充后 input 10434→12455 而 cached 恒为 8576；若 input
		// 只计未命中部分，仅六个 token 的用户输入不可能得出 10434。
		ev := base
		ev.InputTokens = u.Input - u.Cached
		if ev.InputTokens < 0 {
			ev.InputTokens = 0
		}
		ev.CacheReadTokens = u.Cached
		ev.CacheWriteTokens = u.CacheWrite
		ev.OutputTokens = u.Output // 已含 reasoning，勿再加
		// codex 不报费用，留 0，等定价表就位后按 token 折算。
		ev.Raw = string(line)
		return []store.UsageEvent{ev}, false
	}
	return nil, false
}

// Tally 把一个回合里的所有收尾事件收敛成一份账，回合结束时落库；网页回合
// （NewChatTally）的每次请求在报上来时就先结算，收尾只补其余的。
//
// Claude 对话按消息 ID 收集，只有独立起标题保留 result 覆盖语义。
// Codex turn.completed 保持原有增量语义。
type Tally struct {
	pricing       *config.PricingState
	evs           []store.UsageEvent
	claude        *claudeMeter
	settlementErr error
	// Codex 网页对话：会话 home 与压缩过的回合，结算时补远程压缩请求。
	codexHome  string
	codexTurns []codexTurnEnd
	// svc 让网页回合的每次请求一报上来就结算（NewChatTally），使用记录与余额
	// 跟着长回合一次次走，不等收尾；为空时全部留到收尾。codexLive 是这样记下的
	// Codex 请求行，收尾展开时按 raw 认出、不再记；codexRetry 是当场写库失败、
	// 留给收尾重记的。
	svc        *Service
	codexLive  []store.UsageEvent
	codexRetry []store.UsageEvent
}

// MeterSuggestion also bills the prompt-suggestion request a Claude chat turn
// was started with; it only adds spend that the CLI's own totals show.
func (t *Tally) MeterSuggestion() {
	if t.claude != nil {
		t.claude.suggest = true
	}
}

// SettlementError reports unresolved accounting without adding a second
// settlement/retry path or changing the ledger transaction.
func (t *Tally) SettlementError() error { return t.settlementErr }

// PromptCache reports the main conversation's latest request of a Claude turn;
// zero for other agents and before the first request.
func (t *Tally) PromptCache() PromptCache {
	if t.claude == nil {
		return PromptCache{}
	}
	return t.claude.prompt
}

// CompletedClaudeRequest reports the latest completed main response. A
// request that only started can supply usage for billing without replacing it.
func (t *Tally) CompletedClaudeRequest() ClaudeCacheRequest {
	if t.claude == nil {
		return ClaudeCacheRequest{}
	}
	return t.claude.completed
}

// Settled counts the rows this turn has already booked as its requests ended;
// it grows mid-turn, so a change means the turn's recorded cost moved.
func (t *Tally) Settled() int {
	n := len(t.codexLive)
	if t.claude != nil {
		n += t.claude.liveRows
	}
	return n
}

// observe 把一行事件并进汇总；不是用量事件就什么也不做。
// Claude 的保活请求与对话同样逐条消息计量，只是种类保持 keepalive。
func (t *Tally) Observe(base store.UsageEvent, line []byte) {
	if base.Agent == config.AgentClaude && base.Kind != store.UsageKindTitle {
		if base.Kind != store.UsageKindKeepalive {
			base.Kind = store.UsageKindChat
		}
		if t.claude == nil {
			t.claude = newClaudeMeter()
		}
		t.claude.observe(base, line)
		return
	}
	if t.codexHome != "" {
		t.observeCodexTurnEnd(base, line)
	}
	if t.svc != nil && t.settleCodexRequest(base, line) {
		return
	}
	evs, cumulative := ParseUsage(line, base)
	if len(evs) == 0 {
		return
	}
	if cumulative {
		t.evs = evs
		return
	}
	t.evs = append(t.evs, evs...)
}
