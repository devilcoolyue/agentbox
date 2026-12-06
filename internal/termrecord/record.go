// Package termrecord turns the transcript an interactive Claude Code session
// writes (~/.claude/projects/<cwd>/<session>.jsonl) into the compact, append-only
// events behind the terminal page's record view.
//
// The view exists so that a phone can read a running task without the terminal's
// screen updates: only what was said and done is sent, long tool output is cut
// here, and every event carries the byte offset of its line so that a client can
// resume, page backwards and tell events apart without any server-side state.
package termrecord

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Event kinds.
const (
	KindUser    = "user"    // something the user said
	KindText    = "text"    // the agent's reply
	KindTool    = "tool"    // a tool call
	KindResult  = "result"  // the outcome of the call with the same ID
	KindStop    = "stop"    // the user interrupted
	KindTurn    = "turn"    // the turn finished after MS milliseconds
	KindCompact = "compact" // earlier context was summarised
)

// Event is one thing worth showing. At and N identify it: the byte offset of its
// transcript line and its position within that line.
type Event struct {
	At     int64           `json:"at"`
	N      int             `json:"n,omitempty"`
	Kind   string          `json:"kind"`
	TS     int64           `json:"ts,omitempty"` // Unix milliseconds
	ID     string          `json:"id,omitempty"`
	Name   string          `json:"name,omitempty"`
	Text   string          `json:"text,omitempty"`
	Detail string          `json:"detail,omitempty"`
	Input  json.RawMessage `json:"input,omitempty"` // AskUserQuestion and TodoWrite only
	Bad    bool            `json:"bad,omitempty"`
	Queued bool            `json:"queued,omitempty"` // said while the agent was working, part of the same turn
	MS     int64           `json:"ms,omitempty"`
}

const (
	maxSaid    = 64 << 10 // what the user or the agent said
	maxSummary = 300
	maxDetail  = 3 << 10 // tool input and output
	maxInput   = 32 << 10
)

type row struct {
	Type             string `json:"type"`
	Subtype          string `json:"subtype"`
	Timestamp        string `json:"timestamp"`
	IsMeta           bool   `json:"isMeta"`
	IsSidechain      bool   `json:"isSidechain"`
	IsCompactSummary bool   `json:"isCompactSummary"`
	DurationMS       int64  `json:"durationMs"`
	Origin           struct {
		Kind string `json:"kind"`
	} `json:"origin"`
	Message struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
	Attachment struct {
		Type        string          `json:"type"`
		Prompt      json.RawMessage `json:"prompt"`
		CommandMode string          `json:"commandMode"`
	} `json:"attachment"`
}

type block struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"`
}

// Parse returns the events of one transcript line that starts at offset at.
// sidechain says whether the file is a subagent's own transcript; in the main
// transcript such rows belong to somebody else's conversation and are skipped.
func Parse(line []byte, at int64, sidechain bool) []Event {
	if len(line) == 0 || line[0] != '{' {
		return nil
	}
	var r row
	if json.Unmarshal(line, &r) != nil || r.IsSidechain != sidechain {
		return nil
	}
	var out []Event
	add := func(e Event) {
		e.At, e.N = at, len(out)
		if t, err := time.Parse(time.RFC3339Nano, r.Timestamp); err == nil {
			e.TS = t.UnixMilli()
		}
		out = append(out, e)
	}
	switch r.Type {
	case "assistant":
		for _, b := range blocks(r.Message.Content) {
			switch b.Type {
			case "text":
				if text := strings.TrimSpace(b.Text); text != "" {
					add(Event{Kind: KindText, Text: cut(text, maxSaid)})
				}
			case "tool_use":
				e := Event{Kind: KindTool, ID: b.ID, Name: b.Name}
				e.Text, e.Detail = describe(b.Name, b.Input)
				if (b.Name == "AskUserQuestion" || b.Name == "TodoWrite") && len(b.Input) <= maxInput {
					e.Input = b.Input
				}
				add(e)
			}
		}
	case "user":
		if r.IsCompactSummary {
			return nil
		}
		var said []string
		for _, b := range blocks(r.Message.Content) {
			switch b.Type {
			case "tool_result":
				add(Event{Kind: KindResult, ID: b.ToolUseID, Bad: b.IsError, Detail: cut(strings.TrimSpace(plain(b.Content)), maxDetail)})
			case "text":
				if strings.HasPrefix(b.Text, "[Request interrupted by user") {
					add(Event{Kind: KindStop})
				} else {
					said = append(said, b.Text)
				}
			case "image":
				said = append(said, "[image]")
			}
		}
		if r.IsMeta || r.Origin.Kind != "" && r.Origin.Kind != "human" && !sidechain {
			return out
		}
		if text := userText(strings.Join(said, "\n")); text != "" {
			add(Event{Kind: KindUser, Text: cut(text, maxSaid)})
		}
	case "attachment":
		// A message typed while the agent was working reaches it this way.
		if r.Attachment.Type != "queued_command" || r.Attachment.CommandMode == "task-notification" {
			return nil
		}
		if text := userText(plain(r.Attachment.Prompt)); text != "" {
			add(Event{Kind: KindUser, Text: cut(text, maxSaid), Queued: true})
		}
	case "system":
		switch r.Subtype {
		case "turn_duration":
			add(Event{Kind: KindTurn, MS: r.DurationMS})
		case "compact_boundary":
			add(Event{Kind: KindCompact})
		}
	}
	return out
}

