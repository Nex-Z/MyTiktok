package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPickPreviewAndFileHistory(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	configureCollect(t, a)
	media, e := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=60x60:rate=3", "-t", "1", "-c:v", "mpeg4", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	if e != nil {
		t.Fatal(e)
	}
	a.providers["x"].read = func(ctx context.Context, c collection, emit func(bookmark) error) error {
		for i := 1; i <= 2; i++ {
			if e := emit(bookmark{Checked: i}); e != nil {
				return e
			}
			if e := emit(bookmark{Post: itoa(int64(i)), Num: i, Author: "user", Caption: "双视频", URL: "signed-private-url-" + itoa(int64(i)), Thumbnail: "https://pbs.twimg.com/preview.jpg"}); e != nil {
				return e
			}
		}
		return nil
	}
	var downloads []string
	a.providers["x"].fetch = func(_ context.Context, raw string, file *os.File) error {
		downloads = append(downloads, raw)
		_, e := file.Write(media)
		return e
	}
	if w := request(t, a, "POST", "/api/collect/run?task=1&mode=preview", nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	v := waitCollection(t, a)
	if !v.Preview || v.Found != 2 || len(downloads) != 0 {
		t.Fatal(v, downloads)
	}
	list := request(t, a, "GET", "/api/collect/runs/"+itoa(v.ID)+"/items", nil).Body.String()
	if !strings.Contains(list, "/thumbnail/") || strings.Contains(list, "private-url") || strings.Contains(list, "pbs.twimg.com") {
		t.Fatal(list)
	}
	for _, indices := range [][]int{{0}, {2, 2}, {3}, {}} {
		_, e = a.beginCollection("selected", runOptions{TaskID: 1, PreviewID: v.ID, Items: indices})
		if e != errSelection {
			t.Fatal(e)
		}
	}
	selected := map[string]any{"previewId": v.ID, "items": []int{2}}
	if w := request(t, a, "POST", "/api/collect/run?task=1&mode=selected", selected); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	r := waitCollection(t, a)
	if r.Saved != 1 || !r.HasItems || len(downloads) != 1 || downloads[0] != "signed-private-url-2" {
		t.Fatal(r, downloads)
	}
	w := request(t, a, "GET", "/api/collect/runs/"+itoa(r.ID)+"/items", nil)
	var result struct{ Items []collectItem }
	if json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Items) != 1 {
		t.Fatal(w.Body.String())
	}
	item := result.Items[0]
	if item.Title != "双视频" || item.Status != "saved" || item.Post != "2" || item.Size != int64(len(media)) || item.VideoID == 0 {
		t.Fatal(item)
	}
	if item.Cover != "/api/videos/"+itoa(item.VideoID)+"/cover" || item.Duration <= 0 {
		t.Fatalf("missing cover or duration after scanning: %+v", item)
	}
	cover := request(t, a, "GET", item.Cover, nil)
	if cover.Code != 200 || !strings.HasPrefix(http.DetectContentType(cover.Body.Bytes()), "image/") {
		t.Fatalf("cover response %d: %d bytes", cover.Code, cover.Body.Len())
	}
	a.previews[1].expires = time.Now().Add(-time.Minute)
	if w = request(t, a, "POST", "/api/collect/run?task=1&mode=selected", selected); w.Code != 409 {
		t.Fatal(w.Code)
	}
}

