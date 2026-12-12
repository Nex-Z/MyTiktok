import {useBackLayer} from "./useNavigation";
import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  Play,
  Search,
  X,
} from "lucide-react";
import { api, dateLabel, originalPost, sizeLabel, time } from "./api";

type Clip = {
  id: number;
  post: string;
  title: string;
  cover: string;
  file: string;
  size: number;
  duration: number;
  videoId: number;
  provider: string;
  task: string;
  savedAt: number;
};
type Page = { items: Clip[]; more: boolean; total: number; bytes: number };

function shortDate(seconds: number) {
  if (!seconds) return "";
  const when = new Date(seconds * 1000);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  if (when.toDateString() === now.toDateString())
    return "今天 " + pad(when.getHours()) + ":" + pad(when.getMinutes());
  return (
    (when.getFullYear() === now.getFullYear() ? "" : when.getFullYear() + "/") +
    pad(when.getMonth() + 1) +
    "/" +
    pad(when.getDate())
  );
}

function Poster({ clip }: { clip: Clip }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="cg-poster">
      {clip.cover && !failed ? (
        <img
          loading="lazy"
          src={clip.cover}
          alt=""
          onError={() => setFailed(true)}
        />
      ) : (
        <Film size={30} strokeWidth={1.4} />
      )}
      {clip.videoId > 0 && (
        <span className="cg-play">
          <Play fill="currentColor" size={18} />
        </span>
      )}
      {clip.duration > 0 && (
        <span className="cg-duration">{time(clip.duration)}</span>
      )}
    </span>
  );
}

function ClipViewer({
  items,
  id,
  setId,
}: {
  items: Clip[];
  id: number;
  setId: (id: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const index = items.findIndex((c) => c.id === id);
  const clip = items[index];
  const visible = !!clip;
  useBackLayer(visible,()=>setId(0));
  const [error, setError] = useState(0);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [visible]);
  if (!clip) return null;
  const link = originalPost(clip.provider, clip.post);
  const step = (by: number) => {
    if (items[index + by]) setId(items[index + by].id);
  };
  return (
    <dialog
      ref={ref}
      aria-label="视频预览"
      className="cg-viewer"
      onCancel={() => setId(0)}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLVideoElement) return;
        if (e.key === "ArrowRight") step(1);
        if (e.key === "ArrowLeft") step(-1);
      }}
    >
      <header>
        <button
          className="icon-button"
          aria-label="上一个视频"
          disabled={!index}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={19} />
        </button>
        <span>
          {index + 1} / {items.length}
        </span>
        <button
          className="icon-button"
          aria-label="下一个视频"
          disabled={!items[index + 1]}
          onClick={() => step(1)}
        >
          <ChevronRight size={19} />
        </button>
        <button
          className="icon-button"
          aria-label="关闭预览"
          onClick={() => setId(0)}
        >
          <X size={19} />
        </button>
      </header>
      {clip.videoId && error !== id ? (
        <video
          key={id}
          src={"/api/videos/" + clip.videoId + "/play"}
          controls
          autoPlay
          playsInline
          poster={clip.cover || undefined}
          onError={() => setError(id)}
        />
      ) : (
        <p className="cg-no-play">
          {clip.videoId
            ? "暂时无法播放，请检查本地文件或浏览器支持的格式。"
            : "文件已保存，媒体库扫描完成后即可播放。"}
        </p>
      )}
      <footer>
        <h3>{clip.title}</h3>
        <p>
          {[clip.task, dateLabel(clip.savedAt), sizeLabel(clip.size)]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <div>
          <code>{clip.file}</code>
          {link && (
            <a href={link} target="_blank" rel="noreferrer">
              查看原帖 <ExternalLink size={13} />
            </a>
          )}
        </div>
      </footer>
    </dialog>
  );
}

export default function CollectGallery({
  task,
  revision,
}: {
  task: number;
  revision: string;
}) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [cursor, setCursor] = useState(0);
  useEffect(() => setCursor(0), [revision]);
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  const [retry, bump] = useState(0);
  const [loading, setLoading] = useState(true);
  const [id, setId] = useState(0);
  const path =
    "/collect/videos?task=" + task + "&q=" + encodeURIComponent(term);
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(search.trim());
      setCursor(0);
    }, 220);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setError("");
    api<Page>(path + "&before=" + cursor, "GET", undefined, c.signal)
      .then((next) => {
        if (c.signal.aborted) return;
        setPage((prev) => {
          if (!cursor || !prev) return next;
          return {
            ...next,
            items: [...prev.items.filter((i) => i.id >= cursor), ...next.items],
          };
        });
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [path, cursor, retry, revision]);
  useEffect(() => {
    if (cursor || retry > 6 || !page?.items.some((i) => !i.videoId || !i.cover))
      return;
    const t = setTimeout(() => bump((n) => n + 1), 5000);
    return () => clearTimeout(t);
  }, [page, cursor, retry]);
  const items = page?.items || [];
  return (
    <div className="cg-gallery">
      <div className="cg-tools">
        <span>
          {page ? (
            <>
              <b>{page.total}</b> 个视频
              {page.bytes > 0 && <> · {sizeLabel(page.bytes)}</>}
            </>
          ) : (
            "已采集视频"
          )}
        </span>
        <label>
          <Search size={15} />
          <input
            type="search"
            maxLength={90}
            aria-label="搜索采集视频"
            placeholder="搜索标题或帖子 ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="x-warn">
          {error}{" "}
          <button className="text-button" onClick={() => bump((n) => n + 1)}>
            重试
          </button>
        </p>
      )}
      {loading && !page && (
        <div className="cg-grid" aria-label="正在加载视频">
          {Array.from({ length: 6 }, (_, n) => (
            <div className="cg-skeleton" key={n} />
          ))}
        </div>
      )}
      {!error && !loading && !items.length && (
        <div className="cg-empty">
          <Film size={28} strokeWidth={1.4} />
          <strong>{term ? "没有匹配的视频" : "暂无已保存的视频"}</strong>
          {term ? (
            <button className="text-button" onClick={() => setSearch("")}>
              清除搜索
            </button>
          ) : (
            <p>手动选择或定时采集的视频会显示在这里。</p>
          )}
        </div>
      )}
      <div className="cg-grid">
        {items.map((clip) => (
          <button
            type="button"
            className="cg-tile"
            key={clip.id}
            title={clip.title}
            onClick={() => setId(clip.id)}
          >
            <Poster key={clip.cover} clip={clip} />
            <strong>{clip.title}</strong>
            <span className="cg-info">
              <span>{sizeLabel(clip.size)}</span>
              <time title={dateLabel(clip.savedAt)}>
                {shortDate(clip.savedAt)}
              </time>
            </span>
          </button>
        ))}
      </div>
      {page?.more && (
        <button
          className="secondary cg-more"
          disabled={loading}
          onClick={() => setCursor(items[items.length - 1].id)}
        >
          {loading ? "加载中…" : "加载更多视频"}
        </button>
      )}
      {id > 0 && <ClipViewer items={items} id={id} setId={setId} />}
    </div>
  );
}
