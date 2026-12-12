package app

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type collection struct {
	ID          int64  `json:"id"`
	Provider    string `json:"provider"`
	Name        string `json:"name"`
	Scope       string `json:"scope"`
	Total       int    `json:"total"`
	SourceID    int64  `json:"sourceId"`
	Minutes     int    `json:"minutes"`
	Lookback    int    `json:"lookback"`
	Enabled     bool   `json:"enabled"`
	LastRun     int64  `json:"lastRun"`
	credentials []byte
	selection   []bookmark
	aliasID     int64
	inXFolder   bool
}

type collectRun struct {
	TaskID   int64  `json:"taskId"`
	Provider string `json:"provider"`
	Name     string `json:"name"`
	HasItems bool   `json:"hasItems"`
	Preview  bool   `json:"preview"`
	problem  string
	ID       int64  `json:"id"`
	Mode     string `json:"mode"`
	Started  int64  `json:"started"`
	Finished int64  `json:"finished"`
	Status   string `json:"status"`
	Checked  int    `json:"checked"`
	Found    int    `json:"found"`
	Saved    int    `json:"saved"`
	Skipped  int    `json:"skipped"`
	Failed   int    `json:"failed"`
	Message  string `json:"message"`
}

const taskQuery = "SELECT id,provider,name,scope,source_id,minutes,lookback,enabled,last_run,credentials FROM collect_tasks "

func (a *App) resolveDestination(c *collection) error {
	platform := a.platform(c.Provider)
	// A library may index both /media and /media/X. Both point to one
	// physical X directory, but their stored file keys are relative.
	if platform == "x" {
		src, e := a.source(c.SourceID)
		if e != nil {
			return e
		}
		c.inXFolder = filepath.Base(src.Root) == "X"
		other := filepath.Join(src.Root, "X")
		if c.inXFolder {
			other = filepath.Dir(src.Root)
			if filepath.Base(other) == "X" {
				other = ""
			}
		}
		if e = a.db.QueryRow("SELECT COALESCE((SELECT id FROM sources WHERE kind='local' AND root=?),0)", other).Scan(&c.aliasID); e != nil {
			return e
		}
	}
	return a.db.QueryRow("SELECT count(*) FROM collect_clips WHERE source_id IN (?,?) AND provider=?", c.SourceID, c.aliasID, platform).Scan(&c.Total)
}

func scanTask(row interface{ Scan(...any) error }) (collection, error) {
	var c collection
	e := row.Scan(&c.ID, &c.Provider, &c.Name, &c.Scope, &c.SourceID, &c.Minutes, &c.Lookback, &c.Enabled, &c.LastRun, &c.credentials)
	return c, e
}
func (a *App) collection() (collection, error) { return a.task(0) }
func (a *App) task(id int64) (collection, error) {
	c, e := scanTask(a.db.QueryRow(taskQuery+"WHERE ?=0 OR id=? ORDER BY id LIMIT 1", id, id))
	if id == 0 && errors.Is(e, sql.ErrNoRows) {
		return collection{Provider: "x", Minutes: 30, Lookback: 50}, nil
	}
	if e == nil {
		e = a.resolveDestination(&c)
	}
	return c, e
}
func collectID(r *http.Request) int64 { return int64(intParam(r.URL.Query().Get("task"), -1)) }

