package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mytiktok/internal/xmedia"
	"net/http"
	"net/url"
	"time"
)

type collectionPreview struct {
	run, task, source int64
	aliasID           int64
	provider          string
	expires           time.Time
	items             []bookmark
}
type collectItem struct {
	ID       int64   `json:"id"`
	Post     string  `json:"post"`
	Num      int     `json:"num"`
	Title    string  `json:"title"`
	Author   string  `json:"author"`
	Cover    string  `json:"cover"`
	Status   string  `json:"status"`
	Message  string  `json:"message"`
	Size     int64   `json:"size"`
	Duration float64 `json:"duration"`
	File     string  `json:"file"`
	VideoID  int64   `json:"videoId"`
}

var errSelection = errors.New("选择无效或预览已过期，请重新读取收藏")

func clipTitle(b bookmark) string {
	title := xmedia.Caption(b.Caption)
	if title == "" {
		title = xmedia.Fallback(b.Post, b.Num)
	}
	if len([]rune(title)) > 160 {
		title = string([]rune(title)[:160]) + "…"
	}
	return title
}

// A client can only select indices from its task's current server-side snapshot.
// No credentials or signed media URLs enter the browser or the run history.
func (a *App) selectedBookmarks(task int64, opts runOptions) ([]bookmark, error) {
	p := a.previews[task]
	if p == nil || p.run != opts.PreviewID || time.Now().After(p.expires) || len(opts.Items) == 0 || len(opts.Items) > len(p.items) {
		return nil, errSelection
	}
	seen := map[int]bool{}
	var out []bookmark
	for _, i := range opts.Items {
		if i < 1 || i > len(p.items) || seen[i] {
			return nil, errSelection
		}
		seen[i] = true
		out = append(out, p.items[i-1])
	}
	return out, nil
}
func (a *App) preview(run int64) *collectionPreview {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, p := range a.previews {
		if p.run == run && time.Now().Before(p.expires) {
			return p
		}
	}
	return nil
}
func (a *App) collectItems(w http.ResponseWriter, r *http.Request) {
	run := pathID(r)
	after := int64(intParam(r.URL.Query().Get("after"), 0))
	items := []collectItem{}
	const page = 50
	if p := a.preview(run); p != nil {
		if after > int64(len(p.items)) {
			writeError(w, 400, "selection", errSelection.Error())
			return
		}
		for i := after; i < int64(len(p.items)) && len(items) < page; i++ {
			b := p.items[i]
			item := collectItem{ID: i + 1, Title: clipTitle(b), Post: b.Post, Num: b.Num, Author: b.Author, Status: "pending", Duration: b.Duration}
			if b.Thumbnail != "" {
				item.Cover = fmt.Sprintf("/api/collect/runs/%d/thumbnail/%d", run, i+1)
			}
			e := a.db.QueryRow("SELECT COALESCE((SELECT size FROM collect_clips WHERE provider=? AND source_id IN (?,?) AND post_id=? AND num=?),-1)", a.platform(p.provider), p.source, p.aliasID, b.Post, b.Num).Scan(&item.Size)
			if e != nil {
				fail(w, e)
				return
			}
			if item.Size >= 0 {
				item.Status = "skipped"
			} else {
				item.Size = 0
			}
			items = append(items, item)
		}
		jsonOK(w, map[string]any{"items": items, "more": int(after)+len(items) < len(p.items), "expires": p.expires.Unix()})
		return
	}
	var mode string
	if e := a.db.QueryRow("SELECT mode FROM collect_runs WHERE id=?", run).Scan(&mode); e != nil {
		fail(w, e)
		return
	}
	if mode == "preview" {
		writeError(w, 410, "expired", errSelection.Error())
		return
	}
	rows, e := a.db.Query(`SELECT i.id,i.post_id,i.num,i.title,i.author,i.file_key,i.status,i.message,
 COALESCE(NULLIF(i.size,0),v.size,0),COALESCE(v.duration,0),COALESCE(v.id,0),COALESCE(v.cover,'')
 FROM collect_items i JOIN collect_runs r ON i.run_id=r.id
 LEFT JOIN videos v ON i.status IN ('saved','skipped') AND v.source_id=r.source_id AND v.file_key=i.file_key AND v.available=1
 WHERE i.run_id=? AND i.id>? ORDER BY i.id LIMIT ?`, run, after, page+1)
	if e != nil {
		fail(w, e)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var it collectItem
		if e = rows.Scan(&it.ID, &it.Post, &it.Num, &it.Title, &it.Author, &it.File, &it.Status, &it.Message, &it.Size, &it.Duration, &it.VideoID, &it.Cover); e != nil {
			fail(w, e)
			return
		}
		if it.Cover != "" {
			it.Cover = "/api/videos/" + itoa(it.VideoID) + "/cover"
		}
		if it.Title == it.Author+" · "+it.Post {
			it.Title = ""
		}
		it.Title = clipTitle(bookmark{Caption: it.Title, Post: it.Post, Num: it.Num})
		items = append(items, it)
	}
	if e = rows.Err(); e != nil {
		fail(w, e)
		return
	}
	jsonOK(w, map[string]any{"items": items[:min(len(items), page)], "more": len(items) > page})
}

func (a *App) previewCover(w http.ResponseWriter, r *http.Request) {
	p := a.preview(pathID(r))
	index := intParam(r.PathValue("item"), 0)
	if p == nil || index < 1 || index > len(p.items) || a.providers[p.provider].thumbnail == nil {
		http.NotFound(w, r)
		return
	}
	data, e := a.providers[p.provider].thumbnail(r.Context(), p.items[index-1].Thumbnail)
	if e != nil {
		http.NotFound(w, r)
		return
	}
	kind := http.DetectContentType(data)
	if kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", kind)
	_, _ = w.Write(data)
}

func (a *App) xThumbnail(ctx context.Context, raw string) ([]byte, error) {
	u, e := url.Parse(raw)
	if e != nil || u.Host != "pbs.twimg.com" || u.Scheme != "https" || u.User != nil {
		return nil, errVideo
	}
	proxy, e := a.proxyURL()
	if e != nil {
		return nil, e
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = http.ProxyURL(proxy)
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	u.RawQuery = "name=small"
	req, e := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if e != nil {
		return nil, e
	}
	resp, e := client.Do(req)
	if e != nil {
		return nil, e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errVideo
	}
	data, e := io.ReadAll(io.LimitReader(resp.Body, (3<<20)+1))
	if e != nil || len(data) > 3<<20 {
		return nil, errVideo
	}
	return data, nil
}
