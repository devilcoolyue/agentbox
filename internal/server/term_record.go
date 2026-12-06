package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gorilla/websocket"

	"agentbox/internal/config"
	"agentbox/internal/dockerx"
	"agentbox/internal/safefs"
	"agentbox/internal/store"
	"agentbox/internal/termrecord"
)

// The terminal page's record view (web/src/term-record.ts) shows what the Claude
// Code running in a terminal tab said and did, instead of its screen. A screen is
// redrawn over the network for every key and scroll; the record is text the
// browser keeps, so reading it costs nothing however slow the link is.
//
// Nothing here starts an agent. The content comes from the transcript the CLI
// writes into the session home (a host bind mount, like terminal usage), its
// state from ~/.claude/sessions/<pid>.json, and what the user types is entered
// into the same tmux pane key by key, so the terminal stays the only session.
const (
	recordPoll = 700 * time.Millisecond
	// Which process sits in which pane is asked inside the container only when the
	// set of state files changes, and otherwise this often (a pid can die without
	// removing its file).
	recordLocateEvery = 20 * time.Second
	recordMaxText     = 8000 // runes; typing is paced, see recordKeys
	recordMaxAgents   = 60
	recordAgentTail   = 64 << 10
)

var (
	recordPIDFile = regexp.MustCompile(`^([0-9]{1,10})\.json$`)
	recordAgentRe = regexp.MustCompile(`^agent-([A-Za-z0-9_-]{1,64})\.meta\.json$`)
)

// recordProc is an interactive Claude Code found in a terminal tab.
type recordProc struct {
	pid, start string // start is the kernel's start time, which makes a pid unique
	pane       string
	active     bool
	depth      int
}

// recordState is what the CLI says about itself.
type recordState struct {
	SessionID string `json:"sessionId"`
	ProcStart string `json:"procStart"`
	Kind      string `json:"kind"`
	Status    string `json:"status"` // busy, idle, waiting, shell; empty on versions without it
	Waiting   string `json:"waitingFor"`
	Since     int64  `json:"statusUpdatedAt"`
}

type recordTerminal struct {
	Conversation string `json:"conversation"`
	Status       string `json:"status"`
	Waiting      string `json:"waiting,omitempty"`
	Since        int64  `json:"since,omitempty"`

	proc recordProc
}

// termRecords caches pane lookups and serialises typing, both per workspace.
// exec and home are replaced in tests.
type termRecords struct {
	mu     sync.Mutex
	spaces map[string]*recordSpace
	exec   func(ctx context.Context, containerID string, cmd []string, stdin string) (string, error)
	home   func(sess store.Session) (*safefs.Root, error) // the session's .claude
	inside string                                         // the home directory as the container sees it
}

type recordSpace struct {
	mu        sync.Mutex // held while looking up, so that viewers share one exec
	signature string
	at        time.Time
	procs     map[string][]recordProc

	typing sync.Mutex
}

func (s *Server) newTermRecords() *termRecords {
	return &termRecords{
		spaces: map[string]*recordSpace{},
		inside: dockerx.ContainerHome,
		exec: func(ctx context.Context, containerID string, cmd []string, stdin string) (string, error) {
			return s.dock.ExecCapture(ctx, containerID, cmd, nil, stdin)
		},
		home: func(sess store.Session) (*safefs.Root, error) {
			return s.openDataDir(filepath.Join(s.homeDir(sess), ".claude"))
		},
	}
}

func (t *termRecords) space(id string) *recordSpace {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.spaces[id] == nil {
		t.spaces[id] = &recordSpace{}
	}
	return t.spaces[id]
}