func TestMultiProviderScheduler(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	configureCollect(t, a)
	other := *a.providers["x"]
	other.info = providerInfo{ID: "other", Name: "测试来源", Available: true}
	other.available = nil
	other.validate = func(scope, cred string) ([]byte, error) { return []byte("test"), nil }
	other.read = func(_ context.Context, c collection, emit func(bookmark) error) error {
		return emit(bookmark{Checked: 1})
	}
	a.providers["other"] = &other
	w := request(t, a, "POST", "/api/collect", map[string]any{"provider": "other", "name": "第二个来源", "sourceId": 1, "enabled": true, "minutes": 30, "lookback": 5})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	a.providers["x"].read = func(context.Context, collection, func(bookmark) error) error { return errCollectLogin }
	a.scheduleCollection()
	if v := waitCollection(t, a); v.TaskID != 1 || v.Status != "failed" {
		t.Fatal(v)
	}
	a.scheduleCollection()
	if v := waitCollection(t, a); v.Provider != "other" || v.TaskID != 2 || v.Status != "completed" {
		t.Fatal(v)
	}
	if c, _ := a.task(1); c.Enabled {
		t.Fatal("first task still scheduled")
	}
	if c, _ := a.task(2); !c.Enabled {
		t.Fatal("other provider paused")
	}
	if w = request(t, a, "DELETE", "/api/collect?task=2", nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if c, _ := a.task(1); c.Provider != "x" {
		t.Fatal("other task changed")
	}
}

func TestBarkEventsAndSecret(t *testing.T) {
	a := testApp(t)
	var sent atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.RequestURI() != "/push" {
			t.Error("unexpected notification URL")
		}
		var payload map[string]string
		if e := json.NewDecoder(r.Body).Decode(&payload); e != nil || payload["device_key"] != "key-fixture" || strings.Contains(payload["body"], "private") {
			t.Error("invalid payload")
		}
		sent.Add(1)
		w.Write([]byte(`{"code":200}`))
	}))
	defer server.Close()
	a.cfg.BarkServer = server.URL
	path := "/api/notifications/bark"
	a.dispatchNotice(notice{"auth", "x", "test"})
	if sent.Load() != 0 {
		t.Fatal("not opt-in")
	}
	if w := request(t, a, "PUT", path, map[string]any{"key": "key-fixture", "enabled": true, "auth": true, "collection": true, "sync": false}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	a.notifyCollection(collection{ID: 7, Name: "private"}, collectRun{problem: "auth", Message: "private"})
	n := <-a.barkQueue
	a.dispatchNotice(n)
	a.dispatchNotice(n)
	a.dispatchNotice(notice{"sync", "115", "test"})
	a.notifyCollection(collection{ID: 8}, collectRun{Status: "partial"})
	a.dispatchNotice(<-a.barkQueue)
	if sent.Load() != 2 {
		t.Fatal(sent.Load())
	}
	if w := request(t, a, "POST", path+"/test", nil); w.Code != 200 || sent.Load() != 3 {
		t.Fatal(w.Code)
	}
	if w := request(t, a, "GET", path, nil); strings.Contains(w.Body.String(), "key-fixture") || !strings.Contains(w.Body.String(), "推送成功") {
		t.Fatal(w.Body.String())
	}
	if w := request(t, a, "DELETE", path, nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	a.dispatchNotice(n)
	if sent.Load() != 3 {
		t.Fatal("sent after disconnect")
	}
}

func TestOriginalCollectionMigration(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	mustExec(t, a, `
CREATE TABLE IF NOT EXISTS x_config (
 id INTEGER PRIMARY KEY CHECK(id=1), source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
 cookies BLOB NOT NULL, minutes INTEGER NOT NULL, lookback INTEGER NOT NULL, enabled INTEGER NOT NULL,
 last_run INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS x_runs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL, mode TEXT NOT NULL,
 started INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'running',
 checked INTEGER NOT NULL DEFAULT 0, found INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0,
 skipped INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS x_clips (
 source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
 post_id TEXT NOT NULL, num INTEGER NOT NULL, file_key TEXT NOT NULL,
 author TEXT NOT NULL, caption TEXT NOT NULL, bookmarked INTEGER NOT NULL,
 PRIMARY KEY(source_id,post_id,num), UNIQUE(source_id,file_key)
);
UPDATE x_runs SET status='interrupted', finished=unixepoch(), message='服务重启，已入库的视频会在下次跳过' WHERE status='running';

 INSERT INTO x_config VALUES(1,1,x'1234',30,50,1,1);
 INSERT INTO x_runs(source_id,mode,started,status,saved) VALUES(1,'recent',1,'completed',1);
 INSERT INTO x_clips VALUES(1,'999',1,'demo.mp4','tester','sample',9);`)
	for i := 0; i < 2; i++ {
		if e := initCollections(a.db); e != nil {
			t.Fatal(e)
		}
		c, e := a.task(1)
		if e != nil || !c.Enabled || c.Provider != "x" || c.Total != 1 || len(c.credentials) != 2 {
			t.Fatal(e)
		}
		if r := waitCollection(t, a); r.Saved != 1 || r.Status != "completed" {
			t.Fatal(r)
		}
	}
}

func TestLikesShareLoginAndMediaIdentity(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	configureCollect(t, a)
	settings := map[string]any{"provider": "x-likes", "sourceId": 1, "minutes": 30, "lookback": 50, "reuseTaskId": 1}
	for _, bad := range []string{"", "https://x.com/test/likes", "user/likes", "someone@user", "abcdefghijklmnop"} {
		settings["scope"] = bad
		if w := request(t, a, "POST", "/api/collect", settings); w.Code != 400 {
			t.Fatal(bad, w.Code)
		}
	}
	settings["scope"] = "@own_name"
	settings["reuseTaskId"] = 99
	if w := request(t, a, "POST", "/api/collect", settings); w.Code != 400 {
		t.Fatal(w.Body.String())
	}
	settings["reuseTaskId"] = 1
	settings["cookie"] = "ct0=second; auth_token=second"
	if w := request(t, a, "POST", "/api/collect", settings); w.Code != 400 {
		t.Fatal("accepted ambiguous login")
	}
	delete(settings, "cookie")
	if w := request(t, a, "POST", "/api/collect", settings); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	old, _ := a.task(1)
	likes, e := a.task(2)
	if e != nil || likes.Provider != "x-likes" || likes.Enabled || likes.Scope != "@own_name" || len(likes.credentials) == 0 || string(likes.credentials) != string(old.credentials) {
		t.Fatal("wrong likes task or login", e)
	}
	if w := request(t, a, "GET", "/api/collect", nil); strings.Contains(w.Body.String(), "private-token") {
		t.Fatal("exposed credential")
	}
	mustExec(t, a, `INSERT INTO collect_clips(source_id,provider,post_id,num,file_key,author,caption,bookmarked,size) VALUES(1,'x','808',1,'original.mp4','test','first saved',9,4096)`)
	a.providers["x-likes"].read = func(ctx context.Context, c collection, emit func(bookmark) error) error {
		if err := emit(bookmark{Checked: 1}); err != nil {
			return err
		}
		return emit(bookmark{Post: "808", Author: "test", Num: 1, Caption: "like", URL: "https://video.twimg.com/example.mp4"})
	}
	a.providers["x-likes"].fetch = func(context.Context, string, *os.File) error { t.Error("downloaded a duplicate"); return errVideo }
	if _, e = a.beginCollection("preview", runOptions{TaskID: 2}); e != nil {
		t.Fatal(e)
	}
	result := waitCollection(t, a)
	if !result.Preview || result.Provider != "x-likes" {
		t.Fatal(result)
	}
	list := request(t, a, "GET", "/api/collect/runs/"+itoa(result.ID)+"/items", nil)
	if !strings.Contains(list.Body.String(), `"status":"skipped"`) || !strings.Contains(list.Body.String(), `"size":4096`) {
		t.Fatal(list.Body.String())
	}
	if _, e = a.beginCollection("recent", runOptions{TaskID: 2}); e != nil {
		t.Fatal(e)
	}
	if v := waitCollection(t, a); v.Status != "completed" || v.Skipped != 1 || v.Failed != 0 || v.Saved != 0 {
		t.Fatal(v)
	}
	if w := request(t, a, "DELETE", "/api/collect?task=1", nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	again, e := a.task(2)
	if e != nil || again.Total != 1 || string(again.credentials) != string(likes.credentials) {
		t.Fatal("lost independent login or count", e)
	}
}

func TestSavedVideoGallery(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	mustExec(t, a, `
 INSERT INTO collect_runs (task_id,provider,name,source_id,mode,started,status,finished) VALUES(12,'x-likes','sample',1,'selected',1,'completed',4),(13,'x','another',1,'recent',6,'completed',8);
 WITH RECURSIVE ids(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<27)
 INSERT INTO collect_clips SELECT 1,'x',n,1,'X/'||n||'_1.mp4','private',CASE WHEN n=1 THEN '山谷 https://t.co/example' ELSE '' END,0,10 FROM ids;
 INSERT INTO collect_items(run_id,post_id,num,title,author,file_key,size,status,message) SELECT 1,post_id,num,caption,author,file_key,size,'saved','' FROM collect_clips;
 INSERT INTO collect_items(run_id,post_id,num,title,author,file_key,size,status,message) SELECT 2,post_id,num,caption,author,file_key,size,'skipped','' FROM collect_clips;
 INSERT INTO videos(source_id,file_key,title,modified,size,hidden,indexed_at,available,cover) VALUES
 (1,'X/27_1.mp4','hidden',1,10,1,3,1,'a.jpg'),
 (1,'X/26_1.mp4','missing',1,10,0,3,0,'b.jpg'),
 (1,'X/25_1.mp4','visible',1,10,0,3,1,'c.jpg');`)
	type page struct {
		Items        []galleryVideo
		More         bool
		Total, Bytes int
	}
	fetch := func(path string) page {
		w := request(t, a, "GET", "/api/collect/videos"+path, nil)
		var got page
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return got
	}
	first := fetch("?task=12")
	if first.Total != 25 || first.Bytes != 250 || !first.More || len(first.Items) != 24 || first.Items[0].Cover != "/api/videos/3/cover" || strings.Contains(first.Items[0].Title, "private") {
		t.Fatal("wrong gallery summary, title or cover", first.Total, first.Items[0])
	}
	rest := fetch("?before=" + itoa(first.Items[23].ID))
	if rest.More || len(rest.Items) != 1 || rest.Items[0].Title != "山谷" || rest.Items[0].SavedAt != 4 {
		t.Fatal(rest)
	}
	if fetch("?task=13").Total != 0 || fetch("?q=山谷").Total != 1 {
		t.Fatal("task filter or search failed")
	}
}

func TestSourceRemovalProtectsManualLikesUntilReassigned(t *testing.T) {
	a := testApp(t)
	seedSource(t, a)
	a.cfg.CollectorPython, _ = os.Executable()
	mustExec(t, a, "INSERT INTO sources(id,name,kind,root) VALUES(2,'X','local',?)", a.cfg.MediaRoot+string(os.PathSeparator)+"X")
	task := map[string]any{"provider": "x-likes", "sourceId": 2, "scope": "@test", "minutes": 30, "lookback": 50, "cookie": "auth_token=fixture; ct0=test"}
	if w := request(t, a, "POST", "/api/collect", task); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	before, err := a.task(1)
	if err != nil || before.Enabled || len(before.credentials) == 0 {
		t.Fatal("expected a manual task with saved login")
	}
	if w := request(t, a, "DELETE", "/api/sources/2", nil); w.Code != 409 || !strings.Contains(w.Body.String(), "source_in_use") {
		t.Fatal(w.Code, w.Body.String())
	}
	sources, err := a.sources()
	if err != nil || len(sources) != 2 || sources[0].CollectTasks != 0 || sources[1].CollectTasks != 1 {
		t.Fatal("source usage counts are incorrect")
	}
	delete(task, "cookie")
	task["id"], task["sourceId"], task["minutes"] = before.ID, 1, 60
	if w := request(t, a, "PUT", "/api/collect", task); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := request(t, a, "DELETE", "/api/sources/2", nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	after, err := a.task(before.ID)
	if err != nil || after.SourceID != 1 || after.Minutes != 60 || after.Enabled || after.Scope != before.Scope || !bytes.Equal(after.credentials, before.credentials) {
		t.Fatal("moving a task must preserve its ID, scope and encrypted login")
	}
}