func (a *App) collectionRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/collect", a.collectStatus)
	m.HandleFunc("GET /api/collect/videos", a.collectedVideos)
	m.HandleFunc("PUT /api/collect", a.setCollection)
	m.HandleFunc("POST /api/collect", a.setCollection)
	m.HandleFunc("GET /api/collect/runs/{id}/items", a.collectItems)
	m.HandleFunc("GET /api/collect/runs/{id}/thumbnail/{item}", a.previewCover)
	m.HandleFunc("DELETE /api/collect", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.collectCancel != nil {
			writeError(w, 409, "busy", "请先停止采集")
			return
		}
		id := collectID(r)
		if !r.URL.Query().Has("task") {
			id = 0
		} else if id < 1 {
			writeError(w, 400, "invalid", "任务不存在")
			return
		}
		c, e := a.task(id)
		if e != nil {
			fail(w, e)
			return
		}
		if _, e = a.db.Exec("DELETE FROM collect_tasks WHERE id=?", c.ID); e != nil {
			fail(w, e)
			return
		}
		delete(a.previews, c.ID)
		jsonOK(w, map[string]bool{"ok": true})
	})
	m.HandleFunc("POST /api/collect/run", func(w http.ResponseWriter, r *http.Request) {
		mode := r.URL.Query().Get("mode")
		if mode == "" {
			mode = "recent"
		}
		var opts runOptions
		if r.URL.Query().Has("task") {
			opts.TaskID = collectID(r)
			if opts.TaskID < 1 {
				writeError(w, 400, "invalid", "任务不存在")
				return
			}
		}
		switch mode {
		case "check", "recent", "history":
		case "preview":
			opts.Limit = intParam(r.URL.Query().Get("limit"), 0)
			if opts.Limit > 1000 {
				writeError(w, 400, "limit", "最多预览 1000 条收藏")
				return
			}
		case "selected":
			var sel struct {
				PreviewID int64 `json:"previewId"`
				Items     []int `json:"items"`
			}
			if !decode(w, r, &sel) {
				return
			}
			opts.PreviewID, opts.Items = sel.PreviewID, sel.Items
		default:
			writeError(w, 400, "invalid_mode", "采集模式无效")
			return
		}
		id, e := a.beginCollection(mode, opts)
		switch {
		case errors.Is(e, errSelection):
			writeError(w, 409, "selection", errSelection.Error())
		case errors.Is(e, errBusy):
			writeError(w, 409, "busy", "已有采集任务正在运行")
		case errors.Is(e, errCollectSetup):
			writeError(w, 400, "not_ready", errCollectSetup.Error())
		case e != nil:
			fail(w, e)
		default:
			jsonOK(w, map[string]int64{"id": id})
		}
	})
	m.HandleFunc("POST /api/collect/runs/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.collectCancel != nil && a.collectRunID == pathID(r) {
			a.collectCancel()
		}
		jsonOK(w, map[string]bool{"ok": true})
	})
}

func (a *App) collectStatus(w http.ResponseWriter, r *http.Request) {
	tasks := []collection{}
	rows, e := a.db.Query(taskQuery + " ORDER BY id")
	if e != nil {
		fail(w, e)
		return
	}
	for rows.Next() {
		task, err := scanTask(rows)
		if err != nil {
			rows.Close()
			fail(w, err)
			return
		}
		tasks = append(tasks, task)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		fail(w, e)
		return
	}
	for i := range tasks {
		if e = a.resolveDestination(&tasks[i]); e != nil {
			fail(w, e)
			return
		}
	}
	providers := []providerInfo{}
	for _, id := range slices.Sorted(maps.Keys(a.providers)) {
		providers = append(providers, a.providerInfo(id))
	}
	first := collection{Provider: "x", Minutes: 30, Lookback: 50}
	if len(tasks) > 0 {
		first = tasks[0]
	}
	before := intParam(r.URL.Query().Get("before"), 0)
	taskID := intParam(r.URL.Query().Get("task"), 0)
	rows, e = a.db.Query(`SELECT id,task_id,provider,name,mode,started,finished,status,checked,found,saved,skipped,failed,message,
 EXISTS(SELECT 1 FROM collect_items i WHERE i.run_id=r.id)
 FROM collect_runs r WHERE (?=0 OR task_id=?) AND (?=0 OR id<?) ORDER BY id DESC LIMIT 20`, taskID, taskID, before, before)
	if e != nil {
		fail(w, e)
		return
	}
	runs := []collectRun{}
	for rows.Next() {
		var v collectRun
		if e = rows.Scan(&v.ID, &v.TaskID, &v.Provider, &v.Name, &v.Mode, &v.Started, &v.Finished, &v.Status, &v.Checked, &v.Found, &v.Saved, &v.Skipped, &v.Failed, &v.Message, &v.HasItems); e != nil {
			rows.Close()
			fail(w, e)
			return
		}
		runs = append(runs, v)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		fail(w, e)
		return
	}
	a.mu.Lock()
	runningID := a.collectRunID
	for i := range runs {
		v := &runs[i]
		p := a.previews[v.TaskID]
		v.Preview = p != nil && p.run == v.ID && time.Now().Before(p.expires)
	}
	a.mu.Unlock()
	jsonOK(w, map[string]any{
		"providers": providers, "tasks": tasks, "runningId": runningID, "runs": runs,
		"protected": a.cfg.Password != "", "proxy": a.cfg.XProxy != "",
		"config": first, "available": a.providerInfo(first.Provider).Available, "total": first.Total,
	})
}

