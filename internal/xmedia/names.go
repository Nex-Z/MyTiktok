// Package xmedia supplies the same caption and file naming rules to the
// collector and the offline migration of previously saved videos.
package xmedia

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

var forbidden = strings.NewReplacer(
	"/", "／", "\\", "＼", ":", "：", "*", "＊", "?", "？", "\"", "＂",
	"<", "＜", ">", "＞", "|", "｜",
)
var device = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *($|\.)`)

func Caption(text string) string {
	fields := strings.Fields(text)
	parts := fields[:0]
	for _, word := range fields {
		if !strings.HasPrefix(word, "https://t.co/") && !strings.HasPrefix(word, "http://t.co/") {
			parts = append(parts, word)
		}
	}
	return strings.Join(parts, " ")
}

func Fallback(post string, num int) string {
	return "视频 " + post[max(0, len(post)-6):] + " · " + strconv.Itoa(num)
}

// Name returns a single portable MP4 basename. Keep the identity in the
// database, adding it to the filename only to disambiguate an existing name.
func Name(text, post string, num int, collision bool) string {
	if id, err := strconv.ParseUint(post, 10, 64); err != nil || id == 0 || num < 1 || num > 100 {
		return ""
	}
	title := strings.Map(func(r rune) rune {
		switch {
		case unicode.IsControl(r):
			return ' '
		case unicode.Is(unicode.Bidi_Control, r), r == '\ufeff', r == '\u200b':
			return -1
		}
		return r
	}, text)
	title = strings.Trim(forbidden.Replace(Caption(title)), " .")
	suffix := ""
	if title == "" {
		title = Fallback(post, num)
	} else if num > 1 {
		suffix = " (" + strconv.Itoa(num) + ")"
	}
	if device.MatchString(title) {
		title = "_" + title
	}
	if collision {
		suffix = " [" + post + "_" + strconv.Itoa(num) + "]"
	}
	suffix += ".mp4"
	const maxBytes = 240
	if len(title)+len(suffix) > maxBytes {
		n := maxBytes - len(suffix) - len("…")
		for !utf8.RuneStart(title[n]) {
			n--
		}
		title = strings.TrimRight(title[:n], " .\u200d") + "…"
	}
	return title + suffix
}
