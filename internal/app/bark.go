package app

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type notice struct{ kind, scope, body string }
type barkSettings struct {
	Enabled    bool   `json:"enabled"`
	Configured bool   `json:"configured"`
	Auth       bool   `json:"auth"`
	Collection bool   `json:"collection"`
	Sync       bool   `json:"sync"`
	LastResult string `json:"lastResult"`
	LastAt     int64  `json:"lastAt"`
	secret     []byte
}

func (a *App) barkConfig() (barkSettings, error) {
	var b barkSettings
	e := a.db.QueryRow("SELECT secret,enabled,auth,collection,sync,last_result,last_at FROM notify_bark WHERE id=1").Scan(&b.secret, &b.Enabled, &b.Auth, &b.Collection, &b.Sync, &b.LastResult, &b.LastAt)
	if errors.Is(e, sql.ErrNoRows) {
		return barkSettings{Auth: true, Collection: true, Sync: true}, nil
	}
	b.Configured = len(b.secret) > 0
	return b, e
}
func (a *App) barkRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/notifications/bark", func(w http.ResponseWriter, r *http.Request) {
		b, e := a.barkConfig()
		if e != nil {
			fail(w, e)
			return
		}
		jsonOK(w, b)
	})
	m.HandleFunc("PUT /api/notifications/bark", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Enabled    bool   `json:"enabled"`
			Auth       bool   `json:"auth"`
			Collection bool   `json:"collection"`
			Sync       bool   `json:"sync"`
			Key        string `json:"key"`
		}
		if !decode(w, r, &in) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		b, e := a.barkConfig()
		if e != nil {
			fail(w, e)
			return
		}
		if key := strings.TrimSpace(in.Key); key != "" {
			if len(key) > 256 || strings.ContainsAny(key, "/?# :\r\n\t") {
				writeError(w, 400, "invalid_key", "请只填写 Bark 设备密钥，不含服务器地址")
				return
			}
			b.secret, e = a.sealSecret([]byte(key))
			if e != nil {
				fail(w, e)
				return
			}
		}
		if len(b.secret) == 0 {
			writeError(w, 400, "missing_key", "请填写 Bark 设备密钥")
			return
		}
		_, e = a.db.Exec(`INSERT INTO notify_bark(id,secret,enabled,auth,collection,sync) VALUES(1,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET secret=excluded.secret,enabled=excluded.enabled,auth=excluded.auth,collection=excluded.collection,sync=excluded.sync,
   last_result=CASE WHEN secret=excluded.secret THEN last_result ELSE '' END,last_at=CASE WHEN secret=excluded.secret THEN last_at ELSE 0 END`, b.secret, in.Enabled, in.Auth, in.Collection, in.Sync)
		if e != nil {
			fail(w, e)
			return
		}
		jsonOK(w, map[string]bool{"ok": true})
	})
	m.HandleFunc("DELETE /api/notifications/bark", func(w http.ResponseWriter, r *http.Request) {
		if _, e := a.db.Exec("DELETE FROM notify_bark; DELETE FROM notify_cooldown"); e != nil {
			fail(w, e)
			return
		}
		jsonOK(w, map[string]bool{"ok": true})
	})
	m.HandleFunc("POST /api/notifications/bark/test", func(w http.ResponseWriter, r *http.Request) {
		b, e := a.barkConfig()
		if e != nil || !b.Configured {
			writeError(w, 400, "unconfigured", "请先保存 Bark 配置")
			return
		}
		if !a.sendBark(r.Context(), b, "测试通知", "MyTiktok 消息推送已连接。") {
			writeError(w, 502, "delivery_failed", "发送失败，请检查设备密钥和 Bark 服务")
			return
		}
		jsonOK(w, map[string]bool{"ok": true})
	})
}
func (a *App) sendBark(ctx context.Context, b barkSettings, title, body string) bool {
	ok := a.deliverBark(ctx, b.secret, title, body)
	result := "推送成功"
	if !ok {
		result = "推送失败，请检查设备密钥和服务器"
	}
	_, _ = a.db.Exec("UPDATE notify_bark SET last_at=unixepoch(),last_result=? WHERE secret=?", result, b.secret)
	return ok
}

func (a *App) deliverBark(ctx context.Context, secret []byte, title, body string) bool {
	key, e := a.openSecret(secret)
	if e != nil {
		return false
	}
	host := strings.TrimRight(a.cfg.BarkServer, "/")
	if host == "" {
		host = "https://api.day.app"
	}
	u, e := url.Parse(host)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && u.Scheme != "http") {
		return false
	}
	payload, _ := json.Marshal(map[string]string{"device_key": string(key), "title": "MyTiktok · " + title, "body": body, "group": "MyTiktok"})
	req, e := http.NewRequestWithContext(ctx, "POST", host+"/push", bytes.NewReader(payload))
	if e != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, e := client.Do(req)
	if e != nil {
		return false
	}
	defer resp.Body.Close()
	var out struct {
		Code int `json:"code"`
	}
	return resp.StatusCode == 200 && json.NewDecoder(io.LimitReader(resp.Body, 16384)).Decode(&out) == nil && out.Code == 200
}

func (a *App) notifyCollection(c collection, r collectRun) {
	label := "采集任务 #" + itoa(c.ID)
	if r.problem == "auth" {
		a.notify(notice{"auth", "collect-" + itoa(c.ID), label + " 的登录已失效或受限。请更新凭证并重新开启定时。"})
	} else if r.Status == "failed" || r.Status == "partial" {
		a.notify(notice{"collection", itoa(c.ID), label + " 未全部完成。请在采集记录中查看详情。"})
	}
}

func (a *App) notify(n notice) {
	select {
	case a.barkQueue <- n:
	default:
	}
}
func (a *App) notifier() {
	defer a.wg.Done()
	for {
		select {
		case <-a.ctx.Done():
			return
		case n := <-a.barkQueue:
			a.dispatchNotice(n)
		}
	}
}
func (a *App) dispatchNotice(n notice) {
	b, e := a.barkConfig()
	if e != nil || !b.Enabled {
		return
	}
	title := ""
	switch {
	case n.kind == "auth" && b.Auth:
		title = "登录异常"
	case n.kind == "collection" && b.Collection:
		title = "采集失败"
	case n.kind == "sync" && b.Sync:
		title = "115 同步失败"
	default:
		return
	}
	event := n.kind + "/" + n.scope
	var last int64
	e = a.db.QueryRow("SELECT sent FROM notify_cooldown WHERE event=?", event).Scan(&last)
	if e != nil && !errors.Is(e, sql.ErrNoRows) || time.Now().Unix()-last < 1800 {
		return
	}
	if a.sendBark(a.ctx, b, title, n.body) {
		_, _ = a.db.Exec("INSERT INTO notify_cooldown(event,sent) VALUES(?,unixepoch()) ON CONFLICT(event) DO UPDATE SET sent=excluded.sent", event)
	}
}
