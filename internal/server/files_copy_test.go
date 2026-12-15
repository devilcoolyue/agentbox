package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestHandleFileCopy(t *testing.T) {
	s, sess := newTestServer(t)
	ws := s.workspaceDir(sess)
	write := func(rel, body string, mode os.FileMode) {
		t.Helper()
		path := filepath.Join(ws, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
	}
	copyTo := func(ctx context.Context, from, scope, dir string) (int, string, int) {
		t.Helper()
		body, _ := json.Marshal(moveFileRequest{SourceScope: "workspace", SourcePath: from, DestinationScope: scope, DestinationDir: dir})
		w := httptest.NewRecorder()
		s.handleFileCopy(w, httptest.NewRequest(http.MethodPost, "/x/files/copy", bytes.NewReader(body)).WithContext(ctx), sess)
		var out struct {
			Path    string `json:"path"`
			Skipped int    `json:"skipped"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out.Path, out.Skipped
	}
	ctx := context.Background()
	outside := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(outside, []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Pasting next to the original keeps both; contents, mode and time survive.
	write("a.txt", "one", 0o644)
	write("proj/run.sh", "#!/bin/sh", 0o755)
	write("proj/sub/deep.txt", "deep", 0o600)
	old := time.Date(2025, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := os.Chtimes(filepath.Join(ws, "a.txt"), old, old); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"a (2).txt", "a (3).txt"} {
		if code, path, _ := copyTo(ctx, "a.txt", "workspace", ""); code != http.StatusOK || path != want {
			t.Fatalf("copy = %d %q, want %q", code, path, want)
		}
	}
	if fi, err := os.Stat(filepath.Join(ws, "a (2).txt")); err != nil || !fi.ModTime().Equal(old) {
		t.Fatalf("copied time = %v, %v", fi, err)
	}

	// Directories copy deeply, across scopes; links stay links and are not followed.
	if err := os.Symlink(outside, filepath.Join(ws, "proj", "link")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(ws, "proj", "pipe"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, path, skipped := copyTo(ctx, "proj", "shared", "")
	if code != http.StatusOK || path != "proj" || skipped != 1 {
		t.Fatalf("directory copy = %d %q skipped %d", code, path, skipped)
	}
	shared, err := s.ensureSharedDir(sess.User)
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(shared, "proj", "sub", "deep.txt")); err != nil || string(data) != "deep" {
		t.Fatalf("deep file = %q, %v", data, err)
	}
	if fi, err := os.Stat(filepath.Join(shared, "proj", "run.sh")); err != nil || fi.Mode().Perm() != 0o755 {
		t.Fatalf("executable bit lost: %v, %v", fi, err)
	}
	if target, err := os.Readlink(filepath.Join(shared, "proj", "link")); err != nil || target != outside {
		t.Fatalf("link = %q, %v", target, err)
	}

	// Refused: into itself, a link as the source, through a linked directory, missing, escaping.
	if err := os.Symlink(filepath.Dir(outside), filepath.Join(ws, "escape")); err != nil {
		t.Fatal(err)
	}
	for _, c := range [][2]string{{"proj", "proj"}, {"proj", "proj/sub"}, {"escape", "proj"}, {"escape/secret", ""}, {"a.txt", "escape"}, {"missing", ""}, {"../x", ""}, {"", ""}} {
		if code, _, _ := copyTo(ctx, c[0], "workspace", c[1]); code != http.StatusBadRequest && code != http.StatusNotFound {
			t.Fatalf("copy %q into %q = %d, want 400/404", c[0], c[1], code)
		}
	}

	// A cancelled copy and one that does not fit leave neither content nor staging behind.
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if code, _, _ := copyTo(cancelled, "proj", "workspace", ""); code == http.StatusOK {
		t.Fatal("cancelled copy succeeded")
	}
	read := readStorageDisks
	t.Cleanup(func() { readStorageDisks = read })
	readStorageDisks = func(*Server) []storageDisk { return []storageDisk{{Available: 2}} }
	if code, _, _ := copyTo(ctx, "a.txt", "workspace", "proj"); code != http.StatusInsufficientStorage {
		t.Fatalf("copy without space = %d, want 507", code)
	}
	if _, err := os.Lstat(filepath.Join(ws, "proj (2)")); !os.IsNotExist(err) {
		t.Fatalf("cancelled copy left content: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(s.cfg.DataDir, ".stage-*")); len(left) != 0 {
		t.Fatalf("staging left behind: %v", left)
	}
}

func TestNumberedName(t *testing.T) {
	for _, c := range []struct {
		name  string
		isDir bool
		want  string
	}{{"a.txt", false, "a (2).txt"}, {".env", false, ".env (2)"}, {"Makefile", false, "Makefile (2)"}, {"v1.2", true, "v1.2 (2)"}} {
		if got := numberedName(c.name, 2, c.isDir); got != c.want {
			t.Errorf("numberedName(%q) = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestHandleArchiveFolder(t *testing.T) {
	s, sess := newTestServer(t)
	ws := s.workspaceDir(sess)
	if err := os.MkdirAll(filepath.Join(ws, "docs", "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"top.txt", "docs/a.txt", "docs/sub/b.txt"} {
		if err := os.WriteFile(filepath.Join(ws, rel), []byte(rel), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.handleArchive(w, httptest.NewRequest(http.MethodGet, "/x/archive?path="+path, nil), sess)
		return w
	}
	w := get("docs")
	zr, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range zr.File {
		names = append(names, f.Name)
	}
	if got := strings.Join(names, ","); got != "a.txt,sub/b.txt" || !strings.Contains(w.Header().Get("Content-Disposition"), "docs.zip") {
		t.Fatalf("archive = %q, %q", got, w.Header().Get("Content-Disposition"))
	}
	for _, path := range []string{"missing", "top.txt", "../x"} {
		if w := get(path); w.Code != http.StatusBadRequest && w.Code != http.StatusNotFound {
			t.Fatalf("archive %q = %d", path, w.Code)
		}
	}
}
