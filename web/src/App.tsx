import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  AlertCircle,
  UserRound,
  RefreshCw,
  Compass,
  Search,
  Film,
  HardDrive,
  LoaderCircle,
  Play,
  X,
  LayoutGrid,
  List,
  ChevronRight,
  Maximize2,
  Folder,
  BookmarkPlus,
} from "lucide-react";
import { api, type Video, type Feed, type Source } from "./api";
import Admin from "./Admin";
import Sync from "./Sync";
import Collect from "./Collect";
import Player from "./Player";
import VideoCollection from "./VideoCollection";
import BrowseFilters, { initialFilters, type Filters } from "./BrowseFilters";

import {
  useNavigation,
  useBackLayer,
  type BrowseTab,
  type Tab,
} from "./useNavigation";
import type { Playback } from "./Player";

const homeFilters = initialFilters("random");
const titles = {
  likes: "喜欢",
  sync: "同步",
  collect: "采集",
  feed: "随心看",
  favorites: "我的收藏",
  history: "最近观看",
  explorer: "文件速览",
  admin: "媒体源",
};
type FolderItem = { name: string; path: string; count: number };

export default function App() {
  const { page, go, restore, setRestore } = useNavigation();
  const { tab, homeBrowse } = page;
  const isHome = tab === "feed" && !homeBrowse;
  const homeQueue = useRef<(Feed & { index: number }) | null>(null);
  const playback = useRef(new Map<number, Playback>());
  const [audioMuted, setAudioMuted] = useState(false);
  const [filtersVisible, setFiltersVisible] = useState(false);
  const [filters, setFilters] = useState<Record<BrowseTab, Filters>>({
    likes: initialFilters("recent"),
    feed: initialFilters("random"),
    favorites: initialFilters("recent"),
    history: initialFilters("recent"),
    explorer: initialFilters("title"),
  });
  const [sources, setSources] = useState<Source[]>([]),
    [items, setItems] = useState<Video[]>([]),
    [next, setNext] = useState(""),
    [total, setTotal] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [toast, setToast] = useState("");
  const [selected, setSelected] = useState<number | null>(null),
    [immersive, setImmersive] = useState(false),
    [muted, setMuted] = useState(true),
    [revision, setRevision] = useState(0),
    [layout, setLayout] = useState<"grid" | "list">("grid"),
    [folders, setFolders] = useState<FolderItem[]>([]),
    [recursive, setRecursive] = useState(false),
    [folderError, setFolderError] = useState("");
  const generation = useRef(0),
    pending = useRef(false),
    wheelGesture = useRef(0),
    lastNavigation = useRef(0),
    loadTrigger = useRef<HTMLDivElement>(null);
  const immersiveRef = useRef<HTMLDivElement>(null);
  const browseTab: BrowseTab =
    tab === "admin" || tab === "sync" || tab === "collect" ? "feed" : tab;
  const f = isHome ? homeFilters : filters[browseTab];
  const folder =
    tab === "explorer" && f.sourceId === page.sourceId ? page.folder : "";
  const notify = useCallback((message: string) => setToast(message), []);
  const change = (patch: Partial<Filters>) => {
    setFilters((v) => ({ ...v, [browseTab]: { ...v[browseTab], ...patch } }));
    if (
      tab === "explorer" &&
      !filtersVisible &&
      ("sourceId" in patch || "kind" in patch)
    )
      go({ ...page, folder: "", sourceId: patch.sourceId || "" }, true);
  };
  const setFolder = (folder: string) =>
    go({ ...page, folder, sourceId: f.sourceId });
  const switchTab = (value: Tab, setup?: "source" | "cloud") => {
    if (tab === value && !setup) {
      if (homeBrowse) history.back();
      return;
    }
    go({
      tab: value,
      homeBrowse: false,
      folder: "",
      sourceId: value === "explorer" ? filters.explorer.sourceId : "",
      setup,
    });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.repeat ||
        immersive ||
        document.querySelector("dialog[open]")
      )
        return;
      if (e.key === "Escape" && homeBrowse) {
        e.preventDefault();
        history.back();
      } else if (
        e.key === "/" &&
        !(e.target as HTMLElement).closest(
          "input,textarea,select,[contenteditable]",
        )
      ) {
        if (isHome) {
          e.preventDefault();
          go({ ...page, homeBrowse: true });
        } else {
          const input =
            document.querySelector<HTMLInputElement>(".search-box input");
          if (input) {
            e.preventDefault();
            input.focus();
          }
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [page, homeBrowse, immersive, isHome, go]);
  const closePlayer = useCallback(() => setImmersive(false), []);
  useBackLayer(immersive, closePlayer);
  useEffect(() => {
    if (tab === "explorer" && page.sourceId !== f.sourceId) {
      setFilters((v) => ({
        ...v,
        explorer: { ...v.explorer, kind: "", sourceId: page.sourceId },
      }));
    }
    setFiltersVisible(false);
  }, [page]);
  useEffect(() => {
    if (restore === null || busy) return;
    const frame = requestAnimationFrame(() => {
      window.scrollTo(0, restore);
      setRestore(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [restore, busy, setRestore]);
  const loadedHome = useRef(false);
  useEffect(() => {
    if (loadedHome.current && isHome && selected !== null && items.length)
      homeQueue.current = { items, next, total, index: selected };
  }, [isHome, items, next, total, selected]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const c = new AbortController();
    api<Source[]>("/sources", "GET", undefined, c.signal)
      .then(setSources)
      .catch((e) => {
        if (!c.signal.aborted) notify(e.message);
      });
    return () => c.abort();
  }, [tab, revision, notify]);
  useEffect(() => {
    if (!immersive) return;
    const old = document.body.style.overflow;
    const previousFocus = document.activeElement as HTMLElement | null;
    document.body.style.overflow = "hidden";
    immersiveRef.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Tab") {
        const nodes = Array.from(
          immersiveRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),a[href],[tabindex="0"]',
          ) || [],
        ).filter(
          (el) =>
            el.getClientRects().length > 0 &&
            getComputedStyle(el).visibility !== "hidden",
        );
        if (nodes?.length) {
          const first = nodes[0],
            last = nodes[nodes.length - 1];
          if (
            e.shiftKey &&
            (document.activeElement === first ||
              document.activeElement === immersiveRef.current)
          ) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
      if (e.key === "Escape" && !document.querySelector("dialog[open]"))
        closePlayer();
    };
    window.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = old;
      previousFocus?.focus({ preventScroll: true });
      window.removeEventListener("keydown", key);
    };
  }, [immersive, closePlayer]);
  useEffect(() => {
    loadedHome.current = isHome;
    setSelected(null);
    setImmersive(false);
    setError("");
    setItems([]);
    setNext("");
    setTotal(0);
    pending.current = false;
    const gen = ++generation.current;
    if (tab === "admin" || tab === "sync" || tab === "collect") {
      setBusy(false);
      return;
    }
    if (isHome && homeQueue.current) {
      const saved = homeQueue.current;
      setItems(saved.items);
      setNext(saved.next);
      setTotal(saved.total);
      setSelected(saved.index);
      setBusy(false);
      return;
    }
    setBusy(true);
    const c = new AbortController();
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({
          ...f,
          mode: tab === "explorer" ? "feed" : tab,
          limit: "24",
        });
        if (tab === "explorer" && f.sourceId) {
          params.set("folder", folder);
          params.set("recursive", recursive ? "1" : "0");
        }
        void api<Feed>("/feed?" + params, "GET", undefined, c.signal)
          .then((data) => {
            if (gen === generation.current) {
              setItems(data.items);
              if (isHome && data.items.length) setSelected(0);
              setTotal(data.total);
              setNext(data.next);
            }
          })
          .catch((e) => {
            if (!c.signal.aborted) setError(e.message);
          })
          .finally(() => {
            if (gen === generation.current) setBusy(false);
          });
      },
      f.q ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [tab, f, folder, recursive, revision]);
  useEffect(() => {
    setFolders([]);
    setFolderError("");
    if (tab !== "explorer" || !f.sourceId) return;
    const c = new AbortController();
    api<FolderItem[]>(
      `/library/folders?sourceId=${f.sourceId}&parent=${encodeURIComponent(folder)}`,
      "GET",
      undefined,
      c.signal,
    )
      .then(setFolders)
      .catch((e) => {
        if (!c.signal.aborted) setFolderError(e.message);
      });
    return () => c.abort();
  }, [tab, f.sourceId, folder, revision]);
  const load = useCallback(async () => {
    if (!next || pending.current) return;
    pending.current = true;
    const gen = generation.current;
    try {
      const data = await api<Feed>(
        "/feed?cursor=" + encodeURIComponent(next) + "&limit=24",
      );
      if (gen === generation.current) {
        setItems((v) => [...v, ...data.items]);
        setNext(data.next);
      }
    } catch (e) {
      if (gen === generation.current) {
        notify("加载更多失败 · " + (e as Error).message);
        if (!items.length) {
          setImmersive(false);
          setSelected(null);
          setError((e as Error).message);
        }
      }
    } finally {
      if (gen === generation.current) pending.current = false;
    }
  }, [next, notify, items.length]);
  useEffect(() => {
    if (
      selected !== null &&
      (immersive || (tab === "feed" && !homeBrowse)) &&
      selected >= items.length - 4 &&
      next
    )
      void load();
  }, [selected, immersive, items.length, next, load, tab, homeBrowse]);
  useEffect(() => {
    const el = loadTrigger.current;
    if (!el || !next || immersive) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) void load();
      },
      { rootMargin: "160px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [next, load, immersive, busy]);
  const mutations = useRef(new Set<string>());
  const update = async (v: Video, field: "favorite" | "liked" | "hidden") => {
    const key = v.id + field;
    if (mutations.current.has(key)) return;
    mutations.current.add(key);
    const gen = generation.current;
    const value = field === "hidden" || !v[field];
    const action = field === "liked" ? "like" : field;
    try {
      await api("/videos/" + v.id + "/" + action, "PUT", { value });
      const patch = (rows: Video[]) =>
        rows.map((item) =>
          item.id === v.id ? { ...item, [field]: value } : item,
        );
      const saved = homeQueue.current;
      if (saved) {
        if (field === "hidden") {
          const index = saved.items.findIndex((item) => item.id === v.id);
          if (index >= 0) {
            saved.items = saved.items.filter((item) => item.id !== v.id);
            saved.total--;
            saved.index = Math.min(
              saved.index - Number(index < saved.index),
              saved.items.length - 1,
            );
            if (!saved.items.length) homeQueue.current = null;
          }
        } else saved.items = patch(saved.items);
      }
      if (gen !== generation.current) {
        setRevision((x) => x + 1);
        return;
      }
      const remove =
        field === "hidden" ||
        (!value &&
          ((tab === "likes" && field === "liked") ||
            (tab === "favorites" && field === "favorite")));
      if (remove) {
        setItems((rows) => rows.filter((item) => item.id !== v.id));
        setTotal((n) => Math.max(0, n - 1));
      } else setItems(patch);
      if (field === "hidden") notify("已隐藏，可在设置中恢复");
      if (field === "favorite") notify(value ? "已加入收藏" : "已取消收藏");
    } catch (e) {
      const name =
        field === "favorite" ? "收藏" : field === "hidden" ? "隐藏" : "喜欢";
      notify((value ? "" : "取消") + name + "失败 · " + (e as Error).message);
    } finally {
      mutations.current.delete(key);
    }
  };
  useEffect(() => {
    if (selected === null || selected < items.length) return;
    if (!items.length && next) {
      void load();
      return;
    }
    setSelected(items.length ? items.length - 1 : null);
    if (!items.length) closePlayer();
  }, [items.length, selected, next, load, closePlayer]);
  const open = (
    index: number,
    full = tab !== "explorer" || window.innerWidth < 900,
  ) => {
    setSelected(index);
    setImmersive(full);
  };
  // Never mount the outgoing result as a home player during a page change.
  const current =
    selected === null || loadedHome.current !== isHome
      ? undefined
      : items[selected];
  const move = (delta: number) => {
    if (Date.now() - lastNavigation.current < 500) return false;
    lastNavigation.current = Date.now();
    const i = (selected ?? 0) + delta;
    if (i < 0) {
      notify("已经是第一条");
      return false;
    }
    if (i < items.length) {
      setSelected(i);
      return true;
    }
    if (next) void load();
    else if (delta > 0) notify("已经是最后一条");
    return false;
  };
  const player = (variant: "immersive" | "preview") =>
    current && (
      <Player
        key={variant}
        video={current}
        previousVideo={variant === "immersive" ? items[(selected ?? 0) - 1] : undefined}
        nextVideo={
          immersive || (tab === "feed" && !homeBrowse)
            ? items[(selected ?? 0) + 1]
            : undefined
        }
        muted={current.mediaType === "audio" ? audioMuted : muted}
        setMuted={current.mediaType === "audio" ? setAudioMuted : setMuted}
        playback={playback.current}
        resume={tab === "history"}
        wheelGesture={wheelGesture}
        onMove={move}
        onLike={() => void update(current, "liked")}
        onFavorite={() => void update(current, "favorite")}
        onHide={() => void update(current, "hidden")}
        notify={notify}
        variant={variant}
      />
    );
  const constrained = !!(
    f.mediaType ||
    f.q ||
    f.kind ||
    (f.sourceId && tab !== "explorer") ||
    f.duration ||
    f.orientation
  );
  const reset = () => {
    setFilters((v) => ({
      ...v,
      [browseTab]: {
        ...initialFilters(
          browseTab === "feed"
            ? "random"
            : browseTab === "explorer"
              ? "title"
              : "recent",
        ),
        sourceId: tab === "explorer" ? f.sourceId : "",
      },
    }));
  };
  return (
    <div
      className={`app douyin-app ${tab === "feed" && !homeBrowse ? "home-playing" : ""}`}
    >
      <aside className="sidebar" inert={immersive}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            switchTab("feed");
          }}
        >
          <span className="brand-icon">
            <Play size={19} fill="currentColor" />
          </span>
          <span>MyTiktok</span>
        </a>
        <nav>
          {(
            [
              { id: "feed", icon: Compass },
              { id: "likes", icon: UserRound },
              { id: "collect", icon: BookmarkPlus },
              { id: "sync", icon: RefreshCw },
              { id: "admin", icon: HardDrive },
            ] as const
          ).map((n) => (
            <button
              className={`nav-item ${tab === n.id || (n.id === "likes" && ["favorites", "history", "explorer"].includes(tab)) ? "active" : ""}`}
              aria-current={
                tab === n.id ||
                (n.id === "likes" &&
                  ["favorites", "history", "explorer"].includes(tab))
                  ? "page"
                  : undefined
              }
              key={n.id}
              onClick={() => switchTab(n.id)}
            >
              <n.icon size={21} />
              <span>
                {n.id === "likes"
                  ? "我的"
                  : n.id === "feed"
                    ? "首页"
                    : n.id === "admin"
                      ? "设置"
                      : titles[n.id]}
              </span>
            </button>
          ))}
        </nav>
      </aside>
      <main inert={immersive}>
        {tab === "collect" ? (
          <Collect notify={notify} sources={sources} navigate={switchTab} />
        ) : tab === "sync" ? (
          <Sync
            notify={notify}
            sources={sources}
            setup={(kind) => switchTab("admin", kind)}
          />
        ) : tab === "admin" ? (
          <Admin
            invalidate={() => {
              homeQueue.current = null;
            }}
            notify={notify}
            setup={page.setup}
            browse={(id) => {
              setFilters((v) => ({
                ...v,
                explorer: { ...initialFilters("title"), sourceId: String(id) },
              }));
              go({
                tab: "explorer",
                folder: "",
                homeBrowse: false,
                sourceId: String(id),
              });
            }}
          />
        ) : (
          <>
            {tab !== "feed" && (
              <>
                <div className="profile-tabs">
                  {(["likes", "favorites", "history", "explorer"] as const).map(
                    (t) => (
                      <button
                        aria-pressed={tab === t}
                        key={t}
                        className={tab === t ? "active" : ""}
                        onClick={() => switchTab(t)}
                      >
                        {titles[t]}
                      </button>
                    ),
                  )}
                </div>
              </>
            )}
            {tab === "feed" && !homeBrowse && (
              <div className="home-toolbar">
                <button
                  className="icon-button home-search"
                  aria-label="搜索媒体"
                  title="搜索媒体 (/)"
                  onClick={() => go({ ...page, homeBrowse: true })}
                >
                  <Search size={20} />
                  <span>搜索媒体</span>
                </button>
              </div>
            )}
            {!isHome && (
              <div className="browse-controls">
                <BrowseFilters
                  key={tab + String(homeBrowse)}
                  onBack={homeBrowse ? () => history.back() : undefined}
                  expanded={filtersVisible}
                  setExpanded={setFiltersVisible}
                  tab={tab}
                  f={f}
                  sources={sources}
                  change={change}
                  refresh={() => setRevision((v) => v + 1)}
                  reset={reset}
                />
                <div className="results-heading">
                  <span aria-live="polite">
                    {busy
                      ? "正在检索…"
                      : `${total} ${f.mediaType === "image" ? "张图片" : f.mediaType === "audio" ? "段音频" : f.mediaType === "video" ? "个视频" : "项"}`}
                  </span>
                  <div className="result-actions">
                    <div className="view-switch">
                      <button
                        aria-label="封面视图"
                        aria-pressed={layout === "grid"}
                        onClick={() => setLayout("grid")}
                      >
                        <LayoutGrid size={17} />
                      </button>
                      <button
                        aria-label="列表视图"
                        aria-pressed={layout === "list"}
                        onClick={() => setLayout("list")}
                      >
                        <List size={18} />
                      </button>
                    </div>
                    {tab !== "feed" && items.length > 0 && (
                      <button
                        className="primary start-feed"
                        disabled={!items.length || busy}
                        onClick={() => open(0, true)}
                      >
                        <Play size={16} fill="currentColor" />
                        {f.mediaType === "image" ? "浏览" : "播放"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
            {tab === "feed" && !homeBrowse && current && !immersive ? (
              <div className="home-player">{player("immersive")}</div>
            ) : null}
            <div
              hidden={tab === "feed" && !homeBrowse && !!current}
              className={`browse-workspace ${tab === "explorer" ? "explorer" : ""} ${current && !immersive && tab === "explorer" ? "with-preview" : ""}`}
            >
              {tab === "explorer" && (
                <aside className="folder-sidebar">
                  <h2>
                    <HardDrive size={15} />
                    媒体位置
                  </h2>
                  <button
                    className={!f.sourceId ? "active" : ""}
                    onClick={() => change({ sourceId: "" })}
                  >
                    <LayoutGrid size={15} />
                    全部媒体
                  </button>
                  {sources
                    .filter((s) => !f.kind || s.kind === f.kind)
                    .map((s) => (
                      <button
                        key={s.id}
                        className={f.sourceId === String(s.id) ? "active" : ""}
                        onClick={() => change({ sourceId: String(s.id) })}
                      >
                        <Folder size={16} />
                        <span>{s.name}</span>
                        <ChevronRight size={13} />
                      </button>
                    ))}
                  <p>仅显示已入库目录</p>
                </aside>
              )}
              <section className="browse-content" aria-busy={busy}>
                {tab === "explorer" && f.sourceId && (
                  <>
                    <div className="breadcrumbs">
                      <button
                        aria-label="上级目录"
                        disabled={!folder}
                        onClick={() =>
                          setFolder(folder.split("/").slice(0, -1).join("/"))
                        }
                      >
                        <ArrowLeft size={16} />
                      </button>
                      <button onClick={() => setFolder("")}>
                        {sources.find((s) => String(s.id) === f.sourceId)?.name}
                      </button>
                      {folder
                        .split("/")
                        .filter(Boolean)
                        .map((part, i) => (
                          <span key={i}>
                            <ChevronRight size={12} />
                            <button
                              onClick={() =>
                                setFolder(
                                  folder
                                    .split("/")
                                    .slice(0, i + 1)
                                    .join("/"),
                                )
                              }
                            >
                              {part}
                            </button>
                          </span>
                        ))}
                      <label>
                        <input
                          type="checkbox"
                          checked={recursive}
                          onChange={(e) => setRecursive(e.target.checked)}
                        />
                        包含子目录
                      </label>
                    </div>
                    {folderError && (
                      <p className="error-banner">{folderError}</p>
                    )}
                    {folders.length > 0 && (
                      <div className="folder-grid">
                        {folders.map((d) => (
                          <button
                            key={d.path}
                            onClick={() => setFolder(d.path)}
                          >
                            <Folder size={24} />
                            <span>
                              {d.name}
                              <small>{d.count} 项</small>
                            </span>
                            <ChevronRight size={15} />
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {busy ? (
                  <div className="empty browse-empty">
                    <LoaderCircle className="spin" />
                    <p>正在检索媒体库</p>
                  </div>
                ) : error ? (
                  <div className="empty browse-empty">
                    <h2>暂时无法加载</h2>
                    <p>{error}</p>
                    <button
                      className="secondary"
                      onClick={() => setRevision((v) => v + 1)}
                    >
                      重新加载
                    </button>
                  </div>
                ) : !items.length &&
                  folders.length > 0 &&
                  tab === "explorer" &&
                  !f.q &&
                  !recursive ? (
                  <p className="folder-note">
                    当前目录只有子目录，勾选「包含子目录」可浏览其中的媒体。
                  </p>
                ) : items.length === 0 ? (
                  <div className="empty browse-empty">
                    <Film size={42} />
                    <h2>
                      {constrained
                        ? "没有匹配的媒体"
                        : !sources.length
                          ? "添加第一个媒体源"
                          : tab === "likes"
                            ? "还没有喜欢的内容"
                            : tab === "favorites"
                              ? "还没有收藏"
                              : tab === "history"
                                ? "还没有观看记录"
                                : tab === "explorer" && f.sourceId
                                  ? "目录中还没有媒体"
                                  : "暂无可浏览的媒体"}
                    </h2>
                    <p>
                      {constrained
                        ? "换个关键词，或调整筛选条件。"
                        : !sources.length
                          ? "选择本地目录或连接 115 云盘，即可开始浏览。"
                          : tab === "likes"
                            ? "播放时点亮爱心，喜欢的内容会出现在这里。"
                            : tab === "favorites"
                              ? "点按书签图标，方便下次找到。"
                              : tab === "history"
                                ? "看过的内容会在这里保留进度。"
                                : "请检查媒体源和扫描进度。"}
                    </p>
                    <button
                      className="primary"
                      onClick={() => {
                        if (constrained) reset();
                        else if (!sources.length) switchTab("admin", "source");
                        else if (tab === "feed" || tab === "explorer")
                          switchTab("admin");
                        else switchTab("feed");
                      }}
                    >
                      {constrained
                        ? "清除筛选"
                        : !sources.length
                          ? "添加媒体源"
                          : tab === "feed" || tab === "explorer"
                            ? "查看媒体源"
                            : "去首页看看"}
                    </button>
                  </div>
                ) : (
                  <>
                    <VideoCollection
                      items={items}
                      layout={layout}
                      selected={selected}
                      history={tab === "history"}
                      explorer={tab === "explorer"}
                      onOpen={open}
                      onFavorite={(v) => update(v, "favorite")}
                    />
                    <div className="load-trigger" ref={loadTrigger}>
                      {next ? (
                        <button
                          className="secondary"
                          onClick={() => void load()}
                        >
                          加载更多
                        </button>
                      ) : (
                        <span>已显示全部结果</span>
                      )}
                    </div>
                  </>
                )}
              </section>
              {tab === "explorer" && current && !immersive && (
                <aside className="quick-preview">
                  <header>
                    <span>快速预览</span>
                    <button
                      className="icon-button"
                      aria-label="打开播放器"
                      onClick={() => setImmersive(true)}
                    >
                      <Maximize2 size={17} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="关闭预览"
                      onClick={() => setSelected(null)}
                    >
                      <X size={18} />
                    </button>
                  </header>
                  {player("preview")}
                </aside>
              )}
            </div>
          </>
        )}
      </main>
      {immersive && current && (
        <div
          className="immersive-view"
          ref={immersiveRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="媒体播放器"
        >
          <header className="immersive-header">
            <button
              className="back-button"
              onClick={closePlayer}
              aria-label="返回列表"
            >
              <ArrowLeft size={22} />
              <span>返回</span>
            </button>
            <span>
              {titles[tab]}
              <small>
                {(selected ?? 0) + 1} / {total}
              </small>
            </span>
            <button
              className="icon-button"
              onClick={closePlayer}
              aria-label="关闭播放器"
            >
              <X size={21} />
            </button>
          </header>
          {player("immersive")}
        </div>
      )}
      {toast && (
        <div
          className="toast"
          role={toast.includes("失败") ? "alert" : "status"}
        >
          {toast.includes("失败") && <AlertCircle size={17} />}
          {toast}
        </div>
      )}
    </div>
  );
}