func (a *App) setCollection(w http.ResponseWriter, r *http.Request) {
	var b struct {
		ID          int64  `json:"id"`
		Provider    string `json:"provider"`
		Name        string `json:"name"`
		Scope       string `json:"scope"`
		SourceID    int64  `json:"sourceId"`
		Minutes     int    `json:"minutes"`
		Lookback    int    `json:"lookback"`
		Enabled     bool   `json:"enabled"`
		Cookie      string `json:"cookie"`
		ReuseTaskID int64  `json:"reuseTaskId"`
	}
	if !decode(w, r, &b) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.collectCancel != nil {
		writeError(w, 409, "busy", "请先停止正在运行的采集")
		return
	}
	if b.Provider == "" {
		b.Provider = "x"
	}
	p := a.providers[b.Provider]
	if p == nil || !a.providerInfo(b.Provider).Available {
		writeError(w, 400, "not_ready", errCollectSetup.Error())
		return
	}
	s, e := a.source(b.SourceID)
	b.Name = strings.TrimSpace(b.Name)
	b.Scope = strings.TrimSpace(b.Scope)
	if b.Name == "" {
		b.Name = p.info.Name
	}
	if e != nil || s.Kind != "local" || b.Minutes < 10 || b.Minutes > 10080 || b.Lookback < 1 || b.Lookback > 1000 || len(b.Name) > 160 || len(b.Scope) > 300 {
		writeError(w, 400, "invalid_collection", "请选择本地媒体源，间隔为 10–10080 分钟，每次检查 1–1000 条")
		return
	}
	var current collection
	if r.Method == "PUT" {
		current, e = a.task(b.ID)
		if e != nil {
			fail(w, e)
			return
		}
		if current.ID != 0 && current.Provider != b.Provider {
			writeError(w, 400, "provider", "请为其他平台创建新任务")
			return
		}
	}
	credentials := current.credentials
	raw, e := p.validate(b.Scope, strings.TrimSpace(b.Cookie))
	if e != nil {
		writeError(w, 400, "invalid_cookie", e.Error())
		return
	}
	if b.ReuseTaskID != 0 {
		src, err := a.task(b.ReuseTaskID)
		if err != nil || b.ReuseTaskID < 1 || len(raw) > 0 || a.platform(b.Provider) != "x" || a.platform(src.Provider) != "x" || len(src.credentials) == 0 {
			writeError(w, 400, "reuse", "请选择已有的 X 登录，或单独填写 Cookie")
			return
		}
		// Copy the encrypted login only. Task edits and deletion stay independent.
		credentials = src.credentials
	}
	if len(raw) > 0 {
		credentials, e = a.sealSecret(raw)
		if e != nil {
			fail(w, e)
			return
		}
	}
	if len(credentials) == 0 && p.info.Credential != "" {
		writeError(w, 400, "missing_cookie", "请填写账号凭证")
		return
	}
	id := current.ID
	if id == 0 {
		res, err := a.db.Exec("INSERT INTO collect_tasks(provider,name,scope,source_id,minutes,lookback,enabled,credentials) VALUES(?,?,?,?,?,?,?,?)", b.Provider, b.Name, b.Scope, b.SourceID, b.Minutes, b.Lookback, b.Enabled, append([]byte{}, credentials...))
		if err != nil {
			fail(w, err)
			return
		}
		id, _ = res.LastInsertId()
	} else {
		changed := current.SourceID != b.SourceID || current.Scope != b.Scope || len(raw) > 0 || b.ReuseTaskID != 0
		if _, e = a.db.Exec("UPDATE collect_tasks SET name=?,scope=?,source_id=?,minutes=?,lookback=?,enabled=?,credentials=?,last_run=CASE WHEN ? THEN 0 ELSE last_run END WHERE id=?", b.Name, b.Scope, b.SourceID, b.Minutes, b.Lookback, b.Enabled, credentials, changed, id); e != nil {
			fail(w, e)
			return
		}
		if changed {
			delete(a.previews, id)
		}
	}
	jsonOK(w, map[string]any{"ok": true, "id": id})
}

