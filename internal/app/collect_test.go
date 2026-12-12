package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func configureCollect(t *testing.T, a *App) {
	t.Helper()
	a.cfg.CollectorPython, _ = os.Executable() // Reader is replaced before running.
	w := request(t, a, "PUT", "/api/collect", map[string]any{"sourceId": 1, "minutes": 30, "lookback": 50, "enabled": true, "cookie": "ct0=test-secret; auth_token=private-token; unrelated=unused-token"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
}

func waitCollection(t *testing.T, a *App) collectRun {
	t.Helper()
	timeout := time.Now().Add(25 * time.Second)
	for time.Now().Before(timeout) {
		a.mu.Lock()
		busy := a.collectCancel != nil || len(a.running) > 0
		a.mu.Unlock()
		if !busy {
			var status struct{ Runs []collectRun }
			w := request(t, a, "GET", "/api/collect", nil)
			if json.Unmarshal(w.Body.Bytes(), &status) != nil || len(status.Runs) == 0 {
				t.Fatal(w.Body.String())
			}
			return status.Runs[0]
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("timed out")
	return collectRun{}
}

func TestCollectionImportAndSync(t *testing.T) {
	a, root := syncFixture(t)
	configureCollect(t, a)
	data, e := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=60x60:rate=2", "-t", "1", "-c:v", "mpeg4", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	if e != nil {
		t.Fatal(e)
	}
	b := bookmark{Post: "1900000000000000001", Num: 1, Author: "nas", Caption: "原帖", Bookmarked: 1797000000, URL: "https://video.twimg.com/a.mp4"}
	a.providers["x"].read = func(ctx context.Context, c collection, emit func(bookmark) error) error {
		for _, item := range []bookmark{{Checked: 1}, b, b, {Post: "1900000000000000001", Num: 3, Author: "nas", URL: "https://video.twimg.com/b.mp4"}} {
			if err := emit(item); err != nil {
				return err
			}
		}
		return nil
	}
	calls := 0
	a.providers["x"].fetch = func(_ context.Context, _ string, f *os.File) error {
		calls++
		_, e := f.Write(data)
		return e
	}
	if _, e = a.startCollection("check"); e != nil {
		t.Fatal(e)
	}
	if v := waitCollection(t, a); v.Found != 3 || v.Saved != 0 || calls != 0 {
		t.Fatal(v)
	}
	a.scheduleCollection()
	v := waitCollection(t, a)
	if v.Status != "completed" || v.Checked != 1 || v.Saved != 2 || v.Skipped != 1 || calls != 2 {
		t.Fatal(v, calls)
	}
	if id, e := a.startCollection("scheduled"); id != 0 || e != nil {
		t.Fatal("ran before due", e)
	}
	w := request(t, a, "GET", "/api/feed?q=%40nas", nil)
	var feed struct{ Items []Video }
	if e = json.Unmarshal(w.Body.Bytes(), &feed); e != nil || len(feed.Items) != 2 {
		t.Fatal(e, w.Body.String())
	}
	key, _ := b.fileKey()
	if key != "X/原帖.mp4" {
		t.Fatal(key)
	}
	var present bool
	for _, video := range feed.Items {
		if video.FileKey == key && video.Origin != nil && video.Origin.Provider == "x" && video.Origin.Post == b.Post && video.Origin.Author == b.Author && video.Origin.Caption == b.Caption && video.Origin.Bookmarked == b.Bookmarked {
			present = true
		}
	}
	if !present {
		t.Fatal("metadata lost", feed)
	}
	if e = os.WriteFile(filepath.Join(root, ".xcollect-test.part"), data, 0600); e != nil {
		t.Fatal(e)
	}
	p := &fakeSync{files: map[string][]Entry{}}
	if e = a.copyTree(context.Background(), root, "0", 1, p); e != nil || len(p.uploads) != 2 {
		t.Fatal(e, p.uploads)
	}
	// A second source rooted directly at X uses the same files and identities.
	res, e := a.db.Exec("INSERT INTO sources(name,kind,root) VALUES('X','local',?)", filepath.Join(root, "X"))
	if e != nil {
		t.Fatal(e)
	}
	subID, _ := res.LastInsertId()
	create := request(t, a, "POST", "/api/collect", map[string]any{"provider": "x-likes", "scope": "@mine", "minutes": 30, "lookback": 10, "sourceId": subID, "reuseTaskId": 1})
	if create.Code != 200 {
		t.Fatal(create.Body.String())
	}
	likes, e := a.task(2)
	if e != nil || !likes.inXFolder || likes.aliasID != 1 || likes.Total != 2 {
		t.Fatal("nested X source did not share archive", e, likes.Total)
	}
	a.providers["x-likes"].read = func(_ context.Context, _ collection, emit func(bookmark) error) error {
		for _, v := range []bookmark{{Checked: 1}, b, {Post: "821", Author: "someone", Caption: "原帖", Num: 1}} {
			if e := emit(v); e != nil {
				return e
			}
		}
		return nil
	}
	a.providers["x-likes"].fetch = a.providers["x"].fetch
	if _, e = a.beginCollection("recent", runOptions{TaskID: 2}); e != nil {
		t.Fatal(e)
	}
	if v := waitCollection(t, a); v.Skipped != 1 || v.Saved != 1 || calls != 3 {
		t.Fatal(v, calls)
	}
	if _, e = os.Stat(filepath.Join(root, "X", "原帖 [821_1].mp4")); e != nil {
		t.Fatal(e)
	}
	if _, e = os.Stat(filepath.Join(root, "X", "X")); !os.IsNotExist(e) {
		t.Fatal("nested X directory")
	}
	if parent, e := a.task(1); e != nil || parent.Total != 3 {
		t.Fatal("parent did not see nested download")
	}
	if e = os.Remove(filepath.Join(root, filepath.FromSlash(key))); e != nil {
		t.Fatal(e)
	}
	if _, e = a.startCollection("history"); e != nil {
		t.Fatal(e)
	}
	if run := waitCollection(t, a); run.Skipped != 3 || calls != 3 {
		t.Fatal(run, calls)
	}
}

func TestCollectionSecretsAndValidation(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	configureCollect(t, a)
	w := request(t, a, "GET", "/api/collect", nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "private-token") || strings.Contains(w.Body.String(), "secret") {
		t.Fatal(w.Body.String())
	}
	c, e := a.collection()
	if e != nil || strings.Contains(string(c.credentials), "private-token") {
		t.Fatal("unencrypted config", e)
	}
	g, e := a.secretCipher(false)
	if e != nil {
		t.Fatal(e)
	}
	got, e := g.Open(nil, nil, c.credentials, nil)
	if e != nil || string(got) != `{"auth_token":"private-token","ct0":"test-secret"}` {
		t.Fatal("invalid cookie selection", e)
	}
	for _, invalid := range []map[string]any{
		{"sourceId": 1, "minutes": 1, "lookback": 50},
		{"sourceId": 9, "minutes": 60, "lookback": 10},
		{"sourceId": 1, "minutes": 15, "lookback": 50, "cookie": "ct0=only"},
	} {
		if w = request(t, a, "PUT", "/api/collect", invalid); w.Code != 400 {
			t.Fatal(w.Code)
		}
	}
	if w = request(t, a, "PUT", "/api/collect", map[string]any{"sourceId": 1, "minutes": 15, "lookback": 10}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	c2, _ := a.collection()
	if string(c2.credentials) != string(c.credentials) || c2.Enabled {
		t.Fatal("edited credentials or schedule")
	}
	if w = request(t, a, "DELETE", "/api/collect", nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if _, e = a.startCollection("recent"); !errors.Is(e, errCollectSetup) {
		t.Fatal(e)
	}
}

func TestCollectionAccess(t *testing.T) {
	a := testApp(t)
	a.cfg.Password = "test-pass"
	for _, path := range []string{"/", "/api/collect", "/api/feed", "/api/videos/1/play"} {
		if w := request(t, a, "GET", path, nil); w.Code != 401 || w.Header().Get("WWW-Authenticate") == "" {
			t.Fatal(path, w.Code)
		}
	}
	if w := request(t, a, "GET", "/api/health", nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/collect", nil)
	req.SetBasicAuth("admin", "test-pass")
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
}

func TestCollectionCancelAndFailure(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	configureCollect(t, a)
	a.providers["x"].read = func(ctx context.Context, c collection, f func(bookmark) error) error {
		<-ctx.Done()
		return ctx.Err()
	}
	id, e := a.startCollection("recent")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = a.startCollection("recent"); !errors.Is(e, errBusy) {
		t.Fatal(e)
	}
	if w := request(t, a, "DELETE", "/api/sources/1", nil); w.Code != 409 {
		t.Fatal(w.Code)
	}
	if w := request(t, a, "POST", "/api/collect/runs/"+itoa(id)+"/cancel", nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if v := waitCollection(t, a); v.Status != "canceled" {
		t.Fatal(v)
	}
	a.providers["x"].read = func(context.Context, collection, func(bookmark) error) error { return errCollectLogin }
	if _, e = a.startCollection("recent"); e != nil {
		t.Fatal(e)
	}
	if v := waitCollection(t, a); v.Status != "failed" {
		t.Fatal(v)
	}
	c, _ := a.collection()
	if c.Enabled {
		t.Fatal("auth failures should stop scheduling")
	}
}

func TestCollectionRejectsBadMedia(t *testing.T) {
	for _, raw := range []string{"https://video.twimg.com.evil.example/a.mp4", "http://video.twimg.com/a.mp4", "https://test@video.twimg.com/a.mp4", "https://video.twimg.com/a.m3u8"} {
		u, _ := url.Parse(raw)
		if clipURL(u) {
			t.Fatal(raw)
		}
	}
	if _, e := (bookmark{Post: "../../escape", Num: 1}).fileKey(); e == nil {
		t.Fatal("invalid path accepted")
	}
	for _, author := range []string{"", "../../escape", "test"} {
		if key, err := (bookmark{Post: "1", Num: 1, Author: author}).fileKey(); err != nil || key != "X/视频 1 · 1.mp4" {
			t.Fatal("author influenced path")
		}
	}
	a := testApp(t)
	s := seedSource(t, a)
	configureCollect(t, a)
	a.providers["x"].read = func(ctx context.Context, c collection, f func(bookmark) error) error {
		if e := f(bookmark{Checked: 1}); e != nil {
			return e
		}
		return f(bookmark{Post: "123", Num: 1, Author: "tester"})
	}
	a.providers["x"].fetch = func(_ context.Context, _ string, f *os.File) error { _, e := f.WriteString("not a video"); return e }
	if _, e := a.startCollection("recent"); e != nil {
		t.Fatal(e)
	}
	if v := waitCollection(t, a); v.Status != "partial" || v.Failed != 1 || v.Saved != 0 {
		t.Fatal(v)
	}
	entries, e := os.ReadDir(filepath.Join(s.Root, "X"))
	if e != nil || len(entries) != 0 {
		t.Fatal("temporary files remained", entries, e)
	}
}

func TestCollectionRestartAndNameCollision(t *testing.T) {
	a := testApp(t)
	s := seedSource(t, a)
	configureCollect(t, a)
	b := bookmark{Post: "987", Author: "media", Num: 2}
	key, _ := b.fileKey()
	name := filepath.Join(s.Root, filepath.FromSlash(key))
	if e := os.MkdirAll(filepath.Dir(name), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(name, []byte("existing"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(strings.TrimSuffix(name, ".mp4")+" [987_2].mp4", []byte("existing"), 0600); e != nil {
		t.Fatal(e)
	}
	a.providers["x"].read = func(_ context.Context, _ collection, f func(bookmark) error) error {
		if e := f(bookmark{Checked: 1}); e != nil {
			return e
		}
		return f(b)
	}
	a.providers["x"].fetch = func(_ context.Context, _ string, _ *os.File) error {
		t.Error("unexpected redownload")
		return errVideo
	}
	if _, e := a.startCollection("recent"); e != nil {
		t.Fatal(e)
	}
	if v := waitCollection(t, a); v.Status != "partial" || v.Failed != 1 || !strings.Contains(v.Message, "同名") {
		t.Fatal(v)
	}
	if content, e := os.ReadFile(name); e != nil || string(content) != "existing" {
		t.Fatal("overwritten", e)
	}

	mustExec(t, a, "INSERT INTO collect_runs(source_id,task_id,provider,name,mode,started) VALUES(1,1,'x','X','recent',1)")
	// Reopen with no scheduler in the original fixture to simulate an interrupted worker.
	recovered, e := New(a.cfg)
	if e != nil {
		t.Fatal(e)
	}
	defer recovered.Close()
	if v := waitCollection(t, recovered); v.Status != "interrupted" {
		t.Fatal(v)
	}
	c, e := recovered.collection()
	if e != nil || c.SourceID != 1 {
		t.Fatal(e)
	}
	g, e := recovered.secretCipher(false)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = g.Open(nil, nil, c.credentials, nil); e != nil {
		t.Fatal(e)
	}
}
