package server

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"path/filepath"
	"strings"

	"agentbox/internal/agent"
	"agentbox/internal/chat"
	"agentbox/internal/store"
)

// pausedKeepaliveCommand resumes a quota-paused chat only through the last
// completed response, when the transcript still ends its completed responses
// there. Otherwise it says why, and the caller resumes the whole conversation
// as for any other point: that may write the tail into the cache again, but it
// still reads the prefix, which is better than letting it expire.
func (s *Server) pausedKeepaliveCommand(sess store.Session, p chat.CachePoint) ([]string, string) {
	if !providerSessionRe.MatchString(p.Conversation) {
		return nil, "not a Claude conversation id"
	}
	root, err := s.openDataDir(filepath.Join(s.homeDir(sess), ".claude", "projects", "-workspace"))
	if err != nil {
		return nil, err.Error()
	}
	defer root.Close()
	f, err := root.OpenFile(p.Conversation + ".jsonl")
	if err != nil {
		return nil, err.Error()
	}
	defer f.Close()
	uuid, version := pausedKeepaliveBoundary(f, p.Conversation, p.MessageID)
	if uuid == "" || uuid != p.AssistantUUID {
		return nil, "the transcript no longer ends its completed responses at " + p.MessageID
	}
	cmd, err := agent.KeepaliveCommandAt(p.Conversation, uuid, version, p.Model, p.Effort, p.Control, p.TaskTools)
	if err != nil {
		return nil, err.Error()
	}
	return cmd, ""
}

// pausedKeepaliveBoundary rejects a newer completed response or compaction.
// User and tool results can follow the boundary. The CLI retains those on
// disk for the real continuation and excludes them from the keepalive.
func pausedKeepaliveBoundary(r io.Reader, conversation, messageID string) (uuid, version string) {
	input := &io.LimitedReader{R: r, N: 128<<20 + 1}
	scan := bufio.NewScanner(input)
	scan.Buffer(make([]byte, 64<<10), 32<<20)
	for scan.Scan() {
		line := bytes.TrimSpace(scan.Bytes())
		if len(line) == 0 {
			continue
		}
		var row struct {
			Type, Subtype, UUID, Version, Entrypoint string
			SessionID, AgentID                       string
			IsSidechain                              bool
			Message                                  struct {
				ID, Model  string
				StopReason string `json:"stop_reason"`
			}
		}
		if json.Unmarshal(line, &row) != nil {
			return "", ""
		}
		if row.SessionID != conversation || row.IsSidechain || row.AgentID != "" {
			continue
		}
		if row.Type == "system" && row.Subtype == "compact_boundary" {
			uuid, version = "", ""
		}
		if row.Type == "assistant" && row.Message.ID != "" && row.Message.Model != "" &&
			!strings.HasPrefix(row.Message.Model, "<") && row.Message.StopReason != "" {
			if row.Message.ID == messageID && row.Entrypoint == "sdk-cli" {
				uuid, version = row.UUID, row.Version
			} else if uuid != "" {
				return "", ""
			}
		}
	}
	if scan.Err() != nil || input.N == 0 {
		return "", ""
	}
	return uuid, version
}
