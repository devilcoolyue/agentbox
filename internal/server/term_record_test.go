package server

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"agentbox/internal/config"
	"agentbox/internal/safefs"
	"agentbox/internal/store"
)

func TestRecordTyping(t *testing.T) {
	if got := cleanRecordText(" a\tb\r\nc\x1b[201~\x03 "); got != "a    b\nc[201~" {
		t.Fatalf("cleaned: %q", got)
	}
	parts := strings.Split(strings.TrimSuffix(recordTyping("一;\n\n"+strings.Repeat("字", 150)), "\x00"), "\x00")
	want := []string{`一\;`, "\n", "\n", strings.Repeat("字", 100), strings.Repeat("字", 50)}
	if !reflect.DeepEqual(parts, want) {
		t.Fatalf("parts: %q", parts)
	}
}

// recordFixture runs the container-side scripts on this machine against a tmux
// server of its own. Its terminal runs cat, with a state file naming cat's pid.
type recordFixture struct {
	s          *Server
	sess       store.Session
	term, home string
	pid, typed string
}

const recordConversation = "11111111-2222-3333-4444-555555555555"

func newRecordFixture(t *testing.T) *recordFixture {
	t.Helper()
	for _, bin := range []string{"tmux", "bash", "timeout"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skip(bin + " is not installed")
		}
	}
	if _, err := os.Stat("/proc/self/stat"); err != nil {
		t.Skip("needs /proc")
	}
	s, sess := newTestServer(t)
	sess.Agent = config.AgentClaude
	if err := s.store.Put(sess); err != nil {
		t.Fatal(err)
	}
	project, err := s.store.CreateClientProject(store.ClientProject{SessionID: sess.ID, Name: "root", Path: "."})
	if err != nil {
		t.Fatal(err)
	}
	terminal, err := s.store.CreateClientTerminal(sess.ID, project.ID, "agent")
	if err != nil {
		t.Fatal(err)
	}
	home := s.homeDir(sess)
	f := &recordFixture{s: s, sess: sess, term: terminal.ID, home: home, typed: filepath.Join(t.TempDir(), "typed")}
	s.records = s.newTermRecords()
	s.records.inside = home
	s.records.exec = func(ctx context.Context, _ string, cmd []string, stdin string) (string, error) {
		c := exec.CommandContext(ctx, cmd[0], cmd[1:]...)
		c.Stdin = strings.NewReader(stdin)
		out, err := c.Output()
		return string(out), err
	}
	sock := clientTerminalSocket(terminal.ID)
	tmux := func(args ...string) string {
		c := exec.Command("tmux", append([]string{"-L", sock}, args...)...)
		c.Env = append(os.Environ(), "TMUX_TMPDIR=/tmp", "TMUX=")
		out, err := c.CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	tmux("-f", "/dev/null", "-u", "new-session", "-d", "-s", "work", "cat > "+shellQuote(f.typed))
	t.Cleanup(func() { tmux("kill-server") })
	f.pid = tmux("list-panes", "-F", "#{pane_pid}")
	f.write(t, ".claude/projects/-workspace/"+recordConversation+".jsonl", `{"type":"user","message":{"content":"你好"}}`+"\n")
	f.state(t, "idle")
	// Scrolled back: keys would go to tmux, not to the program.
	tmux("copy-mode")
	return f
}

func (f *recordFixture) write(t *testing.T, name, data string) {
	t.Helper()
	p := filepath.Join(f.home, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

func (f *recordFixture) append(t *testing.T, name, data string) {
	t.Helper()
	old, _ := os.ReadFile(filepath.Join(f.home, name))
	f.write(t, name, string(old)+data)
}

func (f *recordFixture) state(t *testing.T, status string) {
	t.Helper()
	stat, err := os.ReadFile("/proc/" + f.pid + "/stat")
	if err != nil {
		t.Fatal(err)
	}
	start := strings.Fields(string(stat[strings.LastIndex(string(stat), ")")+1:]))[19]
	f.write(t, ".claude/sessions/"+f.pid+".json", fmt.Sprintf(`{"sessionId":%q,"procStart":%q,"kind":"interactive","status":%q}`, recordConversation, start, status))
	// Left over from a process whose pid is now somebody else's.
	f.write(t, ".claude/sessions/1.json", `{"sessionId":"stale","procStart":"1","kind":"interactive","status":"busy"}`)
}

func (f *recordFixture) root(t *testing.T) *safefs.Root {
	t.Helper()
	root, err := f.s.records.home(f.sess)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return root
}

func TestRecordInputReachesTheRightPane(t *testing.T) {
	f := newRecordFixture(t)
	ctx := context.Background()
	found, err := f.s.recordTerminals(ctx, f.sess, f.root(t), true)
	if err != nil || len(found) != 1 || found[f.term].Conversation != recordConversation || found[f.term].proc.pid != f.pid {
		t.Fatalf("located %+v, %v", found, err)
	}
	text := "第一行; -x 'a' \"b\" $HOME `id` \\\n\n  缩进;\n" + strings.Repeat("长", 230) + ";"
	in := recordInput{Action: "send", Conversation: recordConversation, Text: text}
	if err := f.s.typeIntoRecord(ctx, f.sess, f.term, in); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		got, _ := os.ReadFile(f.typed)
		if string(got) == text+"\n" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("typed %q", got)
		}
		time.Sleep(50 * time.Millisecond)
	}

	in.Conversation = "other"
	if err := f.s.typeIntoRecord(ctx, f.sess, f.term, in); err != errRecordMoved {
		t.Fatalf("another conversation: %v", err)
	}
	if err := f.s.typeIntoRecord(ctx, f.sess, "main", in); err == nil {
		t.Fatal("a terminal without Claude accepted text")
	}
	if err := f.s.typeIntoRecord(ctx, f.sess, f.term, recordInput{Action: "stop", Conversation: recordConversation}); err == nil {
		t.Fatal("Escape was sent to an idle prompt")
	}
}

