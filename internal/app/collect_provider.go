package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

// Adapters translate remote errors into these safe categories. Do not surface
// raw upstream errors, which can contain credentials or signed URLs.
var (
	errCollectLogin = errors.New("登录已失效或访问受限，请检查账号并更新凭证")
	errCollectRate  = errors.New("请求受限，请稍后再试或延长采集间隔")
	errCollectRead  = errors.New("无法读取列表，请检查网络、代理、登录状态和采集器版本")
	errLikesUser    = errors.New("找不到 X 账号，请检查本人的 @用户名")
	errCollectProxy = errors.New("代理配置无效，请配置 HTTP 或 HTTPS 代理地址")
)

type providerInfo struct {
	ID         string `json:"id"`
	Platform   string `json:"platform"`
	Name       string `json:"name"`
	Scope      string `json:"scope"`
	Credential string `json:"credential"`
	Hint       string `json:"hint"`
	Available  bool   `json:"available"`
}

// Adapters own upstream credentials, enumeration, URL trust rules and file naming.
// The scheduler and the library only work with the stable (post, num) media identity.
type collectProvider struct {
	available func() bool
	info      providerInfo
	validate  func(string, string) ([]byte, error)
	read      func(context.Context, collection, func(bookmark) error) error
	fetch     clipFetcher
	key       func(bookmark) (string, error)
	thumbnail func(context.Context, string) ([]byte, error)
}

func (a *App) collectionProviders() map[string]*collectProvider {
	bookmarks := collectProvider{
		available: func() bool {
			_, e := exec.LookPath(a.cfg.CollectorPython)
			return e == nil && a.cfg.CollectorPython != ""
		},
		info:     providerInfo{ID: "x", Platform: "x", Name: "X · 我的书签", Scope: "书签文件夹 ID", Credential: "X Cookie", Hint: "auth_token=…; ct0=…"},
		validate: validateX, read: a.galleryBookmarks, fetch: a.downloadClip, key: bookmark.fileKey, thumbnail: a.xThumbnail,
	}
	likes := bookmarks
	likes.info.ID, likes.info.Name, likes.info.Scope = "x-likes", "X · 我的喜欢", "我的 X 用户名"
	likes.validate = validateLikes
	return map[string]*collectProvider{"x": &bookmarks, "x-likes": &likes}
}

// Different lists on a platform share a media identity and file layout.
func (a *App) platform(id string) string {
	if p := a.providers[id]; p != nil && p.info.Platform != "" {
		return p.info.Platform
	}
	return id
}
func (a *App) providerInfo(id string) providerInfo {
	p := a.providers[id]
	if p == nil {
		return providerInfo{ID: id, Name: id}
	}
	info := p.info
	if p.available != nil {
		info.Available = p.available()
	}
	return info
}

var xHandle = regexp.MustCompile(`^@?[a-zA-Z0-9_]{1,15}$`)

func validateLikes(scope, value string) ([]byte, error) {
	if !xHandle.MatchString(scope) {
		return nil, errors.New("请输入本人的 X 用户名，例如 @your_name，请勿填写昵称或网址")
	}
	return validateX("", value)
}

func validateX(scope, value string) ([]byte, error) {
	if scope != "" {
		id, e := strconv.ParseUint(scope, 10, 64)
		if e != nil || id == 0 {
			return nil, errors.New("书签文件夹 ID 应为正整数，留空表示全部书签")
		}
	}
	if value == "" {
		return nil, nil
	}
	parsed, e := http.ParseCookie(strings.TrimSpace(value))
	selected := map[string]string{}
	for _, v := range parsed {
		if v.Name == "auth_token" || v.Name == "ct0" {
			selected[v.Name] = v.Value
		}
	}
	if e != nil || selected["auth_token"] == "" || selected["ct0"] == "" {
		return nil, errors.New("请检查 X Cookie，需包含 auth_token 和 ct0")
	}
	return json.Marshal(selected)
}
