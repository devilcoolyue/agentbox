package termrecord

import (
	"bytes"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func kinds(events []Event) string {
	var out []string
	for _, e := range events {
		out = append(out, strings.TrimSuffix(e.Kind+":"+e.Text, ":"))
	}
	return strings.Join(out, "|")
}

func TestParse(t *testing.T) {
	const user = `{"type":"user","timestamp":"2026-12-06T17:00:00.500Z",`
	for _, c := range []struct{ name, line, want string }{
		{"typed", user + `"origin":{"kind":"human"},"message":{"content":"做个网页"}}`, "user:做个网页"},
		{"pasted wrapper removed", user + `"message":{"content":"\n\n<pasted_content id=\"8d05\">\n一\n二\n</pasted_content id=\"8d05\">\n"}}`, "user:一\n二"},
		{"reminder removed", user + `"message":{"content":"好<system-reminder>\nx\n</system-reminder>"}}`, "user:好"},
		{"slash command", user + `"message":{"content":"<command-name>/model</command-name>\n <command-args>haiku</command-args>"}}`, "user:/model haiku"},
		{"shell command", user + `"message":{"content":"<bash-input>ls</bash-input>"}}`, "user:! ls"},
		{"its output", user + `"message":{"content":"<bash-stdout>a</bash-stdout>"}}`, ""},
		{"notification", user + `"origin":{"kind":"task-notification"},"message":{"content":"<task-notification>x"}}`, ""},
		{"meta", user + `"isMeta":true,"message":{"content":"x"}}`, ""},
		{"compact summary", user + `"isCompactSummary":true,"message":{"content":"x"}}`, ""},
		{"interrupted", user + `"message":{"content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}`, "stop"},
		{"image", user + `"message":{"content":[{"type":"image"},{"type":"text","text":"看图"}]}}`, "user:[image]\n看图"},
		{"somebody else's conversation", user + `"isSidechain":true,"message":{"content":"x"}}`, ""},
		{"queued", `{"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","prompt":"再加一句"}}`, "user:再加一句"},
		{"queued notification", `{"type":"attachment","attachment":{"type":"queued_command","commandMode":"task-notification","prompt":"x"}}`, ""},
		{"reply and calls", `{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"x"},{"type":"text","text":"我看看"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls -la","description":"List files"}}]}}`, "text:我看看|tool:List files"},
		{"turn", `{"type":"system","subtype":"turn_duration","durationMs":4500}`, "turn"},
		{"compacted", `{"type":"system","subtype":"compact_boundary"}`, "compact"},
		{"other rows", `{"type":"file-history-snapshot"}`, ""},
		{"broken", `{"type":"user","mess`, ""},
	} {
		if got := kinds(Parse([]byte(c.line), 7, false)); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	events := Parse([]byte(user+`"message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[{"type":"text","text":"boom"}]}]}}`), 7, false)
	want := []Event{{At: 7, Kind: KindResult, TS: 1796576400500, ID: "t1", Bad: true, Detail: "boom"}}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("result: %+v", events)
	}
	long := Parse([]byte(`{"type":"assistant","message":{"content":[{"type":"tool_use","id":"w","name":"Write","input":{"file_path":"/workspace/a","content":"`+strings.Repeat("字", 9000)+`"}}]}}`), 0, false)
	if len(long[0].Detail) > maxDetail+8 || long[0].Input != nil {
		t.Errorf("tool input is not cut: %d bytes", len(long[0].Detail))
	}
}

func transcript(turns, filler int) []byte {
	var b bytes.Buffer
	for i := range turns {
		fmt.Fprintf(&b, `{"type":"user","message":{"content":"q%d"}}`+"\n", i)
		fmt.Fprintf(&b, `{"type":"other","x":"%s"}`+"\n", strings.Repeat("x", filler))
		fmt.Fprintf(&b, `{"type":"assistant","message":{"content":[{"type":"text","text":"a%d"}]}}`+"\n", i)
	}
	return b.Bytes()
}

// Paging back from the end must return every event exactly once, whatever the
// windows cut through, including a single line larger than a window.
func TestBeforeCoversEverything(t *testing.T) {
	for _, filler := range []int{10, 200 << 10, 3 << 20} {
		data := transcript(9, filler)
		f := bytes.NewReader(data)
		var all []Event
		pages := 0
		for end := int64(len(data)); end > 0; pages++ {
			p, err := Before(f, end, false)
			if err != nil || p.From >= end {
				t.Fatalf("filler %d: page before %d goes nowhere: %+v %v", filler, end, p.From, err)
			}
			if end == int64(len(data)) && p.Next != end {
				t.Fatalf("next = %d, want %d", p.Next, end)
			}
			if p.From > 0 && (len(p.Events) == 0 || p.Events[0].Kind != KindUser) {
				t.Fatalf("filler %d: page starts in the middle of a turn", filler)
			}
			all = append(append([]Event{}, p.Events...), all...)
			end = p.From
		}
		if want := parseAll(data, 0, false); !reflect.DeepEqual(all, want) {
			t.Fatalf("filler %d: %d events in %d pages, want %d", filler, len(all), pages, len(want))
		}
		if filler > 100 && pages < 2 {
			t.Fatalf("filler %d: everything came in one page", filler)
		}
	}
}

// Following must give the same events however the writes are cut up, and never
// act on half a line.
func TestFollowAnyCut(t *testing.T) {
	data := transcript(3, 50)
	want := parseAll(data, 0, false)
	for step := 1; step < len(data); step += 7 {
		var got []Event
		at := int64(0)
		for size := step; ; size = min(size+step, len(data)) {
			p, _, err := Follow(bytes.NewReader(data[:size]), at, int64(size), false)
			if err != nil {
				t.Fatal(err)
			}
			got, at = append(got, p.Events...), p.Next
			if size == len(data) {
				break
			}
		}
		if !reflect.DeepEqual(kinds(got), kinds(want)) {
			t.Fatalf("step %d: %s", step, kinds(got))
		}
	}
	big := transcript(4, 3<<20)
	var got []Event
	for at, more := int64(0), true; more; {
		p, m, err := Follow(bytes.NewReader(big), at, int64(len(big)), false)
		if err != nil || p.Next == at {
			t.Fatalf("stuck at %d: %v", at, err)
		}
		got, at, more = append(got, p.Events...), p.Next, m
	}
	if kinds(got) != kinds(parseAll(big, 0, false)) {
		t.Fatalf("long lines: %s", kinds(got))
	}
}

func TestOpenQuestion(t *testing.T) {
	ask := func(id, questions string) string {
		return `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"` + id + `","name":"AskUserQuestion","input":{"questions":[` + questions + `]}}]}}` + "\n"
	}
	const one = `{"question":"发哪里？","options":[{"label":"A"},{"label":"B"}]}`
	open := parseAll([]byte(ask("q1", one)), 0, false)
	if q, ok := OpenQuestion(open); !ok || q.ID != "q1" || !reflect.DeepEqual(q.Options(), []string{"A", "B"}) {
		t.Fatalf("open question: %+v %v", q, ok)
	}
	answered := append(open, Parse([]byte(`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"q1","content":"A"}]}}`), 1, false)...)
	if _, ok := OpenQuestion(answered); ok {
		t.Fatal("an answered question is still open")
	}
	for _, questions := range []string{one + "," + one, `{"multiSelect":true,"options":[{"label":"A"}]}`} {
		if q, _ := OpenQuestion(parseAll([]byte(ask("q2", questions)), 0, false)); q.Options() != nil {
			t.Fatalf("%s must be answered in the terminal", questions)
		}
	}
}
