package app

import (
	"bufio"
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"mytiktok/internal/xmedia"
	"net/url"
	"os"
	"os/exec"
)

//go:embed bookmarks.py
var bookmarkScript string

type bookmark struct {
	Thumbnail  string
	Duration   float64
	Checked    int
	Post       string
	Num        int
	URL        string
	Author     string
	Caption    string
	Bookmarked int64
	Error      string
	Done       bool
}

func (a *App) proxyURL() (*url.URL, error) {
	if a.cfg.XProxy == "" {
		return nil, nil
	}
	u, e := url.Parse(a.cfg.XProxy)
	if e != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errCollectProxy
	}
	return u, nil
}

// Use stdin for secrets. The extractor never sees NAS paths or the server password.
func (a *App) galleryBookmarks(ctx context.Context, c collection, handle func(bookmark) error) error {
	if _, e := a.proxyURL(); e != nil {
		return e
	}
	raw, e := a.openSecret(c.credentials)
	if e != nil {
		return errCollectLogin
	}
	input, e := json.Marshal(map[string]any{"cookies": json.RawMessage(raw), "proxy": a.cfg.XProxy, "lookback": c.Lookback, "scope": c.Scope, "likes": c.Provider == "x-likes"})
	if e != nil {
		return errCollectLogin
	}
	home, e := os.MkdirTemp("", "mytiktok-x-*")
	if e != nil {
		return errCollectRead
	}
	defer os.RemoveAll(home)
	child, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(child, a.cfg.CollectorPython, "-I", "-u", "-c", bookmarkScript)
	cmd.Stdin = bytes.NewReader(input)
	cmd.Dir = home
	cmd.Env = []string{"HOME=" + home, "USERPROFILE=" + home, "XDG_CACHE_HOME=" + home, "PATH=" + os.Getenv("PATH"), "TZ=UTC"}
	out, e := cmd.StdoutPipe()
	if e != nil {
		return errCollectRead
	}
	if e = cmd.Start(); e != nil {
		return errCollectRead
	}
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 8192), 256<<10)
	done := false
	for scanner.Scan() {
		var b bookmark
		if json.Unmarshal(scanner.Bytes(), &b) != nil {
			e = errCollectRead
			break
		}
		switch {
		case b.Error == "auth":
			e = errCollectLogin
		case b.Error == "rate":
			e = errCollectRate
		case b.Error == "user":
			e = errLikesUser
		case b.Error != "":
			e = errCollectRead
		case b.Done:
			done = true
		default:
			e = handle(b)
		}
		if e != nil {
			break
		}
	}
	if e != nil || scanner.Err() != nil {
		stop()
	}
	wait := cmd.Wait()
	if e != nil {
		return e
	}
	if !done || wait != nil || scanner.Err() != nil {
		return errCollectRead
	}
	return nil
}

func (b bookmark) fileKey() (string, error) {
	name := xmedia.Name(b.Caption, b.Post, b.Num, false)
	if name == "" {
		return "", errCollectRead
	}
	return "X/" + name, nil
}