// recordLocate prints "<pid> <start> <terminal> <pane> <active> <depth>" for every
// state file whose process descends from a pane of one of the given terminals.
const recordLocate = `export TMUX_TMPDIR=/tmp; unset TMUX
home=$1; shift
declare -A pane
for t in "$@"; do
  sock=default; name=main
  [ "$t" = main ] || { sock=abox-client-$t; name=work; }
  while read -r pid rest; do pane[$pid]="$t $rest"; done < <(tmux -L "$sock" list-panes -s -t "=$name" -F '#{pane_pid} #{pane_id} #{?window_active,#{pane_active},0}' 2>/dev/null)
done
for f in "$home"/.claude/sessions/*.json; do
  pid=${f##*/}; pid=${pid%.json}; start=
  case $pid in ''|*[!0-9]*) continue ;; esac
  p=$pid
  for ((i = 0; i < 32; i++)); do
    { s=$(</proc/"$p"/stat); } 2>/dev/null || break
    read -ra v <<<"${s##*) }"
    [ -n "$start" ] || start=${v[19]}
    if [ -n "${pane[$p]}" ]; then echo "$pid $start ${pane[$p]} $i"; break; fi
    p=${v[1]}
    ((p > 1)) || break
  done
done
exit 0`

func parseRecordLocate(out string) map[string][]recordProc {
	procs := map[string][]recordProc{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) != 6 {
			continue
		}
		depth, _ := strconv.Atoi(f[5])
		procs[f[2]] = append(procs[f[2]], recordProc{pid: f[0], start: f[1], pane: f[3], active: f[4] == "1", depth: depth})
	}
	for _, list := range procs {
		// The pane being looked at wins; inside it, the outermost Claude does.
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].active != list[j].active {
				return list[i].active
			}
			return list[i].depth < list[j].depth
		})
	}
	return procs
}

// recordTerminals says which conversation each Claude terminal of the workspace is in.
func (s *Server) recordTerminals(ctx context.Context, sess store.Session, claude *safefs.Root, fresh bool) (map[string]recordTerminal, error) {
	entries, err := claude.ReadDirLimit("sessions", 4000)
	if err != nil {
		return map[string]recordTerminal{}, nil // Claude Code has never run here
	}
	keys := []string{"main"}
	open, err := s.store.ClientTerminals(sess.ID)
	if err != nil {
		return nil, err
	}
	for _, t := range open {
		if t.State == "open" && t.Kind == "agent" {
			keys = append(keys, t.ID)
		}
	}
	signature := sess.ContainerID + " " + strings.Join(keys, " ")
	for _, e := range entries {
		if recordPIDFile.MatchString(e.Name()) {
			signature += " " + e.Name()
		}
	}

	space := s.records.space(sess.ID)
	space.mu.Lock()
	if fresh || space.signature != signature || time.Since(space.at) > recordLocateEvery {
		cmd := append([]string{"timeout", "-k", "2", "10", "/bin/bash", "-c", recordLocate, "record", s.records.inside}, keys...)
		out, err := s.records.exec(ctx, sess.ContainerID, cmd, "")
		if err != nil {
			space.mu.Unlock()
			return nil, err
		}
		space.procs, space.signature, space.at = parseRecordLocate(out), signature, time.Now()
	}
	procs := space.procs
	space.mu.Unlock()

	found := map[string]recordTerminal{}
	for key, list := range procs {
		for _, p := range list {
			raw, err := claude.ReadFile("sessions/"+p.pid+".json", 64<<10)
			var st recordState
			if err != nil || json.Unmarshal(raw, &st) != nil || st.ProcStart != p.start ||
				st.Kind != "interactive" || !providerSessionRe.MatchString(st.SessionID) {
				continue
			}
			found[key] = recordTerminal{Conversation: st.SessionID, Status: st.Status, Waiting: st.Waiting, Since: st.Since, proc: p}
			break
		}
	}
	return found, nil
}

// recordFile finds a conversation's transcript, or a subagent's. Claude Code files
// it under the directory it was started in, which the state file does not settle.
func recordFile(claude *safefs.Root, conversation, agent string) (string, bool) {
	dirs, err := claude.ReadDirLimit("projects", 2000)
	if err != nil {
		return "", false
	}
	for _, d := range dirs {
		name := path.Join("projects", d.Name(), conversation+".jsonl")
		if agent != "" {
			name = path.Join("projects", d.Name(), conversation, "subagents", "agent-"+agent+".jsonl")
		}
		if info, err := claude.Lstat(name); err == nil && info.Mode().IsRegular() {
			return name, true
		}
	}
	return "", false
}