func TestRecordChoose(t *testing.T) {
	f := newRecordFixture(t)
	ctx := context.Background()
	log := ".claude/projects/-workspace/" + recordConversation + ".jsonl"
	f.append(t, log, `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q1","name":"AskUserQuestion","input":{"questions":[{"question":"?","options":[{"label":"A"},{"label":"B"}]}]}}]}}`+"\n")
	pick := func(q string, n int) error {
		return f.s.typeIntoRecord(ctx, f.sess, f.term, recordInput{Action: "choose", Conversation: recordConversation, Question: q, Option: n})
	}
	if pick("q1", 1) == nil {
		t.Fatal("answered although nothing is waiting")
	}
	f.state(t, "waiting")
	if pick("q0", 1) == nil || pick("q1", 2) == nil {
		t.Fatal("accepted another question or a missing option")
	}
	if err := f.s.typeIntoRecord(ctx, f.sess, f.term, recordInput{Action: "send", Conversation: recordConversation, Text: "x"}); err == nil {
		t.Fatal("typed a message into a question")
	}
	if err := pick("q1", 1); err != nil {
		t.Fatal(err)
	}
}

func TestRecordStreamSteps(t *testing.T) {
	f := newRecordFixture(t)
	log := ".claude/projects/-workspace/" + recordConversation + ".jsonl"
	var sent []recordMessage
	stream := &recordStream{s: f.s, sess: f.sess, terminal: f.term, next: -1, agentCache: map[string]recordAgentCache{},
		send: func(m recordMessage) error { sent = append(sent, m); return nil }}
	step := func(want ...string) []recordMessage {
		t.Helper()
		sent = nil
		if err := stream.step(context.Background()); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, m := range sent {
			name := m.Type
			if m.Reset {
				name += "!"
			}
			got = append(got, name)
		}
		if strings.Join(got, " ") != strings.Join(want, " ") {
			t.Fatalf("sent %v, want %v", got, want)
		}
		return sent
	}
	step("state", "log!")
	step() // nothing changed, nothing sent
	f.append(t, log, `{"type":"assistant","message":{"content":[{"type":"text","te`)
	step()
	f.append(t, log, `xt":"好"}]}}`+"\n")
	if m := step("log"); len(m[0].Events) != 1 || m[0].Events[0].Text != "好" {
		t.Fatalf("followed %+v", m)
	}
	resume := stream.next

	sub := ".claude/projects/-workspace/" + recordConversation + "/subagents/agent-a1"
	f.write(t, sub+".jsonl", `{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"tool_use","id":"x","name":"Read","input":{"file_path":"/workspace/a"}}]}}`+"\n")
	f.write(t, sub+".meta.json", `{"description":"找资料","toolUseId":"t9"}`)
	f.write(t, ".claude/tasks/"+recordConversation+"/1.json", `{"id":"1","subject":"准备","status":"in_progress"}`)
	m := step("agents", "tasks")
	if want := (recordAgent{ID: "a1", Tool: "t9", Name: "找资料", Doing: "/workspace/a", Call: "Read"}); m[0].Agents[0] != want {
		t.Fatalf("agent %+v", m[0].Agents[0])
	}
	f.write(t, sub+".meta.json", `{"description":"找资料","toolUseId":"t9","finished":true}`)
	if m := step("agents"); m[0].Agents[0].State != "done" {
		t.Fatalf("agent %+v", m[0].Agents[0])
	}
	f.state(t, "busy")
	step("state")

	// A client that was cut off gets only what it missed.
	f.append(t, log, `{"type":"user","message":{"content":"再来"}}`+"\n")
	stream = &recordStream{s: f.s, sess: f.sess, terminal: f.term, conversation: recordConversation, next: resume,
		agentCache: map[string]recordAgentCache{}, send: stream.send}
	if m := step("state", "log", "agents", "tasks"); len(m[1].Events) != 1 || m[1].Events[0].Text != "再来" {
		t.Fatalf("resumed %+v", m[1])
	}

	// The subagent's own record.
	stream = &recordStream{s: f.s, sess: f.sess, conversation: recordConversation, agent: "a1", next: -1,
		agentCache: map[string]recordAgentCache{}, send: stream.send}
	if m := step("log!"); len(m[0].Events) != 1 {
		t.Fatalf("subagent %+v", m)
	}
}

func TestRecordOlderStaysInTheSession(t *testing.T) {
	s, sess := newTestServer(t)
	s.records = s.newTermRecords()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, recordConversation+".jsonl"), []byte(`{"type":"user","message":{"content":"secret"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	projects := filepath.Join(s.homeDir(sess), ".claude", "projects")
	if err := os.MkdirAll(projects, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(projects, "-link")); err != nil {
		t.Fatal(err)
	}
	for conversation, want := range map[string]int{recordConversation: http.StatusNotFound, "../../x": http.StatusBadRequest} {
		r := httptest.NewRequest(http.MethodGet, "/x?before=1000", nil)
		r.SetPathValue("conversation", conversation)
		w := httptest.NewRecorder()
		s.handleTermRecordOlder(w, r, sess)
		if w.Code != want || strings.Contains(w.Body.String(), "secret") {
			t.Fatalf("%s: %d %s", conversation, w.Code, w.Body)
		}
	}
}
