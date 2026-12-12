import Modal from "./Modal";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Search,
  SlidersHorizontal,
  X,
  RefreshCw,
} from "lucide-react";
import type { Source } from "./api";
export type Filters = {
  q: string;
  mediaType: string;
  kind: string;
  sourceId: string;
  duration: string;
  orientation: string;
  sort: string;
};
export const initialFilters = (sort: string): Filters => ({
  q: "",
  mediaType: "",
  kind: "",
  sourceId: "",
  duration: "",
  orientation: "",
  sort,
});
export default function BrowseFilters({
  tab,
  expanded,
  setExpanded,
  f,
  sources,
  change,
  refresh,
  reset,
  onBack,
}: {
  tab: string;
  expanded: boolean;
  setExpanded: (value: boolean) => void;
  f: Filters;
  sources: Source[];
  change: (patch: Partial<Filters>) => void;
  refresh: () => void;
  reset: () => void;
  onBack?: () => void;
}) {
  const query = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [draft, setDraft] = useState(f.q);
  useEffect(() => setDraft(f.q), [f.q]);
  useEffect(() => {
    if (onBack) query.current?.focus();
  }, []);
  const count = [
    f.mediaType,
    f.kind,
    tab !== "explorer" && f.sourceId,
    f.duration,
    f.orientation,
    f.sort !==
      initialFilters(
        tab === "feed" ? "random" : tab === "explorer" ? "title" : "recent",
      ).sort,
  ].filter(Boolean).length;
  const sourceSelect = (
    <select
      aria-label="媒体源筛选"
      value={f.sourceId}
      onChange={(e) => change({ sourceId: e.target.value })}
    >
      <option value="">{tab === "explorer" ? "全部位置" : "全部媒体源"}</option>
      {sources
        .filter((s) => !f.kind || s.kind === f.kind)
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
    </select>
  );
  return (
    <>
      <header className="library-tools">
        {onBack && (
          <button
            aria-label="返回播放"
            className="icon-button"
            onClick={onBack}
          >
            <ArrowLeft size={21} />
          </button>
        )}
        <form
          className="search-box"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (!composing.current) query.current?.blur();
          }}
        >
          <Search size={18} />
          <input
            ref={query}
            aria-label="搜索媒体"
            placeholder="搜索名称"
            value={draft}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              change({ q: e.currentTarget.value });
            }}
            onChange={(e) => {
              setDraft(e.target.value);
              if (!composing.current) change({ q: e.target.value });
            }}
          />
          {draft && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => {
                change({ q: "" });
                query.current?.focus();
              }}
            >
              <X size={17} />
            </button>
          )}
        </form>
        {tab === "explorer" && sourceSelect}
        <button
          className={"filter-toggle" + (count ? " filtered" : "")}
          aria-label="筛选媒体"
          aria-haspopup="dialog"
          aria-expanded={expanded}
          onClick={() => setExpanded(true)}
        >
          <SlidersHorizontal size={18} />
          筛选{count > 0 && <b>{count}</b>}
        </button>
        {!onBack && (
          <button
            className="icon-button library-refresh"
            aria-label="刷新"
            onClick={refresh}
          >
            <RefreshCw size={17} />
          </button>
        )}
      </header>
      {expanded && (
        <Modal
          label="筛选媒体"
          className="filter-panel"
          close={() => setExpanded(false)}
        >
          <header>
            <h2>筛选与排序</h2>
            <button
              className="icon-button"
              aria-label="关闭筛选"
              onClick={() => setExpanded(false)}
            >
              <X size={20} />
            </button>
          </header>
          <section className="filter-bar">
            {tab !== "explorer" && (
              <div className="source-chips">
                {[
                  ["", "全部"],
                  ["local", "本地"],
                  ["p115", "115 云盘"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    className={f.kind === value ? "selected" : ""}
                    onClick={() => change({ kind: value, sourceId: "" })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <label>
              类型
              <select
                aria-label="媒体类型"
                value={f.mediaType}
                onChange={(e) => {
                  const mediaType = e.target.value;
                  change({
                    mediaType,
                    ...(mediaType === "image"
                      ? {
                          duration: "",
                          sort: f.sort === "duration" ? "title" : f.sort,
                        }
                      : {}),
                    ...(mediaType === "audio" ? { orientation: "" } : {}),
                  });
                }}
              >
                <option value="">全部类型</option>
                <option value="video">视频</option>
                <option value="audio">音频</option>
                <option value="image">图片</option>
              </select>
            </label>
            {tab !== "explorer" && <label>位置{sourceSelect}</label>}
            {f.mediaType !== "image" && (
              <label>
                时长
                <select
                  aria-label="时长筛选"
                  value={f.duration}
                  onChange={(e) => change({ duration: e.target.value })}
                >
                  <option value="">全部时长</option>
                  <option value="short">1 分钟以内</option>
                  <option value="medium">1–5 分钟</option>
                  <option value="long">5 分钟以上</option>
                  <option value="unknown">时长未知</option>
                </select>
              </label>
            )}
            {f.mediaType !== "audio" && (
              <label>
                画幅
                <select
                  aria-label="画幅筛选"
                  value={f.orientation}
                  onChange={(e) => change({ orientation: e.target.value })}
                >
                  <option value="">全部画幅</option>
                  <option value="portrait">竖屏</option>
                  <option value="landscape">横屏</option>
                  <option value="square">方形</option>
                  <option value="unknown">画幅未知</option>
                </select>
              </label>
            )}
            <label>
              排序
              <select
                aria-label="排序方式"
                value={f.sort}
                onChange={(e) => change({ sort: e.target.value })}
              >
                {(tab === "feed" || tab === "explorer") && (
                  <option value="random">随机排序</option>
                )}
                <option value="recent">
                  {tab === "history" ? "最近观看" : "最近入库"}
                </option>
                <option value="title">名称 A–Z</option>
                {f.mediaType !== "image" && (
                  <option value="duration">时长优先</option>
                )}
              </select>
            </label>
          </section>
          <footer>
            <button className="secondary" onClick={reset}>
              重置
            </button>
            <button className="primary" onClick={() => setExpanded(false)}>
              查看结果
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
