package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"agentbox/internal/dockerx"
	"agentbox/internal/safefs"
	"agentbox/internal/store"
)

// handleFileCopy duplicates a file or directory, within or across scopes. The
// request has the same shape as a move. It never overwrites: a taken name gets
// a " (2)" suffix and the response tells which name was used.
func (s *Server) handleFileCopy(w http.ResponseWriter, r *http.Request, sess store.Session) {
	var req moveFileRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	path, skipped, err := s.copyFileEntry(r.Context(), sess, req)
	if err != nil {
		writeFileOpErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"scope": req.DestinationScope, "path": path, "skipped": skipped})
}

func (s *Server) copyFileEntry(ctx context.Context, sess store.Session, req moveFileRequest) (string, int, error) {
	sourceRel := filepath.Clean(filepath.FromSlash(req.SourcePath))
	destinationRel := filepath.Clean(filepath.FromSlash(req.DestinationDir))
	if sourceRel == "." || !filepath.IsLocal(sourceRel) || !filepath.IsLocal(destinationRel) {
		return "", 0, errFileOpInvalid
	}
	sourceRoot, err := s.filesRootForScope(req.SourceScope, sess)
	if err != nil {
		return "", 0, err
	}
	destinationRoot, err := s.filesRootForScope(req.DestinationScope, sess)
	if err != nil {
		return "", 0, err
	}
	// Same rule as a move: a directory cannot go into itself.
	if rel, err := filepath.Rel(filepath.Join(sourceRoot, sourceRel), filepath.Join(destinationRoot, destinationRel)); err == nil && filepath.IsLocal(rel) {
		return "", 0, errFileOpInvalid
	}
	sourceArea, err := s.openDataDir(sourceRoot)
	if err != nil {
		return "", 0, err
	}
	defer sourceArea.Close()
	source, err := sourceArea.Sub(filepath.Dir(sourceRel))
	if err != nil {
		return "", 0, err
	}
	defer source.Close()
	destinationArea, err := s.openDataDir(destinationRoot)
	if err != nil {
		return "", 0, err
	}
	defer destinationArea.Close()
	destination, err := destinationArea.Sub(destinationRel)
	if err != nil {
		return "", 0, err
	}
	defer destination.Close()

	name := filepath.Base(sourceRel)
	info, err := source.Lstat(name)
	if err != nil {
		return "", 0, err
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		return "", 0, errFileOpInvalid
	}
	size, err := copySize(ctx, source, name)
	if err != nil {
		return "", 0, err
	}
	for _, disk := range readStorageDisks(s) {
		if !disk.Error && disk.Available < uint64(size+s.cfg.GetResources().MinFreeBytes) {
			return "", 0, syscall.ENOSPC
		}
	}

	// Build the whole copy outside container mounts, so a failed or cancelled
	// one leaves nothing half-done in the workspace.
	stage, staged, err := s.openStage(sess, ".stage-copy-*")
	if err != nil {
		return "", 0, err
	}
	defer os.RemoveAll(stage)
	defer staged.Close()
	skipped, err := copyEntry(ctx, source, staged, name)
	if err != nil {
		return "", 0, err
	}
	for n := 1; n <= 1000; n++ {
		target := numberedName(name, n, info.IsDir())
		err := staged.RenameTo(name, destination, target, false)
		if err == nil {
			return filepath.ToSlash(filepath.Join(destinationRel, target)), skipped, nil
		}
		if !os.IsExist(err) {
			return "", 0, err
		}
	}
	return "", 0, errFileOpConflict
}

// openStage makes a private directory that is outside container mounts but on
// the same filesystem and, with quotas on, in the same project as the user's
// files, so finished content can be renamed into place.
func (s *Server) openStage(sess store.Session, pattern string) (string, *safefs.Root, error) {
	parent := s.cfg.DataDir
	if s.cfg.GetStoragePolicy().Mount != "" {
		parent = filepath.Join(s.cfg.DataDir, "users", sess.User)
	}
	stage, err := os.MkdirTemp(parent, pattern)
	if err != nil {
		return "", nil, err
	}
	root, err := safefs.Open(stage)
	if err != nil {
		os.RemoveAll(stage)
		return "", nil, err
	}
	return stage, root, nil
}

// numberedName is the n-th candidate: "a.txt", "a (2).txt", "a (3).txt"…
func numberedName(name string, n int, isDir bool) string {
	if n == 1 {
		return name
	}
	ext := filepath.Ext(name)
	if isDir || ext == name { // directories and dotfiles such as .env have no extension
		ext = ""
	}
	return fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), n, ext)
}

func copySize(ctx context.Context, dir *safefs.Root, name string) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	info, err := dir.Lstat(name)
	if err != nil {
		return 0, err
	}
	if info.Mode().IsRegular() {
		return info.Size(), nil
	}
	if !info.IsDir() {
		return 0, nil
	}
	sub, err := dir.Sub(name)
	if err != nil {
		return 0, err
	}
	defer sub.Close()
	entries, err := sub.ReadDir(".")
	if err != nil {
		return 0, err
	}
	var total int64
	for _, e := range entries {
		size, err := copySize(ctx, sub, e.Name())
		if err != nil && !os.IsNotExist(err) {
			return 0, err
		}
		total += size
	}
	return total, nil
}

// copyEntry copies name from src to dst and returns how many special files
// (sockets, pipes) were left out. Links inside a directory are recreated as
// they are and never followed, so node_modules/.bin keeps working.
func copyEntry(ctx context.Context, src, dst *safefs.Root, name string) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	info, err := src.Lstat(name)
	if err != nil {
		return 0, err
	}
	// Only root can hand files to the container user; developers keep their own.
	uid, gid := dockerx.AgentUID, dockerx.AgentGID
	if os.Geteuid() != 0 {
		uid, gid = -1, -1
	}
	switch {
	case info.Mode().IsRegular():
		f, err := src.OpenFile(name)
		if err != nil {
			return 0, err
		}
		defer f.Close()
		// The size bound keeps a log that is still being written from growing the copy forever.
		_, err = dst.WriteAtomic(name, contextReader{ctx, io.LimitReader(f, info.Size())}, safefs.WriteOptions{
			Mode: info.Mode().Perm(), Chown: true, UID: uid, GID: gid, ModTime: info.ModTime(), NoSync: true,
		})
		return 0, err
	case info.Mode()&os.ModeSymlink != 0:
		target, err := src.Readlink(name)
		if err != nil {
			return 0, err
		}
		return 0, dst.Symlink(target, name, uid, gid)
	case !info.IsDir():
		return 1, nil
	}
	if err := dst.Mkdir(name, 0o700); err != nil {
		return 0, err
	}
	from, err := src.Sub(name)
	if err != nil {
		return 0, err
	}
	defer from.Close()
	to, err := dst.Sub(name)
	if err != nil {
		return 0, err
	}
	defer to.Close()
	entries, err := from.ReadDir(".")
	if err != nil {
		return 0, err
	}
	skipped := 0
	for _, e := range entries {
		n, err := copyEntry(ctx, from, to, e.Name())
		if errors.Is(err, os.ErrNotExist) {
			continue // removed by the agent while copying
		}
		if err != nil {
			return 0, err
		}
		skipped += n
	}
	if err := dst.Chown(name, uid, gid); err != nil {
		return 0, err
	}
	return skipped, dst.ChmodDir(name, info.Mode().Perm())
}

// contextReader stops a large file copy soon after the request is cancelled.
type contextReader struct {
	ctx context.Context
	io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}
