package app

import (
	"net/http"
	"strings"
)

type galleryVideo struct {
	collectItem
	SavedAt  int64  `json:"savedAt"`
	Provider string `json:"provider"`
	Task     string `json:"task"`
}

// One row per saved file. Repeated checks, previews and skipped copies are
// shown in the run log only. Older imports may have no individual run item.
const galleryFrom = `
 FROM collect_clips c
 LEFT JOIN videos v ON v.source_id=c.source_id AND v.file_key=c.file_key
 LEFT JOIN collect_runs r ON r.id=(
   SELECT i.run_id FROM collect_items i JOIN collect_runs t ON t.id=i.run_id
   WHERE i.status='saved' AND i.file_key=c.file_key AND t.source_id=c.source_id
   ORDER BY i.run_id DESC LIMIT 1
 )
 WHERE (v.id IS NULL OR (v.hidden=0 AND v.available=1))`

func (a *App) collectedVideos(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	before := intParam(q.Get("before"), 0)
	task := intParam(q.Get("task"), 0)
	term := strings.TrimSpace(q.Get("q"))
	if len(term) > 300 {
		writeError(w, 400, "invalid_filter", "搜索词过长")
		return
	}
	from := galleryFrom
	var args []any
	if task > 0 {
		from += " AND r.task_id=?"
		args = append(args, task)
	}
	if term != "" {
		from += " AND instr(lower(c.caption||' '||c.post_id||' '||c.file_key),lower(?))>0"
		args = append(args, term)
	}
	var count, bytes int64
	if err := a.db.QueryRow("SELECT count(*),COALESCE(sum(COALESCE(NULLIF(c.size,0),v.size,0)),0)"+from, args...).Scan(&count, &bytes); err != nil {
		fail(w, err)
		return
	}
	if before > 0 {
		from += " AND c.rowid<?"
		args = append(args, before)
	}
	const limit = 24
	rows, err := a.db.Query(`SELECT c.rowid,c.provider,c.post_id,c.num,c.caption,c.file_key,
  COALESCE(NULLIF(c.size,0),v.size,0),COALESCE(v.id,0),COALESCE(v.cover,''),COALESCE(v.duration,0),
  COALESCE(NULLIF(r.finished,0),r.started,v.indexed_at,0),COALESCE(r.name,'')`+from+" ORDER BY c.rowid DESC LIMIT ?", append(args, limit+1)...)
	if err != nil {
		fail(w, err)
		return
	}
	defer rows.Close()
	items := []galleryVideo{}
	for rows.Next() {
		var v galleryVideo
		var caption string
		if err = rows.Scan(&v.ID, &v.Provider, &v.Post, &v.Num, &caption, &v.File, &v.Size, &v.VideoID, &v.Cover, &v.Duration, &v.SavedAt, &v.Task); err != nil {
			fail(w, err)
			return
		}
		v.Title = clipTitle(bookmark{Caption: caption, Post: v.Post, Num: v.Num})
		v.Status = "saved"
		if v.Cover != "" {
			v.Cover = "/api/videos/" + itoa(v.VideoID) + "/cover"
		}
		items = append(items, v)
	}
	if err = rows.Err(); err != nil {
		fail(w, err)
		return
	}
	jsonOK(w, map[string]any{"items": items[:min(limit, len(items))], "more": len(items) > limit, "total": count, "bytes": bytes})
}