type recordAgent struct {
	ID    string `json:"id"`
	Tool  string `json:"tool"` // the Agent call in the main transcript
	Name  string `json:"name"`
	State string `json:"state,omitempty"` // done, stopped; empty while running or unknown
	Doing string `json:"doing,omitempty"` // the last thing it said or did
	Call  string `json:"call,omitempty"`  // tool name when Doing describes a call
	TS    int64  `json:"ts,omitempty"`
}

type recordAgentCache struct {
	size, meta int64
	view       recordAgent
}

// recordAgents lists the conversation's subagents, rereading only changed files.
func recordAgents(claude *safefs.Root, transcript string, cache map[string]recordAgentCache) []recordAgent {
	dir, err := claude.Sub(path.Join(strings.TrimSuffix(transcript, ".jsonl"), "subagents"))
	if err != nil {
		return nil
	}
	defer dir.Close()
	entries, err := dir.ReadDirLimit(".", 4000)
	if err != nil {
		return nil
	}
	type item struct {
		id         string
		size, meta int64
		mod        time.Time
	}
	var items []item
	for _, e := range entries {
		m := recordAgentRe.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		meta, err := dir.Lstat(e.Name())
		log, err2 := dir.Lstat("agent-" + m[1] + ".jsonl")
		if err != nil || err2 != nil {
			continue
		}
		items = append(items, item{m[1], log.Size(), meta.ModTime().UnixNano(), log.ModTime()})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].mod.After(items[j].mod) })
	if len(items) > recordMaxAgents {
		items = items[:recordMaxAgents]
	}
	out := []recordAgent{}
	for _, it := range items {
		c, ok := cache[it.id]
		if !ok || c.size != it.size || c.meta != it.meta {
			c = recordAgentCache{size: it.size, meta: it.meta, view: readRecordAgent(dir, it.id)}
			cache[it.id] = c
		}
		if c.view.Tool != "" {
			out = append(out, c.view)
		}
	}
	slices.SortFunc(out, func(a, b recordAgent) int { return strings.Compare(a.ID, b.ID) })
	return out
}

func readRecordAgent(dir *safefs.Root, id string) recordAgent {
	var meta struct {
		Description string `json:"description"`
		ToolUseID   string `json:"toolUseId"`
		Finished    bool   `json:"finished"`
		Stopped     bool   `json:"stoppedByUser"`
	}
	raw, err := dir.ReadFile("agent-"+id+".meta.json", 64<<10)
	if err != nil || json.Unmarshal(raw, &meta) != nil {
		return recordAgent{}
	}
	a := recordAgent{ID: id, Tool: meta.ToolUseID, Name: meta.Description}
	switch {
	case meta.Finished:
		a.State = "done"
	case meta.Stopped:
		a.State = "stopped"
	}
	f, err := dir.OpenFile("agent-" + id + ".jsonl")
	if err != nil {
		return a
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return a
	}
	for _, e := range termrecord.Tail(f, info.Size(), recordAgentTail, true) {
		a.TS = max(a.TS, e.TS)
		switch e.Kind {
		case termrecord.KindText:
			line, _, _ := strings.Cut(e.Text, "\n")
			a.Doing, a.Call = line, ""
		case termrecord.KindTool:
			a.Doing, a.Call = e.Text, e.Name
		}
	}
	if utf8.RuneCountInString(a.Doing) > 120 {
		a.Doing = string([]rune(a.Doing)[:120]) + "…"
	}
	return a
}

