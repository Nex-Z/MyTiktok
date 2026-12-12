package xmedia

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestName(t *testing.T) {
	for _, tc := range []struct{ text, expected string }{
		{"原帖 标题\n第二行 🌙 https://t.co/abc", "原帖 标题 第二行 🌙.mp4"},
		{" 你好吗?\t下雨了! ", "你好吗？ 下雨了!.mp4"},
		{"../a/b:c*?<>|\\\"", "／a／b：c＊？＜＞｜＼＂.mp4"},
		{"CON", "_CON.mp4"},
		{"...", "视频 456789 · 1.mp4"},
		{"https://t.co/abcd", "视频 456789 · 1.mp4"},
		{"\u202e\u0000", "视频 456789 · 1.mp4"},
	} {
		if got := Name(tc.text, "123456789", 1, false); got != tc.expected {
			t.Errorf("got %q, want %q", got, tc.expected)
		}
	}
	if Name("晚霞", "42", 2, false) != "晚霞 (2).mp4" || Name("晚霞", "42", 2, true) != "晚霞 [42_2].mp4" {
		t.Fatal("suffix")
	}
	if Name("晚霞", "../42", 1, false) != "" {
		t.Fatal("invalid id")
	}
	for _, collision := range []bool{false, true} {
		s := Name(strings.Repeat("春🌷", 130), "9999999999999999999", 3, collision)
		if len(s) > 240 || !utf8.ValidString(s) || !strings.HasSuffix(s, ".mp4") || !strings.Contains(s, "…") {
			t.Fatal(s)
		}
	}
}
