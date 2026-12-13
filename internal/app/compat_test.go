package app

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestCompatInputRangeAndVisibility(t *testing.T) {
	a := testApp(t)
	s := seedSource(t, a)
	if err := os.WriteFile(filepath.Join(s.Root, "clip.mp4"), []byte("0123456789"), 0600); err != nil {
		t.Fatal(err)
	}
	mustExec(t, a, `INSERT INTO videos(source_id,file_key,title,duration,size,modified,indexed_at) VALUES(1,'clip.mp4','clip.mp4',10,10,1,1)`)
	const path = "/api/videos/1/play?compat=1"
	for _, start := range []string{"-1", "NaN", "Inf", "10", "oops"} {
		if w := request(t, a, "GET", path+"&start="+start, nil); w.Code != 400 {
			t.Errorf("accepted invalid position %q: %d", start, w.Code)
		}
	}
	if w := request(t, a, "HEAD", path, nil); w.Code != 200 || w.Header().Get("Content-Type") != "video/mp4" || w.Body.Len() != 0 {
		t.Fatal("unexpected compatibility HEAD response")
	}
	input, closeInput, err := a.compatInput(1, "test")
	if err != nil {
		t.Fatal(err)
	}
	defer closeInput()
	check := func(url string, code int, body string) {
		t.Helper()
		req, _ := http.NewRequest("GET", url, nil)
		req.Header.Set("Range", "bytes=-3")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != code || (body != "" && string(b) != body) {
			t.Errorf("unexpected range response: %d, %v", resp.StatusCode, err)
		}
	}
	check(input+"?compat=1", 206, "789")
	check(input+"/other", 404, "")
	mustExec(t, a, `UPDATE videos SET hidden=1`)
	check(input, 404, "")
	if w := request(t, a, "GET", path, nil); w.Code != 404 {
		t.Fatal("hidden item accepted for conversion")
	}
}

func TestCompatDisconnectReleasesEncoder(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg unavailable")
	}
	a := testApp(t)
	s := seedSource(t, a)
	file := filepath.Join(s.Root, "clip.mp4")
	if b, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=12", "-t", "30", "-c:v", "mpeg4", file).CombinedOutput(); err != nil {
		t.Fatal(string(b))
	}
	mustExec(t, a, `INSERT INTO videos(source_id,file_key,title,duration,size,modified,indexed_at) VALUES(1,'clip.mp4','clip.mp4',30,1,1,1)`)
	server := httptest.NewServer(a.Handler())
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", server.URL+"/api/videos/1/play?compat=1&start=12", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var header [8]byte
	if _, err := io.ReadFull(resp.Body, header[:]); err != nil || resp.StatusCode != 200 || string(header[4:]) != "ftyp" {
		t.Fatalf("missing fragmented MP4: %d, %v", resp.StatusCode, err)
	}
	if len(a.transcodeGate) != 1 {
		t.Fatal("active conversion did not occupy the encoder")
	}
	cancel()
	select {
	case a.transcodeGate <- struct{}{}:
		<-a.transcodeGate
	case <-time.After(3 * time.Second):
		t.Fatal("encoder still busy after disconnect")
	}
}