// recordMessage is one frame of the stream. A frame carries only what changed.
type recordMessage struct {
	Type string `json:"type"` // log, state, agents, tasks

	// log: events of one conversation; Reset replaces what the client has and
	// comes with its agents.
	Conversation string             `json:"conversation,omitempty"`
	Reset        bool               `json:"reset,omitempty"`
	From         int64              `json:"from,omitempty"`
	Next         int64              `json:"next,omitempty"`
	Events       []termrecord.Event `json:"events,omitempty"`

	// state: every Claude terminal of the workspace. Now lets the browser show
	// running times although its clock differs.
	Terminals map[string]recordTerminal `json:"terminals,omitempty"`
	Now       int64                     `json:"now,omitempty"`

	Agents []recordAgent `json:"agents,omitempty"`
	Tasks  []chatTask    `json:"tasks,omitempty"`
}

// recordStream follows one terminal (or one subagent) for one viewer.
type recordStream struct {
	s        *Server
	sess     store.Session
	terminal string
	agent    string // a subagent's transcript instead of the terminal's
	send     func(recordMessage) error

	conversation string
	next         int64
	file         string
	states       string
	agents       string
	tasks        string
	agentCache   map[string]recordAgentCache
	located      bool
}

func jsonKey(v any) string { b, _ := json.Marshal(v); return string(b) }

// step sends whatever is new. Files that vanish or cannot be read are treated as
// not there yet; only a broken connection is an error.
func (r *recordStream) step(ctx context.Context) error {
	claude, err := r.s.records.home(r.sess)
	if err != nil {
		if !r.located {
			r.located = true
			return r.send(recordMessage{Type: "state", Now: time.Now().UnixMilli()})
		}
		return nil
	}
	defer claude.Close()

	status := ""
	if r.agent == "" {
		terminals, err := r.s.recordTerminals(ctx, r.sess, claude, !r.located)
		if err != nil {
			return err
		}
		r.located = true
		if key := jsonKey(terminals); key != r.states {
			r.states = key
			if err := r.send(recordMessage{Type: "state", Terminals: terminals, Now: time.Now().UnixMilli()}); err != nil {
				return err
			}
		}
		// After the CLI exits the last conversation stays readable.
		if cur, ok := terminals[r.terminal]; ok {
			status = cur.Status
			if cur.Conversation != r.conversation {
				r.conversation, r.next, r.file = cur.Conversation, -1, ""
				r.agents, r.tasks, r.agentCache = "", "", map[string]recordAgentCache{}
			}
		}
	}
	if r.conversation == "" {
		return nil
	}
	if r.file == "" {
		name, ok := recordFile(claude, r.conversation, r.agent)
		if !ok { // a conversation gets its file with the first message
			if r.next == -1 {
				r.next = 0
				return r.send(recordMessage{Type: "log", Conversation: r.conversation, Reset: true})
			}
			return nil
		}
		r.file = name
	}
	if err := r.follow(claude); err != nil {
		return err
	}
	if r.agent != "" {
		return nil
	}
	agents := recordAgents(claude, r.file, r.agentCache)
	if key := jsonKey(agents); key != r.agents && !(r.agents == "" && len(agents) == 0) {
		r.agents = key
		if err := r.send(recordMessage{Type: "agents", Conversation: r.conversation, Agents: agents}); err != nil {
			return err
		}
	}
	if status != "" {
		view, err := r.s.readRecordTasks(claude, r.conversation)
		if key := jsonKey(view); err == nil && key != r.tasks && !(r.tasks == "" && len(view) == 0) {
			r.tasks = key
			return r.send(recordMessage{Type: "tasks", Conversation: r.conversation, Tasks: view})
		}
	}
	return nil
}

func (r *recordStream) follow(claude *safefs.Root) error {
	f, err := claude.OpenFile(r.file)
	if err != nil {
		r.file = ""
		return nil
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil
	}
	if r.next < 0 || r.next > info.Size() {
		page, err := termrecord.Before(f, info.Size(), r.agent != "")
		if err != nil {
			return nil
		}
		r.next = page.Next
		m := recordMessage{Type: "log", Conversation: r.conversation, Reset: true, From: page.From, Next: page.Next, Events: page.Events}
		if r.agent == "" { // the page needs to know who is still running before it folds anything
			m.Agents = recordAgents(claude, r.file, r.agentCache)
			r.agents = jsonKey(m.Agents)
		}
		return r.send(m)
	}
	for {
		page, more, err := termrecord.Follow(f, r.next, info.Size(), r.agent != "")
		if err != nil {
			return nil
		}
		moved := page.Next != r.next
		r.next = page.Next
		if moved && len(page.Events) > 0 {
			if err := r.send(recordMessage{Type: "log", Conversation: r.conversation, Next: page.Next, Events: page.Events}); err != nil {
				return err
			}
		}
		if !more || !moved {
			return nil
		}
	}
}

