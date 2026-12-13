package app

import (
	"context"
	"io"
	"math"
	"net"
	"net/http"
	"os/exec"
	"strconv"
	"time"
)

// Give FFmpeg seekable access to exactly one authorized video. Using the
// existing Range handler also keeps cloud URLs and cookies out of argv and
// handles MP4 files with the index at the end without staging a full copy.
func (a *App) compatInput(id int64, ua string) (string, func(), error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", nil, err
	}
	path := "/" + token()
	server := &http.Server{
		ReadHeaderTimeout: 5 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != path || (r.Method != "GET" && r.Method != "HEAD") {
				http.NotFound(w, r)
				return
			}
			r.SetPathValue("id", itoa(id))
			r.URL.RawQuery = "proxy=1"
			r.Header.Set("User-Agent", ua)
			a.play(w, r)
		}),
	}
	go server.Serve(ln)
	return "http://" + ln.Addr().String() + path, func() { server.Close() }, nil
}

func compatArgs(input string, start float64) []string {
	return []string{
		"-nostdin", "-v", "error", "-protocol_whitelist", "http,tcp",
		"-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi",
		"-rw_timeout", "30000000", "-readrate", "1.25",
		"-threads", "2", "-ss", strconv.FormatFloat(start, 'f', 3, 64), "-i", input,
		"-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
		"-filter_threads", "1", "-vf", "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
		"-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-tune", "zerolatency",
		"-pix_fmt", "yuv420p", "-crf", "23", "-g", "48", "-c:a", "aac", "-ac", "2", "-b:a", "128k",
		"-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "500000",
		"-f", "mp4", "pipe:1",
	}
}

func (a *App) compatPlayback(w http.ResponseWriter, r *http.Request) {
	v, err := a.video(pathID(r))
	if err != nil {
		fail(w, err)
		return
	}
	if !v.Available || v.Hidden || !isVideo(v.Title) {
		writeError(w, 404, "unavailable", "视频已隐藏或不可用")
		return
	}
	start := 0.0
	if raw := r.URL.Query().Get("start"); raw != "" {
		start, err = strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(start) || math.IsInf(start, 0) || start < 0 ||
			(v.Duration > 0 && start >= v.Duration) || start > 7*24*3600 {
			writeError(w, 400, "invalid_start", "播放位置无效")
			return
		}
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Accept-Ranges", "none")
	if r.Method == http.MethodHead {
		return
	}
	// Leave a short grace period for the previous process to exit on seek.
	select {
	case a.transcodeGate <- struct{}{}:
		defer func() { <-a.transcodeGate }()
	case <-r.Context().Done():
		return
	case <-time.After(2 * time.Second):
		writeError(w, 503, "transcode_busy", "兼容播放正忙，请稍后重试")
		return
	}
	input, closeInput, err := a.compatInput(v.ID, r.UserAgent())
	if err != nil {
		fail(w, err)
		return
	}
	defer closeInput()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(a.ctx, cancel)
	defer stop()
	cmd := exec.CommandContext(ctx, "ffmpeg", compatArgs(input, start)...)
	cmd.Env = append(cmd.Environ(), "no_proxy=127.0.0.1")
	out, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		writeError(w, 503, "transcode_unavailable", "兼容播放不可用")
		return
	}
	defer func() {
		cancel()
		cmd.Wait()
	}()
	var header [8]byte
	if _, err := io.ReadFull(out, header[:]); err != nil {
		writeError(w, 502, "transcode_failed", "视频无法转换，请检查源文件")
		return
	}
	if _, err := w.Write(header[:]); err == nil {
		_, _ = io.Copy(w, out)
	}
}
