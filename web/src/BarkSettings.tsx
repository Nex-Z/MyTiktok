import {useBackLayer} from "./useNavigation";
import { useState, useEffect, useRef } from "react";
import { Bell, Send, X } from "lucide-react";
import { api, dateLabel } from "./api";

type Settings = {
  configured: boolean;
  enabled: boolean;
  auth: boolean;
  collection: boolean;
  sync: boolean;
  lastAt: number;
  lastResult: string;
};
export default function BarkSettings({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, set] = useState<Settings>();
  const [busy, wait] = useState(false);
  useBackLayer(true,close);
  const [dirty, change] = useState(false);
  const [error, fail] = useState("");
  const path = "/notifications/bark";
  const refresh = () => api<Settings>(path).then(set);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    refresh().catch((e) => fail(e.message));
    return () => d.close();
  }, []);
  const act = async (method: string, body?: unknown) => {
    wait(true);
    fail("");
    try {
      await api(path + (method === "POST" ? "/test" : ""), method, body);
      await refresh();
      change(false);
      ref.current?.querySelector("form")?.reset();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  };
  return (
    <dialog
      className="collect-dialog bark-dialog"
      ref={ref}
      aria-label="Bark 通知"
      onCancel={close}
    >
      <header>
        <Bell size={19} />
        <h2>Bark 通知</h2>
        <button className="icon-button" aria-label="关闭通知" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {state && (
        <form
          key={JSON.stringify(state)}
          onChange={() => change(true)}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void act("PUT", {
              key: f.get("key"),
              enabled: f.has("enabled"),
              auth: f.has("auth"),
              collection: f.has("collection"),
              sync: f.has("sync"),
            });
          }}
        >
          <fieldset disabled={busy}>
            <p>
              适用于所有任务。仅发送故障类型和任务编号，同一故障 30
              分钟内只提醒一次。
            </p>
            <label className="field">
              设备密钥
              <input
                type="password"
                autoComplete="off"
                name="key"
                placeholder={
                  state.configured
                    ? "已保存，留空保持原值"
                    : "Bark 中的 Device Key"
                }
                required={!state.configured}
              />
            </label>
            <p>默认使用 api.day.app。自建服务器可通过 BARK_SERVER 设置。</p>
            <label className="x-toggle">
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={state.enabled}
              />
              启用自动通知
            </label>
            <div className="bark-types">
              <label>
                <input
                  type="checkbox"
                  name="auth"
                  defaultChecked={state.auth}
                />
                账号登录异常或 Cookie 失效
              </label>
              <label>
                <input
                  type="checkbox"
                  name="collection"
                  defaultChecked={state.collection}
                />
                采集失败或部分失败
              </label>
              <label>
                <input
                  type="checkbox"
                  name="sync"
                  defaultChecked={state.sync}
                />
                115 同步失败或部分失败
              </label>
            </div>
            <div className="x-actions">
              <button className="primary">保存通知设置</button>
              <button
                type="button"
                className="secondary"
                disabled={!state.configured || dirty}
                onClick={() => void act("POST")}
              >
                <Send size={14} />
                发送测试
              </button>
              {state.configured && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    if (confirm("清除设备密钥并停止通知？")) void act("DELETE");
                  }}
                >
                  清除密钥
                </button>
              )}
            </div>
            <p role="status">
              {dirty
                ? "保存后可主动发送测试通知。"
                : state.lastAt
                  ? state.lastResult + " · " + dateLabel(state.lastAt)
                  : state.configured
                    ? "已保存，可发送测试通知。"
                    : "未配置"}
            </p>
          </fieldset>
        </form>
      )}
      {error && (
        <p className="x-warn" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