// readRecordTasks reads the task list the CLI shows under its prompt.
func (s *Server) readRecordTasks(claude *safefs.Root, conversation string) ([]chatTask, error) {
	dir, err := claude.Sub(path.Join("tasks", conversation))
	if err != nil {
		return nil, nil // no list
	}
	defer dir.Close()
	view, err := readTaskDir(dir, nil)
	return view.Tasks, err
}

// handleTermRecordStream pushes the record of one terminal. The query names either
// ?terminal=<main|id>, or ?conversation=&agent= for a subagent's own record; with
// conversation and next a client that was cut off goes on where it stopped.
func (s *Server) handleTermRecordStream(w http.ResponseWriter, r *http.Request, sess store.Session) {
	q := r.URL.Query()
	stream := &recordStream{s: s, terminal: q.Get("terminal"), agent: q.Get("agent"), conversation: q.Get("conversation"),
		next: -1, agentCache: map[string]recordAgentCache{}}
	if n, err := strconv.ParseInt(q.Get("next"), 10, 64); err == nil && n >= 0 && stream.conversation != "" {
		stream.next = n
	}
	if sess.Agent != config.AgentClaude ||
		stream.conversation != "" && !providerSessionRe.MatchString(stream.conversation) ||
		stream.agent != "" && (stream.conversation == "" || !providerSessionRe.MatchString(stream.agent)) ||
		stream.agent == "" && !s.recordTerminalOpen(sess, stream.terminal) {
		writeErr(w, http.StatusNotFound, "这个终端没有记录")
		return
	}
	if !s.admitTerminal(w, r, sess) {
		return
	}
	start, cancelStart := context.WithTimeout(r.Context(), 60*time.Second)
	sess, err := s.startSession(start, sess)
	cancelStart()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "start session: "+err.Error())
		return
	}
	stream.sess = sess

	// Text compresses well and the slow link is the point of this view.
	upgrader := s.upgrader
	upgrader.EnableCompression = true
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	release, ok := s.track(func() { _ = conn.Close() })
	if !ok {
		return
	}
	defer release()
	s.workspaces().Activity().Hold(sess.ID)
	defer s.workspaces().Activity().Release(sess.ID)
	stream.send = func(m recordMessage) error {
		conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
		return conn.WriteJSON(m)
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	conn.SetReadLimit(1 << 10)
	conn.SetReadDeadline(time.Now().Add(wsPongWait))
	conn.SetPongHandler(func(string) error {
		conn.SetReadDeadline(time.Now().Add(wsPongWait))
		return nil
	})
	go func() {
		defer cancel()
		for {
			if _, _, err := conn.NextReader(); err != nil {
				return
			}
		}
	}()

	token, user := bearerToken(r), reqUser(r).Name
	poll, ping := time.NewTicker(recordPoll), time.NewTicker(wsPingPeriod)
	defer poll.Stop()
	defer ping.Stop()
	for {
		current, ok := s.store.Get(sess.ID)
		if !ok || current.Status != store.StatusRunning {
			closeWithReason(conn, websocket.CloseNormalClosure, "workspace stopped") // final, like the terminal's
			return
		}
		stream.sess = current
		if err := stream.step(ctx); err != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-poll.C:
		case <-ping.C:
			if current, ok := s.store.TokenUser(token); !ok || current.Name != user {
				closeWithReason(conn, closeUsageAuth, "登录已失效")
				return
			}
			if _, err := s.sessionAccount(sess); err != nil {
				closeWithReason(conn, closeAccountAccess, err.Error())
				return
			}
			if stream.agent == "" && !s.recordTerminalOpen(sess, stream.terminal) {
				closeWithReason(conn, 4005, "终端已结束或正在关闭")
				return
			}
			if conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteWait)) != nil {
				return
			}
		}
	}
}

