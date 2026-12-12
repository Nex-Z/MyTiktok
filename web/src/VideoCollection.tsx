import { useEffect, useState } from "react";
import { Bookmark, Film, Play, Music2, ImageIcon } from "lucide-react";
import { time, sizeLabel, type Video } from "./api";
export default function VideoCollection({
  items,
  layout,
  selected,
  explorer,
  history,
  onOpen,
  onFavorite,
}: {
  items: Video[];
  layout: "grid" | "list";
  selected: number | null;
  explorer: boolean;
  history: boolean;
  onOpen: (index: number, full?: boolean) => void;
  onFavorite: (v: Video) => Promise<void>;
}) {
  return (
    <div className={layout === "grid" ? "video-grid" : "file-list"}>
      {layout === "list" && (
        <div className="file-list-head">
          <span>名称</span>
          <span>时长</span>
          <span>大小</span>
          <span>媒体源</span>
        </div>
      )}
      {items.map((v, i) =>
        layout === "grid" ? (
          <article
            className={`video-card ${explorer && selected === i ? "selected" : ""}`}
            key={v.id}
          >
            <button
              className="video-row video-open"
              onClick={() => onOpen(i)}
              onDoubleClick={() => onOpen(i, true)}
              aria-label={`${v.mediaType === "image" ? "查看" : "播放"} ${v.title}`}
            >
              <div className="cover-frame">
                <Cover video={v} />
                <span className="cover-duration">
                  {v.mediaType === "image"
                    ? "图片"
                    : v.duration > 0
                      ? time(v.duration)
                      : v.mediaType === "audio"
                        ? "音频"
                        : "未知时长"}
                </span>
                {history && v.position > 0 && v.duration > 0 && (
                  <progress
                    className="watched"
                    max={v.duration}
                    value={v.position}
                    aria-label={"已观看 " + time(v.position)}
                  />
                )}
                <span className="cover-play">
                  <Play fill="currentColor" size={25} />
                </span>
              </div>
              <h3 title={v.title}>{shortTitle(v.title)}</h3>
            </button>
            <div className="card-meta">
              <span>
                {v.sourceName || (v.kind === "local" ? "本地视频" : "115 云盘")}
              </span>
              <button
                aria-label={
                  v.favorite ? `取消收藏 ${v.title}` : `收藏 ${v.title}`
                }
                className={v.favorite ? "is-favorite" : ""}
                onClick={() => void onFavorite(v)}
              >
                <Bookmark
                  size={15}
                  fill={v.favorite ? "currentColor" : "none"}
                />
              </button>
            </div>
          </article>
        ) : (
          <div className="file-entry" key={v.id}>
            <button
              className={`video-row file-row ${selected === i && explorer ? "selected" : ""}`}
              key={v.id}
              onClick={() => onOpen(i)}
              onDoubleClick={() => onOpen(i, true)}
            >
              <span className="file-name">
                <span className="file-cover">
                  <Cover video={v} />
                </span>
                <span>
                  <strong title={v.title}>{shortTitle(v.title)}</strong>
                  <small>{v.folder || "根目录"}</small>
                </span>
              </span>
              <span>
                {v.mediaType === "image"
                  ? "图片"
                  : v.duration > 0
                    ? time(v.duration)
                    : "未知"}
              </span>
              <span>{sizeLabel(v.size)}</span>
              <span>{v.sourceName || v.kind}</span>
            </button>
            <button
              className={"icon-button" + (v.favorite ? " is-favorite" : "")}
              aria-label={(v.favorite ? "取消收藏 " : "收藏 ") + v.title}
              onClick={() => void onFavorite(v)}
            >
              <Bookmark size={17} fill={v.favorite ? "currentColor" : "none"} />
            </button>
          </div>
        ),
      )}
    </div>
  );
}
function shortTitle(title: string) {
  const chars = Array.from(title);
  return chars.length > 34
    ? chars.slice(0, 22).join("") + "…" + chars.slice(-10).join("")
    : title;
}

function Cover({ video: v }: { video: Video }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [v.cover]);
  return v.cover && !failed ? (
    <img src={v.cover} alt="" loading="lazy" onError={() => setFailed(true)} />
  ) : (
    <span className="cover-placeholder">
      {v.mediaType === "audio" ? (
        <Music2 size={32} />
      ) : v.mediaType === "image" ? (
        <ImageIcon size={32} />
      ) : (
        <Film size={32} />
      )}
      <small>{v.mediaType === "audio" ? "音频" : "暂无封面"}</small>
    </span>
  );
}
