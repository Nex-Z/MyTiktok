package app

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"mytiktok/internal/xmedia"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type clipFetcher func(context.Context, string, *os.File) error

func isCollectTemp(name string) bool {
	return strings.HasPrefix(name, ".xcollect-") && strings.HasSuffix(name, ".part")
}

var (
	errVideo    = errors.New("视频暂不可用或未通过 MP4 校验")
	errWrite    = errors.New("无法写入媒体目录，请检查权限、剩余空间或同名文件")
	errFetch    = errors.New("网络错误或视频服务暂不可用")
	errConflict = errors.New("已有同名文件，已保留原文件，请核对")
)

func clipURL(u *url.URL) bool {
	return u != nil && u.Scheme == "https" && u.Host == "video.twimg.com" && u.User == nil && strings.HasSuffix(strings.ToLower(u.Path), ".mp4")
}

func (a *App) downloadClip(ctx context.Context, raw string, file *os.File) error {
	proxy, e := a.proxyURL()
	if e != nil {
		return e
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = http.ProxyURL(proxy)
	tr.ResponseHeaderTimeout = 30 * time.Second
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, Timeout: 30 * time.Minute, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 4 || !clipURL(r.URL) {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	req, e := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if e != nil || !clipURL(req.URL) {
		return errVideo
	}
	resp, e := client.Do(req)
	if e != nil {
		return errFetch
	}
	defer resp.Body.Close()
	if resp.StatusCode == 429 {
		return errCollectRate
	}
	if resp.StatusCode >= 500 {
		return errFetch
	}
	if resp.StatusCode != 200 || resp.ContentLength == 0 {
		return errVideo
	}
	n, e := io.Copy(file, resp.Body)
	var fileErr *os.PathError
	if errors.As(e, &fileErr) {
		return errWrite
	}
	if e != nil || (resp.ContentLength > 0 && n != resp.ContentLength) {
		return errFetch
	}
	return nil
}

// Only publish complete, probed videos. Link is atomic and cannot replace a user's file.
func (a *App) saveClip(ctx context.Context, root *os.Root, key, raw string, fetch clipFetcher) error {
	key = filepath.FromSlash(key)
	dir := filepath.Dir(key)
	if e := root.MkdirAll(dir, 0755); e != nil {
		return errWrite
	}
	if _, e := root.Lstat(key); e == nil {
		return errConflict
	} else if !os.IsNotExist(e) {
		return errWrite
	}
	tmp := filepath.Join(dir, ".xcollect-"+token()+".part")
	f, e := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0644)
	if e != nil {
		return errWrite
	}
	defer root.Remove(tmp)
	defer f.Close()
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			if e = sleep(ctx, time.Duration(attempt)*3*time.Second); e != nil {
				return e
			}
			if f.Truncate(0) != nil {
				return errWrite
			}
			if _, e = f.Seek(0, io.SeekStart); e != nil {
				return errWrite
			}
		}
		e = fetch(ctx, raw, f)
		if !errors.Is(e, errFetch) {
			break
		}
	}
	if e != nil {
		return e
	}
	if _, e = f.Seek(0, io.SeekStart); e != nil {
		return errWrite
	}
	// Force the MP4 demuxer and pipe protocol so the probe cannot follow remote playlists.
	probeCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(probeCtx, "ffprobe", "-v", "error", "-protocol_whitelist", "pipe", "-f", "mov", "-select_streams", "v:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", "pipe:0")
	cmd.Stdin = f
	out, e := cmd.Output()
	if e != nil || strings.TrimSpace(string(out)) != "video" {
		return errVideo
	}
	if f.Close() != nil {
		return errWrite
	}
	if e = ctx.Err(); e != nil {
		return e
	}
	if e = root.Link(tmp, key); os.IsExist(e) {
		return errConflict
	} else if e != nil {
		return errWrite
	}
	return nil
}

// Parent and nested media sources store paths relative to different roots.
func xRelativeKey(inX bool, key string) string {
	name := strings.TrimPrefix(key, "X/")
	if inX {
		return name
	}
	return "X/" + name
}