func (s *Server) recordTerminalOpen(sess store.Session, key string) bool {
	if key == "main" {
		return true
	}
	t, err := s.store.ClientTerminal(sess.ID, key)
	return err == nil && t.State == "open" && t.Kind == "agent"
}

// handleTermRecordOlder returns the page before ?before=, for scrolling back.
func (s *Server) handleTermRecordOlder(w http.ResponseWriter, r *http.Request, sess store.Session) {
	conversation, agent := r.PathValue("conversation"), r.URL.Query().Get("agent")
	before, err := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	if err != nil || before < 0 || !providerSessionRe.MatchString(conversation) || agent != "" && !providerSessionRe.MatchString(agent) {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	claude, err := s.records.home(sess)
	if err != nil {
		writeFileOpErr(w, err)
		return
	}
	defer claude.Close()
	name, ok := recordFile(claude, conversation, agent)
	if !ok {
		writeErr(w, http.StatusNotFound, "记录不存在")
		return
	}
	f, err := claude.OpenFile(name)
	if err != nil {
		writeFileOpErr(w, err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		writeFileOpErr(w, err)
		return
	}
	page, err := termrecord.Before(f, min(before, info.Size()), agent != "")
	if err != nil {
		writeFileOpErr(w, err)
		return
	}
	if page.Events == nil {
		page.Events = []termrecord.Event{}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, page)
}

type recordInput struct {
	Action       string `json:"action"`       // send, stop, choose
	Conversation string `json:"conversation"` // what the user was looking at
	Text         string `json:"text"`
	Question     string `json:"question"` // the AskUserQuestion call
	Option       int    `json:"option"`   // from 0
}

// recordKeys enters input into a pane the way a keyboard would.
//
// Text is typed in short pieces rather than pasted: Claude Code wraps a multi-line
// paste in <pasted_content>, telling the model that the user may not have written
// it. C-j is its newline. Scrolling back leaves tmux in copy mode, which would
// swallow everything, so that is left first. C-u clears a draft (or a queued
// message an interrupt put back) that would otherwise be sent along.
const recordKeys = `export TMUX_TMPDIR=/tmp; unset TMUX
sock=$1; pane=$2; action=$3
key() { tmux -L "$sock" send-keys -t "$pane" "$@"; }
case $(tmux -L "$sock" display-message -p -t "$pane" '#{pane_in_mode}') in
  '') exit 3 ;;
  0) ;;
  *) key -X cancel ;;
esac
case $action in
  stop) key Escape ;;
  choose) key -l -- "$4" ;;
  send)
    key -N 60 C-u || exit 1
    sleep 0.1
    while IFS= read -r -d '' part; do
      if [ "$part" = $'\n' ]; then key C-j; else key -l -- "$part"; fi || exit 1
      sleep 0.02
    done
    sleep 0.3
    key Enter ;;
  *) exit 2 ;;
esac`

// recordTyping splits text into NUL-terminated pieces for recordKeys.
func recordTyping(text string) string {
	const size = 100
	var b strings.Builder
	for i, line := range strings.Split(text, "\n") {
		if i > 0 {
			b.WriteString("\n\x00")
		}
		for runes := []rune(line); len(runes) > 0; {
			n := min(size, len(runes))
			part := string(runes[:n])
			runes = runes[n:]
			if strings.HasSuffix(part, ";") {
				part = part[:len(part)-1] + `\;` // tmux takes a trailing ; as its own separator
			}
			b.WriteString(part + "\x00")
		}
	}
	return b.String()
}

// cleanRecordText drops control characters, which would act as keys.
func cleanRecordText(s string) string {
	s = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\t", "    ").Replace(s)
	s = strings.Map(func(r rune) rune {
		if r != '\n' && unicode.IsControl(r) || r == utf8.RuneError {
			return -1
		}
		return r
	}, s)
	return strings.TrimSpace(s)
}

var errRecordMoved = errors.New("终端里的对话已经变了，请看最新的记录再试")

// handleTermRecordInput sends a message, interrupts, or answers a question. The
// state is checked again right before typing: the same key means something else
// once the CLI has moved on.
func (s *Server) handleTermRecordInput(w http.ResponseWriter, r *http.Request, sess store.Session) {
	key := r.PathValue("terminal")
	var in recordInput
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&in) != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	in.Text = cleanRecordText(in.Text)
	switch {
	case sess.Agent != config.AgentClaude || !s.recordTerminalOpen(sess, key):
		writeErr(w, http.StatusNotFound, "这个终端没有记录")
		return
	case in.Action != "send" && in.Action != "stop" && in.Action != "choose", in.Action == "send" && in.Text == "":
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	case utf8.RuneCountInString(in.Text) > recordMaxText:
		writeErr(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("一次最多发 %d 个字，长内容请放进文件再告诉它", recordMaxText))
		return
	}
	if why := s.quotaBlock(sess.User); why != "" && in.Action != "stop" {
		writeErr(w, http.StatusPaymentRequired, why)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	// UseRunning also rechecks that the user may still use the account.
	if err := s.workspaces().UseRunning(ctx, sess.ID, func(current store.Session) error { sess = current; return nil }); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	if err := s.typeIntoRecord(ctx, sess, key, in); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) typeIntoRecord(ctx context.Context, sess store.Session, key string, in recordInput) error {
	space := s.records.space(sess.ID)
	space.typing.Lock()
	defer space.typing.Unlock()
	claude, err := s.records.home(sess)
	if err != nil {
		return err
	}
	defer claude.Close()
	terminals, err := s.recordTerminals(ctx, sess, claude, true)
	if err != nil {
		return err
	}
	t, ok := terminals[key]
	if !ok {
		return errors.New("这个终端里没有开着 Claude，请切到终端看看")
	}
	if t.Conversation != in.Conversation {
		return errRecordMoved
	}
	sock := "default"
	if key != "main" {
		sock = clientTerminalSocket(key)
	}
	cmd := []string{"timeout", "-k", "2", "40", "/bin/bash", "-c", recordKeys, "record", sock, t.proc.pane, in.Action}
	stdin := ""
	switch in.Action {
	case "send":
		// shell: at the prompt, with a command still running in the background.
		if t.Status != "idle" && t.Status != "busy" && t.Status != "shell" {
			return errors.New("它在等你确认，请先处理，或切到终端看看")
		}
		stdin = recordTyping(in.Text)
	case "stop":
		// Escape on an idle prompt opens other things.
		if t.Status != "busy" {
			return errors.New("它已经停了")
		}
	case "choose":
		question, ok := s.recordQuestion(claude, t.Conversation)
		if t.Status != "waiting" || !ok || question.ID != in.Question {
			return errRecordMoved
		}
		if options := question.Options(); in.Option < 0 || in.Option >= len(options) {
			return errors.New("这个问题请到终端里回答")
		}
		cmd = append(cmd, strconv.Itoa(in.Option+1))
	}
	if _, err := s.records.exec(ctx, sess.ContainerID, cmd, stdin); err != nil {
		return errors.New("没能送进终端，请切到终端看看")
	}
	return nil
}

func (s *Server) recordQuestion(claude *safefs.Root, conversation string) (termrecord.Event, bool) {
	name, ok := recordFile(claude, conversation, "")
	if !ok {
		return termrecord.Event{}, false
	}
	f, err := claude.OpenFile(name)
	if err != nil {
		return termrecord.Event{}, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return termrecord.Event{}, false
	}
	return termrecord.OpenQuestion(termrecord.Tail(f, info.Size(), 1<<20, false))
}