func blocks(raw json.RawMessage) []block {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return []block{{Type: "text", Text: text}}
	}
	var list []block
	_ = json.Unmarshal(raw, &list)
	return list
}

// plain flattens content that is either a string or a list of blocks.
func plain(raw json.RawMessage) string {
	var parts []string
	for _, b := range blocks(raw) {
		if b.Type == "text" {
			parts = append(parts, b.Text)
		}
	}
	return strings.Join(parts, "\n")
}

var (
	reminderRE = regexp.MustCompile(`(?s)<system-reminder>.*?</system-reminder>`)
	pastedRE   = regexp.MustCompile(`\n?</?pasted_content[^>]*>\n?`)
	commandRE  = regexp.MustCompile(`(?s)<command-name>(.*?)</command-name>`)
	argsRE     = regexp.MustCompile(`(?s)<command-args>(.*?)</command-args>`)
	bashRE     = regexp.MustCompile(`(?s)^\s*<bash-input>(.*?)</bash-input>`)
)

// userText undoes the wrapping Claude Code puts around what the user typed and
// returns "" for rows it writes on its own behalf.
func userText(s string) string {
	s = strings.TrimSpace(reminderRE.ReplaceAllString(s, ""))
	if m := commandRE.FindStringSubmatch(s); m != nil {
		name := strings.TrimSpace(m[1])
		if a := argsRE.FindStringSubmatch(s); a != nil {
			name += " " + strings.TrimSpace(a[1])
		}
		return strings.TrimSpace(name)
	}
	if m := bashRE.FindStringSubmatch(s); m != nil {
		return "! " + strings.TrimSpace(m[1])
	}
	for _, tag := range []string{"<task-notification>", "<local-command-", "<bash-stdout>", "<bash-stderr>"} {
		if strings.HasPrefix(s, tag) {
			return ""
		}
	}
	return strings.TrimSpace(pastedRE.ReplaceAllString(s, "\n"))
}

// describe picks the one line that says what a call is about, plus the longer
// body shown when it is opened.
func describe(name string, raw json.RawMessage) (summary, detail string) {
	var in map[string]any
	if json.Unmarshal(raw, &in) != nil {
		return "", ""
	}
	get := func(k string) string { v, _ := in[k].(string); return v }
	switch name {
	case "Bash":
		summary, detail = get("description"), get("command")
		if summary == "" {
			summary = detail
		}
	case "Read", "Write", "Edit", "MultiEdit":
		summary = get("file_path")
		detail = get("content")
		if name == "Edit" {
			detail = prefixed("- ", get("old_string")) + prefixed("+ ", get("new_string"))
		}
	case "NotebookEdit":
		summary, detail = get("notebook_path"), get("new_source")
	case "Grep", "Glob":
		summary, detail = get("pattern"), get("path")
	case "WebFetch":
		summary, detail = get("url"), get("prompt")
	case "WebSearch", "ToolSearch":
		summary = get("query")
	case "Agent", "Task":
		summary, detail = get("description"), get("prompt")
	case "Skill":
		summary = get("skill")
	case "AskUserQuestion", "TodoWrite":
	default:
		if body, err := json.MarshalIndent(in, "", "  "); err == nil && len(in) > 0 {
			detail = string(body)
		}
	}
	summary, _, _ = strings.Cut(strings.TrimSpace(summary), "\n")
	return cut(summary, maxSummary), cut(detail, maxDetail)
}

func prefixed(p, s string) string {
	if s == "" {
		return ""
	}
	return p + strings.ReplaceAll(strings.TrimSuffix(s, "\n"), "\n", "\n"+p) + "\n"
}

// cut shortens s to at most n bytes on a rune boundary.
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n] + "…"
}
