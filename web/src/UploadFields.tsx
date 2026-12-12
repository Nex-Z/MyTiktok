import { useRef, useState, useEffect } from "react";
import { api } from "./api";

import { uploadBatch, type BatchProgress } from "./uploadBatch";

type Props = {
  directory: string;
  queueChanged: (queued: boolean) => void;
  ready: boolean;
  setSaving: (busy: boolean) => void;
  enter: (name: string) => void;
};

export default function UploadFields({
  queueChanged,
  directory,
  ready,
  setSaving,
  enter,
}: Props) {
  const [folder, setFolder] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  useEffect(() => queueChanged(files.length > 0), [files.length, queueChanged]);
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const [dragging, setDragging] = useState(false);
  const active = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const choose = (files: File[]) => {
    setFiles(files);
    setStatus("");
  };
  async function send(batch: File[]) {
    if (!ready || active.current || !batch.length) return;
    active.current = true;
    setFiles(batch);
    setSaving(true);
    setStatus("");
    setProgress({ percent: 0, index: 0, sent: false });
    try {
      const result = await uploadBatch(directory, batch, setProgress);
      const failures = result.items
        .filter((item) => item.error)
        .map((item) => item.name + "：" + item.error);
      setStatus(
        "已上传 " +
          result.saved +
          "/" +
          batch.length +
          " 个文件。" +
          result.message +
          failures.join("；"),
      );
      setFiles(
        batch.filter(
          (_, index) => !result.items[index] || result.items[index].error,
        ),
      );
      if (input.current) input.current.value = "";
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      active.current = false;
      setProgress(null);
      setSaving(false);
    }
  }
  return (
    <>
      <form
        className="field"
        onSubmit={async (event) => {
          event.preventDefault();
          const name = folder.trim();
          setSaving(true);
          setStatus("正在创建目录…");
          try {
            await api(
              "/local/directories?" +
                new URLSearchParams({ key: directory, name }),
              "POST",
            );
            enter(name);
            setFolder("");
            setStatus("");
          } catch (e) {
            setStatus((e as Error).message);
          } finally {
            setSaving(false);
          }
        }}
      >
        <label htmlFor="upload-folder">新建子目录</label>
        <input
          id="upload-folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
        <button className="secondary" disabled={!ready || !folder.trim()}>
          创建并进入
        </button>
      </form>
      <div className="field">
        <label
          className={"upload-drop" + (dragging ? " dragging" : "")}
          onDragOver={(e) => {
            e.preventDefault();
            const available =
              ready && !e.currentTarget.closest("fieldset:disabled");
            e.dataTransfer.dropEffect = available ? "copy" : "none";
            setDragging(available);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!e.currentTarget.closest("fieldset:disabled"))
              choose(Array.from(e.dataTransfer.files));
          }}
        >
          点击选择或拖入音视频，确认后上传
          <input
            ref={input}
            type="file"
            multiple
            accept="audio/*,video/*"
            aria-label="选择音视频文件"
            onChange={(e) => {
              choose(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </label>
        {!progress && !!files.length && (
          <ul className="pending-files">
            {files.map((file, i) => (
              <li key={i}>
                <span>{file.name}</span>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setFiles(files.filter((_, j) => i !== j))}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        )}
        {progress ? (
          <div className="upload-progress">
            <span>
              {progress.sent
                ? "文件已发送，正在等待上传结果…"
                : "正在上传 " +
                  (progress.index + 1) +
                  "/" +
                  files.length +
                  " · " +
                  files[progress.index]?.name}
            </span>
            <progress
              aria-label="整批上传进度"
              max={100}
              value={progress.percent}
            />
            <strong>{progress.percent}%</strong>
          </div>
        ) : (
          <button
            type="button"
            className="primary full"
            disabled={!ready || !files.length}
            onClick={() => void send(files)}
          >
            {files.length
              ? (status ? "重试 " : "上传 ") + files.length + " 个文件"
              : "上传到当前目录"}
          </button>
        )}
      </div>
      <p role="status">{status}</p>
    </>
  );
}