type runOptions struct {
	TaskID, PreviewID int64
	Items             []int
	Limit             int
}

var errCollectSetup = errors.New("请检查采集组件、账号和本地媒体源")

func (a *App) scheduleCollection() {
	a.mu.Lock()
	for id, p := range a.previews {
		if time.Now().After(p.expires) {
			delete(a.previews, id)
		}
	}
	a.mu.Unlock()
	_, _ = a.startCollection("scheduled")
}
func (a *App) startCollection(mode string) (int64, error) {
	return a.beginCollection(mode, runOptions{})
}
func (a *App) beginCollection(mode string, opts runOptions) (int64, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.collectCancel != nil || a.ctx.Err() != nil {
		return 0, errBusy
	}
	now := time.Now().Unix()
	if mode == "scheduled" {
		rows, e := a.db.Query("SELECT id,provider FROM collect_tasks WHERE enabled=1 AND last_run+minutes*60<=? ORDER BY last_run,id", now)
		if e != nil {
			return 0, e
		}
		for rows.Next() {
			var id int64
			var provider string
			if e = rows.Scan(&id, &provider); e != nil {
				rows.Close()
				return 0, e
			}
			if a.providerInfo(provider).Available {
				opts.TaskID = id
				break
			}
		}
		rows.Close()
		if opts.TaskID == 0 {
			return 0, nil
		}
	}
	c, e := a.task(opts.TaskID)
	if e != nil {
		return 0, e
	}
	if c.SourceID == 0 || !a.providerInfo(c.Provider).Available {
		return 0, errCollectSetup
	}
	if mode == "preview" && opts.Limit > 0 {
		c.Lookback = opts.Limit
	}
	if mode == "selected" {
		c.selection, e = a.selectedBookmarks(c.ID, opts)
		if e != nil {
			return 0, e
		}
	}
	s, e := a.source(c.SourceID)
	if e != nil || s.Kind != "local" {
		return 0, errCollectSetup
	}
	tx, e := a.db.Begin()
	if e != nil {
		return 0, e
	}
	defer tx.Rollback()
	result, e := tx.Exec("INSERT INTO collect_runs(source_id,task_id,provider,name,mode,started) VALUES(?,?,?,?,?,?)", c.SourceID, c.ID, c.Provider, c.Name, mode, now)
	if e != nil {
		return 0, e
	}
	id, _ := result.LastInsertId()
	if mode == "scheduled" || mode == "history" || mode == "recent" {
		if _, e = tx.Exec("UPDATE collect_tasks SET last_run=? WHERE id=?", now, c.ID); e != nil {
			return 0, e
		}
	}
	if e = tx.Commit(); e != nil {
		return 0, e
	}
	timeout := 2 * time.Hour
	if mode == "check" {
		timeout = time.Minute
		c.Lookback = 5
	}
	if mode == "history" {
		timeout = 12 * time.Hour
		c.Lookback = 0
	}
	ctx, cancel := context.WithTimeout(a.ctx, timeout)
	a.collectCancel, a.collectSource, a.collectRunID = cancel, s.ID, id
	a.wg.Add(1)
	go func() {
		defer a.wg.Done()
		defer cancel()
		run := collectRun{ID: id, Mode: mode, Status: "running"}
		a.runCollection(ctx, c, s, &run)
		a.notifyCollection(c, run)
		a.mu.Lock()
		defer a.mu.Unlock()
		a.collectCancel, a.collectSource, a.collectRunID = nil, 0, 0
		run.Finished = time.Now().Unix()
		_ = a.persistRun(&run)
	}()
	return id, nil
}

func (a *App) persistRun(v *collectRun) error {
	_, e := a.db.Exec("UPDATE collect_runs SET finished=?,status=?,checked=?,found=?,saved=?,skipped=?,failed=?,message=? WHERE id=?", v.Finished, v.Status, v.Checked, v.Found, v.Saved, v.Skipped, v.Failed, v.Message, v.ID)
	return e
}