func (a *App) xNameTaken(root *os.Root, c collection, key string) (bool, error) {
	if _, err := root.Lstat(filepath.FromSlash(key)); err == nil {
		return true, nil
	} else if !os.IsNotExist(err) {
		return false, errWrite
	}
	var taken bool
	err := a.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM collect_clips WHERE
		(source_id=? AND file_key=? COLLATE NOCASE) OR
		(source_id=? AND file_key=? COLLATE NOCASE))`,
		c.SourceID, key, c.aliasID, xRelativeKey(!c.inXFolder, key)).Scan(&taken)
	return taken, err
}

func (a *App) collectOne(ctx context.Context, root *os.Root, c collection, b bookmark, v *collectRun) error {
	provider := a.providers[c.Provider]
	key, e := provider.key(b)
	if e != nil {
		return e
	}
	if c.inXFolder {
		key = strings.TrimPrefix(key, "X/")
	}
	var existing string
	var knownSource int64
	var size int64
	platform := a.platform(c.Provider)
	e = a.db.QueryRow("SELECT source_id,file_key,size FROM collect_clips WHERE source_id IN (?,?) AND provider=? AND post_id=? AND num=?", c.SourceID, c.aliasID, platform, b.Post, b.Num).Scan(&knownSource, &existing, &size)
	state := "downloading"
	conflict := false
	if e == nil {
		state = "skipped"
		key = existing
		if knownSource != c.SourceID {
			key = xRelativeKey(c.inXFolder, existing)
		}
		v.Skipped++
	} else if !errors.Is(e, sql.ErrNoRows) {
		return e
	} else if platform == "x" {
		taken, err := a.xNameTaken(root, c, key)
		if err != nil {
			return err
		}
		if taken {
			key = xRelativeKey(c.inXFolder, xmedia.Name(b.Caption, b.Post, b.Num, true))
			if taken, err = a.xNameTaken(root, c, key); err != nil {
				return err
			}
			conflict = taken
		}
	}
	result, e := a.db.Exec("INSERT INTO collect_items(run_id,post_id,num,title,author,file_key,size,status,message) VALUES(?,?,?,?,?,?,?,?,?)", v.ID, b.Post, b.Num, clipTitle(b), b.Author, key, size, state, "")
	if e != nil || state == "skipped" {
		return e
	}
	id, _ := result.LastInsertId()
	v.Message = "正在下载 " + clipTitle(b)
	if e = a.persistRun(v); e != nil {
		return e
	}
	if conflict {
		e = errConflict
	} else {
		e = a.saveClip(ctx, root, key, b.URL, provider.fetch)
	}
	if e != nil {
		state, msg := "failed", "文件保存失败"
		if ctx.Err() != nil {
			state, msg = "canceled", "下载中断"
		} else {
			v.Failed++
			if errors.Is(e, errVideo) || errors.Is(e, errConflict) || errors.Is(e, errWrite) || errors.Is(e, errFetch) || errors.Is(e, errCollectRate) {
				msg = e.Error()
			}
			v.Message = b.Post + " · " + msg
		}
		if _, err := a.db.Exec("UPDATE collect_items SET status=?,message=? WHERE id=?", state, msg, id); err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if errors.Is(e, errVideo) || errors.Is(e, errFetch) || errors.Is(e, errConflict) {
			return nil
		}
		return e
	}
	info, e := root.Stat(filepath.FromSlash(key))
	if e != nil {
		return errWrite
	}
	v.Saved++
	v.Message = ""
	tx, e := a.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	_, e = tx.Exec("INSERT INTO collect_clips(source_id,provider,post_id,num,file_key,author,caption,bookmarked,size) VALUES(?,?,?,?,?,?,?,?,?)", c.SourceID, platform, b.Post, b.Num, key, b.Author, b.Caption, b.Bookmarked, info.Size())
	if e != nil {
		return e
	}
	if _, e = tx.Exec("UPDATE collect_items SET status='saved',size=? WHERE id=?", info.Size(), id); e != nil {
		return e
	}
	return tx.Commit()
}

func (a *App) runCollection(ctx context.Context, c collection, s Source, v *collectRun) {
	v.Status = "failed"
	v.Message = errWrite.Error()
	rel, e := filepath.Rel(a.cfg.MediaRoot, s.Root)
	if e != nil || !filepath.IsLocal(rel) {
		return
	}
	base, e := os.OpenRoot(a.cfg.MediaRoot)
	if e != nil {
		return
	}
	defer base.Close()
	root, e := base.OpenRoot(rel)
	if e != nil {
		return
	}
	defer root.Close()
	v.Status = "running"
	v.Message = ""
	lastFailure := ""
	preview := &collectionPreview{run: v.ID, task: c.ID, provider: c.Provider, source: c.SourceID, aliasID: c.aliasID}
	consume := func(b bookmark) error {
		if e := ctx.Err(); e != nil {
			return e
		}
		if b.Checked > 0 {
			v.Checked = b.Checked
			if v.Checked == 1 || v.Checked%10 == 0 {
				return a.persistRun(v)
			}
			return nil
		}
		v.Found++
		if v.Mode == "check" {
			return nil
		}
		if v.Mode == "preview" {
			if _, err := a.providers[c.Provider].key(b); err != nil {
				return err
			}
			preview.items = append(preview.items, b)
			return nil
		}
		before := v.Failed
		e := a.collectOne(ctx, root, c, b, v)
		if v.Failed > before {
			lastFailure = v.Message
		}
		if e != nil {
			return e
		}
		return a.persistRun(v)
	}
	var err error
	if v.Mode == "selected" {
		for _, b := range c.selection {
			v.Checked++
			if err = consume(b); err != nil {
				break
			}
		}
	} else {
		err = a.providers[c.Provider].read(ctx, c, consume)
	}
	v.Status = "completed"
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		v.Status = "canceled"
		v.Message = "已停止，保留下载完成的视频"
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		v.Status = "failed"
		v.Message = "采集超时，重试时会跳过已下载的视频"
	case err != nil:
		v.Status = "failed"
		v.Message = "采集失败，请检查存储空间与服务配置"
		for _, known := range []error{errCollectRead, errCollectLogin, errCollectRate, errCollectProxy, errWrite, errLikesUser} {
			if errors.Is(err, known) {
				v.Message = known.Error()
			}
		}
		if errors.Is(err, errCollectLogin) || errors.Is(err, errCollectRate) {
			_, _ = a.db.Exec("UPDATE collect_tasks SET enabled=0 WHERE id=?", c.ID)
			if errors.Is(err, errCollectLogin) {
				v.problem = "auth"
			}
			v.Message += "，定时采集已暂停"
		}
	case v.Failed > 0:
		v.Status = "partial"
		v.Message = "最近失败 " + lastFailure
	case v.Checked == 0:
		v.Status = "empty"
		v.Message = "没有读到收藏，请检查收藏列表和登录状态"
		if c.Provider == "x-likes" {
			v.Message = "没有读到喜欢的帖子，请确认用户名与登录账号一致，并检查「喜欢」列表"
		}
	case v.Mode == "preview":
		if len(preview.items) == 0 {
			v.Message = "当前范围内没有可选视频"
			break
		}
		preview.expires = time.Now().Add(30 * time.Minute)
		a.mu.Lock()
		a.previews[c.ID] = preview
		a.mu.Unlock()
		v.Message = "预览已就绪，30 分钟内可勾选下载"
	case v.Mode == "check":
		v.Message = "收藏读取正常，本次未下载"
		if c.Provider == "x-likes" {
			v.Message = "喜欢列表读取正常，本次未下载"
		}
	default:
		v.Message = "采集完成"
	}
	if v.Saved > 0 && a.ctx.Err() == nil {
		v.Message += " · " + a.scanAfterUpload(rel)
	}
}
