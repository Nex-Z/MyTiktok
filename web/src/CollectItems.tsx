import {useBackLayer} from "./useNavigation";
import { useEffect, useState, useRef } from "react";
import { Film, X, LoaderCircle, Download, ExternalLink } from "lucide-react";
import { api, sizeLabel, time, originalPost } from "./api";

type Item = {
  id: number;
  post: string;
  num: number;
  author: string;
  title: string;
  status: string;
  cover: string;
  message: string;
  size: number;
  duration: number;
  file: string;
  videoId: number;
};
type Page = { items: Item[]; more: boolean };
const labels: Record<string, string> = {
  pending: "可采集",
  skipped: "已采集",
  saved: "已保存",
  downloading: "下载中",
  failed: "失败",
  interrupted: "中断",
  canceled: "已取消",
};

function Thumbnail({ item }: { item: Item }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="asset-cover">
      {item.cover && !failed ? (
        <img
          loading="lazy"
          src={item.cover}
          alt=""
          onError={() => setFailed(true)}
        />
      ) : (
        <Film size={19} />
      )}
      {item.duration > 0 && <small>{time(item.duration)}</small>}
    </span>
  );
}

export default function CollectItems({
  run,
  preview,
  busy,
  provider,
  onSelect,
  close,
}: {
  run: number;
  preview: boolean;
  busy: boolean;
  provider: string;
  onSelect: (ids: number[]) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useBackLayer(true,close);
  const [items, setItems] = useState<Item[]>([]);
  const [more, setMore] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [after, setAfter] = useState(0);
  const [term, setTerm] = useState("");
  const [revision, reload] = useState(0);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setError("");
    api<Page>(
      `/collect/runs/${run}/items?after=${after}`,
      "GET",
      undefined,
      c.signal,
    )
      .then((data) => {
        if (c.signal.aborted) return;
        setItems((prev) => (after ? [...prev, ...data.items] : data.items));
        setMore(data.more);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [run, after, revision]);
  useEffect(() => {
    if (
      preview ||
      after ||
      revision > 5 ||
      !items.some(
        (i) => i.status === "downloading" || (i.status === "saved" && !i.cover),
      )
    )
      return;
    const timer = setTimeout(() => reload((n) => n + 1), 4000);
    return () => clearTimeout(timer);
  }, [items, revision, preview, after]);
  const shown = items.filter((i) =>
    (i.title + " " + i.post).toLowerCase().includes(term.trim().toLowerCase()),
  );
  const selectable = shown
    .filter((i) => i.status === "pending")
    .map((i) => i.id);
  const all =
    selectable.length > 0 && selectable.every((id) => picked.includes(id));
  const list = (
    <>
      {shown.map((item) => {
        const link = originalPost(provider, item.post);
        const content = (
          <>
            <Thumbnail key={item.cover} item={item} />
            <span className="asset-info">
              <strong title={item.title}>{item.title}</strong>
              <small>
                {[
                  item.size > 0 && sizeLabel(item.size),
                  item.num > 1 && "第 " + item.num + " 项",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
              {!!item.message && (
                <small className="x-warn">{item.message}</small>
              )}
              {!preview && <small>{item.file}</small>}
            </span>
          </>
        );
        return (
          <div className="asset-row" key={item.id}>
            {preview ? (
              <label className="asset-pick">
                <input
                  type="checkbox"
                  disabled={item.status !== "pending"}
                  checked={picked.includes(item.id)}
                  onChange={(e) =>
                    setPicked((prev) =>
                      e.target.checked
                        ? [...prev, item.id]
                        : prev.filter((id) => id !== item.id),
                    )
                  }
                />
                {content}
              </label>
            ) : (
              content
            )}
            <div className="asset-status">
              <span data-state={item.status}>{labels[item.status]}</span>
              {link && (
                <a target="_blank" rel="noreferrer" href={link}>
                  原帖 <ExternalLink size={12} />
                </a>
              )}
            </div>
          </div>
        );
      })}
      {error && (
        <p className="x-warn" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p>
          <LoaderCircle size={16} className="spin" /> 正在读取…
        </p>
      ) : (
        !error && !shown.length && <p>未找到匹配的视频。</p>
      )}
      {more && (
        <button
          className="text-button"
          disabled={loading}
          onClick={() => setAfter(items[items.length - 1].id)}
        >
          加载更多
        </button>
      )}
    </>
  );
  const title = !preview
    ? "文件明细"
    : provider === "x-likes"
      ? "选择喜欢的视频"
      : "选择收藏";
  return (
    <dialog
      className="collect-dialog assets-dialog"
      ref={dialog}
      aria-label={title}
      onCancel={close}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon-button" aria-label="关闭明细" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div className="asset-toolbar">
        <input
          type="search"
          aria-label="查找已加载的视频"
          value={term}
          placeholder="搜索已加载的标题、帖子 ID"
          onChange={(e) => setTerm(e.target.value)}
        />
        {preview && (
          <button
            className="text-button"
            disabled={!selectable.length}
            onClick={() =>
              setPicked((prev) =>
                all
                  ? prev.filter((id) => !selectable.includes(id))
                  : [...new Set([...prev, ...selectable])],
              )
            }
          >
            {all ? "取消本页" : "全选当前"}
          </button>
        )}
      </div>
      <div className="asset-scroll">{list}</div>
      {preview && (
        <footer>
          <p>只下载勾选项，预览保留 30 分钟。</p>
          <button
            className="primary"
            disabled={busy || !picked.length}
            onClick={async () => {
              try {
                await onSelect(picked);
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            <Download size={16} />
            采集所选 ({picked.length})
          </button>
        </footer>
      )}
    </dialog>
  );
}
