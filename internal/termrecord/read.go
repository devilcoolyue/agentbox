package termrecord

import (
	"bytes"
	"encoding/json"
	"io"
)

const (
	chunk   = 1 << 20
	maxLine = 32 << 20 // the longest line the usage scanner accepts as well
	// A page reaches back until it holds this many user messages, so that a short
	// exchange is not cut in half, or until it has read maxPage bytes.
	pageTurns = 4
	maxPage   = 16 << 20
)

// Page is a run of events, oldest first. From is the offset to pass as end to
// read what came before (0 = nothing did); Next is the offset to follow from.
type Page struct {
	Events []Event `json:"events"`
	From   int64   `json:"from"`
	Next   int64   `json:"next"`
}

// Before reads the page that ends at offset end, which must be a line start (or
// the file size). An unfinished last line is left for Follow.
func Before(f io.ReaderAt, end int64, sidechain bool) (Page, error) {
	for size := int64(chunk / 2); ; size *= 2 {
		start := max(0, end-size)
		buf := make([]byte, end-start)
		if n, err := f.ReadAt(buf, start); err != nil && err != io.EOF {
			return Page{}, err
		} else {
			buf = buf[:n]
		}
		next := start + int64(complete(buf))
		skip := int64(0)
		if start > 0 {
			skip = int64(bytes.IndexByte(buf, '\n') + 1)
		}
		last := start == 0 || size >= maxPage
		if start > 0 && skip == 0 && !last {
			continue // a single line longer than the window
		}
		if last && start > 0 && start+skip >= end {
			return Page{From: start, Next: end}, nil // one oversized line: step over it
		}
		p := Page{From: start + skip, Next: max(next, start+skip)}
		if next > start+skip {
			p.Events = parseAll(buf[skip:next-start], start+skip, sidechain)
		}
		turns, first := 0, -1
		for i := len(p.Events) - 1; i >= 0; i-- {
			if p.Events[i].Kind == KindUser {
				turns, first = turns+1, i
			}
		}
		if !last && turns < pageTurns {
			continue
		}
		// Begin at a user message: half a turn without its question reads badly.
		if start > 0 && first > 0 {
			p.From, p.Events = p.Events[first].At, p.Events[first:]
		}
		return p, nil
	}
}

// Follow reads whole lines from offset from, at most about one chunk per call.
// more reports that another call would return further lines right away.
func Follow(f io.ReaderAt, from, size int64, sidechain bool) (p Page, more bool, err error) {
	p = Page{From: from, Next: from}
	for want := int64(chunk); from < size; want *= 2 {
		buf := make([]byte, min(want, size-from))
		n, err := f.ReadAt(buf, from)
		if err != nil && err != io.EOF {
			return p, false, err
		}
		buf = buf[:n]
		if done := complete(buf); done > 0 {
			p.Events = parseAll(buf[:done], from, sidechain)
			p.Next = from + int64(done)
			return p, int64(n) == want && p.Next < size, nil
		}
		if int64(n) < want {
			return p, false, nil // still being written
		}
		if want >= maxLine {
			p.Next = from + int64(n) // nothing legitimate is this long: step over it
			return p, true, nil
		}
	}
	return p, false, nil
}

// complete is the length of buf up to the end of its last finished line. The last
// line may lack its newline; it counts once it is valid JSON, since no proper
// prefix of an object is.
func complete(buf []byte) int {
	end := bytes.LastIndexByte(buf, '\n') + 1
	if rest := bytes.TrimSpace(buf[end:]); len(rest) > 0 && rest[0] == '{' && json.Valid(rest) {
		return len(buf)
	}
	return end
}

func parseAll(buf []byte, at int64, sidechain bool) []Event {
	var out []Event
	for len(buf) > 0 {
		line := buf
		if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			line = buf[:i+1]
		}
		out = append(out, Parse(bytes.TrimSpace(line), at, sidechain)...)
		at += int64(len(line))
		buf = buf[len(line):]
	}
	return out
}

// Tail returns the events in roughly the last window bytes of the file.
func Tail(f io.ReaderAt, size, window int64, sidechain bool) []Event {
	start := max(0, size-window)
	buf := make([]byte, size-start)
	n, err := f.ReadAt(buf, start)
	if err != nil && err != io.EOF {
		return nil
	}
	buf = buf[:n]
	if start > 0 {
		skip := bytes.IndexByte(buf, '\n') + 1
		buf, start = buf[skip:], start+int64(skip)
	}
	return parseAll(buf[:complete(buf)], start, sidechain)
}

// OpenQuestion returns the last AskUserQuestion call without a result, if the
// agent has done nothing since.
func OpenQuestion(events []Event) (Event, bool) {
	answered := map[string]bool{}
	for i := len(events) - 1; i >= 0; i-- {
		switch e := events[i]; e.Kind {
		case KindResult:
			answered[e.ID] = true
		case KindTool:
			if e.Name == "AskUserQuestion" && !answered[e.ID] {
				return e, true
			}
		case KindUser, KindStop:
			return Event{}, false
		}
	}
	return Event{}, false
}

// Options returns the labels that can be picked with a single key press. Several
// questions at once, or one with several answers, need the terminal.
func (e Event) Options() []string {
	var in struct {
		Questions []struct {
			MultiSelect bool `json:"multiSelect"`
			Options     []struct {
				Label string `json:"label"`
			} `json:"options"`
		} `json:"questions"`
	}
	if json.Unmarshal(e.Input, &in) != nil || len(in.Questions) != 1 || in.Questions[0].MultiSelect {
		return nil
	}
	var out []string
	for _, o := range in.Questions[0].Options {
		out = append(out, o.Label)
	}
	if len(out) > 8 {
		return nil
	}
	return out
}
