import { useState, useCallback, useEffect, useRef } from "react";
import {
  Bell,
  LayoutGrid,
  History,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  LoaderCircle,
  Heart,
  Plus,
  Bookmark,
  Check,
  ChevronRight,
  Clock3,
  Folder,
  Play,
  RefreshCw,
  Settings2,
  Square,
  ListChecks,
} from "lucide-react";
import { api, dateLabel, type Source } from "./api";
import BarkSettings from "./BarkSettings";
import CollectGallery from "./CollectGallery";
import CollectItems from "./CollectItems";

type Task = {
  id: number;
  provider: string;
  name: string;
  scope: string;
  sourceId: number;
  minutes: number;
  lookback: number;
  enabled: boolean;
  total: number;
};
type Provider = {
  id: string;
  name: string;
  scope: string;
  credential: string;
  hint: string;
  available: boolean;
};
type Run = {
  id: number;
  taskId: number;
  provider: string;
  name: string;
  mode: string;
  status: string;
  started: number;
  message: string;
  checked: number;
  found: number;
  saved: number;
  skipped: number;
  failed: number;
  hasItems: boolean;
  preview: boolean;
};
type Status = {
  runningId?: number;
  tasks: Task[];
  providers: Provider[];
  protected: boolean;
  proxy: boolean;
  runs: Run[];
};
const modes: Record<string, string> = {
  recent: "手动采集",
  scheduled: "定时采集",
  history: "补拉历史",
  check: "连接测试",
  preview: "收藏预览",
  selected: "勾选采集",
};
const labels: Record<string, string> = {
  empty: "无结果",
  completed: "完成",
  partial: "部分失败",
  canceled: "已停止",
  interrupted: "已中断",
  running: "进行中",
  failed: "失败",
};
function RunSummary({ run: r, open }: { run: Run; open: () => void }) {
  const issue = ["partial", "failed", "empty", "interrupted"].includes(
    r.status,
  );
  const Icon = issue
    ? CircleAlert
    : r.status === "running"
      ? LoaderCircle
      : r.status === "completed"
        ? CircleCheck
        : CircleMinus;
  const label =
    r.provider === "x-likes" && r.mode === "preview"
      ? "喜欢预览"
      : modes[r.mode];
  const reading = r.mode === "check" || r.mode === "preview";
  const summary = reading
    ? ["检查 " + r.checked + " 条", "找到 " + r.found + " 个视频"]
    : [
        r.saved > 0 && "保存 " + r.saved,
        r.skipped > 0 && "跳过 " + r.skipped,
        r.failed > 0 && "失败 " + r.failed,
        !r.saved && !r.failed && !r.skipped && "检查 " + r.checked + " 条",
      ];
  const message =
    r.mode === "preview" &&
    !r.preview &&
    r.status === "completed" &&
    r.found > 0
      ? "预览已过期"
      : r.status === "completed" &&
          r.mode !== "check" &&
          (r.mode !== "preview" || r.preview) &&
          !r.message?.includes("请")
        ? ""
        : r.message;
  return (
    <article className="cg-run" data-status={r.status}>
      <Icon
        size={18}
        strokeWidth={1.8}
        className={r.status === "running" ? "spin" : ""}
        aria-label={labels[r.status]}
      />
      <div className="cg-run-body">
        <div>
          <strong>{label}</strong>
          <span>{r.name}</span>
        </div>
        <p>{summary.filter(Boolean).join(" · ")}</p>
        {message && (
          <p className={issue ? "x-warn" : "cg-run-note"}>{message}</p>
        )}
      </div>
      <div className="cg-run-end">
        <time title={dateLabel(r.started)}>
          {dateLabel(r.started)
            .replace(/^\d{4}\//, "")
            .replace(/:\d\d$/, "")}
        </time>
        {r.hasItems || r.preview ? (
          <button className="text-button" onClick={open}>
            {r.preview ? "继续选择" : "文件明细"}
            <ChevronRight size={14} />
          </button>
        ) : (
          <span>{labels[r.status]}</span>
        )}
      </div>
    </article>
  );
}

type Props = {
  sources: Source[];
  notify: (message: string) => void;
  navigate: (tab: "admin" | "sync") => void;
};

export default function Collect({ sources, notify, navigate }: Props) {
  const [status, setStatus] = useState<Status>();
  const [taskId, choose] = useState(0);
  const [edit, setEdit] = useState<"new" | "edit" | null>(null);
  const [bark, setBark] = useState(false);
  const [detail, setDetail] = useState<Run>();
  const [previewID, openPreview] = useState(0);
  const [providerID, setProvider] = useState("");
  const [reuseID, setReuse] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showLog, setShowLog] = useState(false);
  const [revision, bump] = useState(0);
  const [older, setOlder] = useState<Run[]>([]);
  const [filter, setFilter] = useState(0);
  const [limit, setLimit] = useState(0);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const data = await api<Status>(
        filter ? "/collect?task=" + filter : "/collect",
      );
      if (id === seq.current) {
        setStatus(data);
        setError("");
      }
    } catch (e) {
      if (id === seq.current) setError((e as Error).message);
    }
  }, [filter]);
  useEffect(() => {
    if (edit === "edit" && !status?.tasks.some((t) => t.id === taskId)) {
      setEdit(null);
      setReuse(0);
    }
  }, [edit, status, taskId]);
  const active = status?.runs.find((r) => r.status === "running");
  const activeID = active?.id || status?.runningId;
  useEffect(() => {
    setOlder([]);
  }, [filter]);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, activeID ? 1800 : 15000);
    return () => {
      seq.current++;
      clearInterval(t);
    };
  }, [activeID, refresh]);
  useEffect(() => {
    if (!previewID) return;
    const run = status?.runs.find((r) => r.id === previewID);
    if (run && run.status !== "running") {
      openPreview(0);
      if (run.preview) setDetail(run);
    }
  }, [status, previewID]);
  const task =
    edit === "new"
      ? undefined
      : (status?.tasks.find((t) => t.id === taskId) ?? status?.tasks[0]);
  const provider =
    status?.providers.find((p) => p.id === (task?.provider || providerID)) ??
    status?.providers[0];
  const local = sources.filter((s) => s.kind === "local");
  const likes = provider?.id === "x-likes";
  const isX = provider?.id === "x" || likes;
  const loginTasks = (status?.tasks ?? []).filter(
    (t) =>
      t.id !== task?.id && (t.provider === "x" || t.provider === "x-likes"),
  );
  const reuse = likes ? loginTasks.find((t) => t.id === reuseID) : undefined;
  const changeProvider = (id: string) => {
    setProvider(id);
    setReuse(
      id === "x-likes" && loginTasks.length === 1 ? loginTasks[0].id : 0,
    );
  };
  const source = local.find((s) => s.id === task?.sourceId);
  const locked = busy || !!activeID;
  const ready = !!(task && source && provider?.available && !edit);
  const selectTask = (id: number, editing: boolean) => {
    choose(id);
    setReuse(0);
    setLimit(0);
    setEdit(editing ? "edit" : null);
  };
  const action = async (
    path: string,
    method = "POST",
    body?: unknown,
    toast?: string,
  ) => {
    setBusy(true);
    try {
      const res = await api<{ id?: number }>("/collect" + path, method, body);
      if (path === "" && res.id) choose(res.id);
      if (path.includes("mode=preview") && res.id) openPreview(res.id);
      if (method === "DELETE") choose(0);
      if (filter && (method === "DELETE" || path.startsWith("/run?")))
        setFilter(0);
      setEdit(null);
      setDetail(undefined);
      setLimit(0);
      await refresh();
      if (toast) notify(toast);
    } catch (e) {
      if (path.includes("mode=selected")) throw e;
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const run = (mode: string) =>
    void action(
      `/run?mode=${mode}&task=${task?.id}` +
        (mode === "preview" ? "&limit=" + (limit || task?.lookback) : ""),
    );
  const runs = status
    ? [
        ...status.runs,
        ...older.filter((r) => !status.runs.some((n) => n.id === r.id)),
      ]
    : [];
  const latest = runs[0];
  return (
    <div className="admin collect">
      <header className="topbar">
        <h1>采集管理</h1>
        <div className="x-actions">
          <button className="secondary" onClick={() => setBark(true)}>
            <Bell size={16} />
            通知
          </button>
          {activeID ? (
            <button
              className="secondary"
              disabled={busy || !active}
              onClick={() => void action(`/runs/${activeID}/cancel`)}
            >
              <Square size={15} />
              {active ? "停止本次" : "其他任务运行中"}
            </button>
          ) : (
            !!status?.tasks.length && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => {
                  setEdit("new");
                  changeProvider("");
                  setLimit(0);
                }}
              >
                <Plus size={16} />
                新增任务
              </button>
            )
          )}
        </div>
      </header>
      {active && (
        <div className="active-run" role="status">
          <RunSummary run={active} open={() => setDetail(active)} />
        </div>
      )}
      {error && (
        <p role="alert" className="error-banner">
          {error}
        </p>
      )}
      {!status && !error && <p className="muted-line">正在读取采集配置…</p>}
      {status && provider && (
        <div className={"admin-content" + (!ready ? " cg-editing" : "")}>
          <section className="admin-section x-task">
            {!!status.tasks.length && (
              <div className="saved-tasks">
                <div className="task-heading">
                  <h2>
                    采集任务 <small>{status.tasks.length}</small>
                  </h2>
                  {status.proxy && (provider.id === "x" || likes) && (
                    <span>已设置代理</span>
                  )}
                </div>
                <ul aria-label="已创建的采集任务">
                  {status.tasks.map((t) => {
                    const label =
                      status.providers.find((p) => p.id === t.provider)?.name ??
                      t.provider;
                    const selected = t.id === task?.id;
                    return (
                      <li key={t.id} className={selected ? "selected" : ""}>
                        <button
                          className="task-select"
                          aria-pressed={selected}
                          disabled={busy}
                          onClick={() => selectTask(t.id, false)}
                        >
                          <span className="x-mark">
                            {t.provider === "x-likes" ? (
                              <Heart size={19} />
                            ) : (
                              <Bookmark size={19} />
                            )}
                          </span>
                          <span>
                            <strong>{t.name}</strong>
                            <small>
                              #{t.id} · {t.name !== label && label + " · "}
                              {t.enabled
                                ? "每 " + t.minutes + " 分钟"
                                : "仅手动采集"}
                            </small>
                          </span>
                        </button>
                        <button
                          className="secondary"
                          disabled={locked || (selected && edit === "edit")}
                          title={
                            activeID ? "请等待采集结束再编辑" : "编辑 " + t.name
                          }
                          onClick={() => selectTask(t.id, true)}
                        >
                          <Settings2 size={15} />
                          编辑
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {!!activeID && <p>采集结束后可编辑任务。</p>}
              </div>
            )}
            {!ready && status.providers.some((p) => p.available) && (
              <div className="x-title">
                <div>
                  <h2>{task ? "编辑采集任务" : "新建采集任务"}</h2>
                  <p>
                    {task
                      ? `#${task.id} · ${task.name}`
                      : "选择来源和本地媒体源"}
                  </p>
                </div>
              </div>
            )}
            {!local.length ? (
              <div className="x-note">
                <p>请先添加可写的本地媒体源。</p>
                <button
                  className="text-button"
                  onClick={() => navigate("admin")}
                >
                  前往设置 <ChevronRight size={15} />
                </button>
              </div>
            ) : !status.providers.some((p) => p.available) ? (
              <div className="setup-needed">
                <h2>当前版本未启用采集</h2>
                <p>
                  换用包含采集组件的完整版镜像后，即可配置 X
                  书签和喜欢。已有采集记录仍可查看。
                </p>
                <details>
                  <summary>查看部署说明</summary>
                  <p>
                    使用发布包更新时选择完整版，源码构建时使用
                    BUILD_TARGET=full。更新前请备份数据目录。
                  </p>
                </details>
              </div>
            ) : !ready ? (
              <form
                key={task?.id || "new"}
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  let cookie = f.get("cookie") || "";
                  if (isX && !reuse && provider.credential) {
                    const token = String(f.get("auth_token") ?? "").trim();
                    const ct0 = String(f.get("ct0") ?? "").trim();
                    if (token || ct0 || !task) {
                      for (const [name, value] of [["auth_token", token], ["ct0", ct0]]) {
                        if (!value || /[;\s]/.test(value) || /^(auth_token|ct0)=/i.test(value)) {
                          const field = e.currentTarget.elements.namedItem(name) as HTMLInputElement;
                          field.setCustomValidity(`请填写 ${name} 的值，无需包含字段名。更新时请同时填写两项。`);
                          field.reportValidity();
                          field.setCustomValidity("");
                          return;
                        }
                      }
                      cookie = `auth_token=${token}; ct0=${ct0}`;
                    }
                  }
                  void action(
                    "",
                    task ? "PUT" : "POST",
                    {
                      id: task?.id,
                      provider: provider.id,
                      name: f.get("name"),
                      scope: f.get("scope") || "",
                      sourceId: Number(f.get("sourceId")),
                      minutes: Number(f.get("minutes")),
                      lookback: Number(f.get("lookback")),
                      enabled: f.has("enabled"),
                      cookie,
                      reuseTaskId: reuse?.id,
                    },
                    "采集配置已保存",
                  );
                }}
              >
                <fieldset disabled={locked}>
                  <div className="x-fields">
                    <label className="field">
                      采集来源
                      <select
                        disabled={!!task}
                        value={provider.id}
                        onChange={(e) => changeProvider(e.target.value)}
                      >
                        {status.providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      任务名称
                      <input
                        name="name"
                        maxLength={50}
                        placeholder={provider.name}
                        defaultValue={task?.name}
                      />
                    </label>
                  </div>
                  {!provider.available && (
                    <p className="x-warn">
                      未安装该采集组件，请使用 mytiktok:full 镜像。
                    </p>
                  )}
                  {provider.scope && (
                    <label className="field">
                      {provider.scope}
                      <input
                        name="scope"
                        key={provider.id}
                        defaultValue={task?.scope}
                        autoComplete="off"
                        required={likes}
                        placeholder={
                          likes ? "@your_name" : "可选，留空读取全部书签"
                        }
                      />
                    </label>
                  )}
                  {likes && (
                    <p>
                      填写当前登录账号主页上以 @
                      开头的用户名，别填昵称。只读取你点过红心的帖子。
                    </p>
                  )}
                  {likes && loginTasks.length > 0 && (
                    <label className="field">
                      X 登录信息
                      <select
                        value={reuse?.id || 0}
                        onChange={(e) => setReuse(Number(e.target.value))}
                      >
                        <option value={0}>
                          {task ? "保留当前登录或手动更新" : "手动填写 Cookie"}
                        </option>
                        {loginTasks.map((t) => (
                          <option key={t.id} value={t.id}>
                            复用 #{t.id} {t.name} 的登录
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {reuse && (
                    <p>
                      保存时复制已有登录信息。后续更新 Cookie
                      时，各任务独立管理。
                    </p>
                  )}
                  {provider.credential && !reuse && (
                    <>
                      {(isX ? ["auth_token", "ct0"] : ["cookie"]).map((name) => (
                        <label className="field" key={provider.id + name}>
                          {isX ? name : provider.credential}
                          <input
                            name={name}
                            type="password"
                            required={!task}
                            autoComplete="off"
                            placeholder={isX
                              ? task ? "两项都留空则保留原登录" : `只粘贴 ${name} 的值`
                              : task ? "已保存，留空保持原值" : provider.hint}
                          />
                        </label>
                      ))}
                      {isX && (
                        <details className="x-cookie-help">
                          <summary>如何获取 Cookie？多久换一次？</summary>
                          <ol>
                            <li>用电脑上的 Chrome 或 Edge 登录 x.com，按 F12。</li>
                            <li>打开「应用程序（Application）」→「存储」→「Cookie」→ https://x.com。</li>
                            <li>分别复制 auth_token 和 ct0 的「值（Value）」，粘贴到对应输入框，不用加字段名或分号。</li>
                          </ol>
                          <p>保存后点「测试连接」。连接正常就不用定期更换。退出该会话或提示登录失效时，重新登录并更新这两个值。</p>
                          <p>Cookie 可用于登录，请勿分享或截图。</p>
                        </details>
                      )}
                      <p>
                        凭证加密保存在服务端。仅采集有权保存的内容。非官方访问可能触发账号限制。
                      </p>
                    </>
                  )}
                  {!status.protected && (
                    <p className="x-warn">
                      当前未设访问密码，能打开 MyTiktok 的人都可查看采集内容。
                    </p>
                  )}
                  <label className="field">
                    保存到本地媒体源
                    <select
                      name="sourceId"
                      defaultValue={source?.id ?? local[0].id}
                    >
                      {local.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · {s.root}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>已有的 115 同步任务也会包含该媒体源下新下载的视频。</p>
                  <div className="x-fields">
                    <label className="field">
                      {likes ? "检查最近喜欢（条）" : "检查最近收藏（条）"}
                      <input
                        type="number"
                        name="lookback"
                        min={1}
                        max={1000}
                        required
                        defaultValue={task?.lookback ?? 50}
                      />
                    </label>
                    <label className="field">
                      采集间隔（分钟）
                      <input
                        type="number"
                        name="minutes"
                        min={10}
                        max={10080}
                        required
                        defaultValue={task?.minutes ?? 30}
                      />
                    </label>
                  </div>
                  <label className="x-toggle">
                    <input
                      type="checkbox"
                      name="enabled"
                      defaultChecked={task?.enabled}
                    />
                    开启定时采集
                  </label>
                  <div className="x-actions">
                    <button className="primary" disabled={!provider.available}>
                      <Check size={16} />
                      保存配置
                    </button>
                    {!!status.tasks.length && (
                      <button
                        className="secondary"
                        type="button"
                        onClick={() => setEdit(null)}
                      >
                        取消
                      </button>
                    )}
                    {task && (
                      <button
                        className="text-button"
                        type="button"
                        onClick={() => {
                          if (
                            confirm(
                              "删除此采集任务及其凭证？已下载视频、记录和去重信息会保留。",
                            )
                          )
                            void action("?task=" + task.id, "DELETE");
                        }}
                      >
                        删除任务
                      </button>
                    )}
                  </div>
                </fieldset>
              </form>
            ) : (
              task && (
                <>
                  <div className="x-summary">
                    <div>
                      <Folder size={17} />
                      {source?.name}
                      {(likes || provider.id === "x") &&
                      !/(^|[\\/])X$/.test(source?.root || "")
                        ? "/X"
                        : ""}{" "}
                      ·{" "}
                      {likes
                        ? "@" + task.scope.replace(/^@/, "") + " 的喜欢"
                        : task.scope
                          ? "文件夹 " + task.scope
                          : "全部书签"}
                    </div>
                    <div>
                      <Clock3 size={17} />
                      每次检查最近 {task.lookback} 条
                      {task.enabled && `，每 ${task.minutes} 分钟一次`}
                    </div>
                  </div>
                  {!activeID && (
                    <>
                      <div className="manual-box">
                        <h3>手动选择</h3>
                        <p>只读取列表和缩略图，选好后再下载。</p>
                        <div className="x-actions">
                          <select
                            aria-label="预览范围"
                            value={limit || task.lookback}
                            onChange={(e) => setLimit(Number(e.target.value))}
                          >
                            {[
                              ...new Set([
                                task.lookback,
                                20,
                                50,
                                100,
                                300,
                                1000,
                              ]),
                            ]
                              .sort((a, b) => a - b)
                              .map((n) => (
                                <option key={n} value={n}>
                                  最近 {n} 条
                                </option>
                              ))}
                          </select>
                          <button
                            disabled={locked}
                            className="primary"
                            onClick={() => run("preview")}
                          >
                            <ListChecks size={16} />
                            {likes ? "选择喜欢的视频" : "选择收藏"}
                          </button>
                        </div>
                        {task.enabled && (
                          <p>
                            定时任务仍会下载范围内的全部视频。仅需勾选时请暂停定时。
                          </p>
                        )}
                      </div>
                      <div className="x-actions cg-controls">
                        <button
                          className="secondary"
                          disabled={locked}
                          onClick={() => run("recent")}
                        >
                          <Play size={14} />
                          立即采集
                        </button>
                        <button
                          className="secondary"
                          disabled={locked}
                          onClick={() => {
                            if (
                              confirm(
                                "尝试下载当前任务全部可见的历史视频，可能占用较多空间。继续吗？",
                              )
                            )
                              run("history");
                          }}
                        >
                          补拉历史
                        </button>
                        <button
                          className="secondary"
                          disabled={locked}
                          onClick={() => run("check")}
                        >
                          测试连接
                        </button>
                        <button
                          className="secondary"
                          disabled={locked}
                          onClick={() => {
                            const {
                              id,
                              provider,
                              name,
                              scope,
                              sourceId,
                              minutes,
                              lookback,
                              enabled,
                            } = task;
                            void action("", "PUT", {
                              id,
                              provider,
                              name,
                              scope,
                              sourceId,
                              minutes,
                              lookback,
                              enabled: !enabled,
                            });
                          }}
                        >
                          {task.enabled ? "暂停定时" : "开启定时"}
                        </button>
                      </div>
                    </>
                  )}
                  <p className="x-note">
                    <button
                      className="text-button"
                      onClick={() => navigate("sync")}
                    >
                      管理 115 同步 <ChevronRight size={14} />
                    </button>
                  </p>
                </>
              )
            )}
          </section>
          <section className="admin-section x-history">
            <div className="section-title">
              <h2>采集记录</h2>
              <div className="cg-switch">
                <button
                  aria-pressed={!showLog}
                  onClick={() => setShowLog(false)}
                >
                  <LayoutGrid size={15} />
                  视频
                </button>
                <button aria-pressed={showLog} onClick={() => setShowLog(true)}>
                  <History size={15} />
                  运行日志
                </button>
              </div>
              {(status.tasks.length > 1 || filter > 0) && (
                <select
                  className="run-filter"
                  aria-label="筛选采集记录"
                  value={filter}
                  disabled={busy || !!previewID}
                  onChange={(e) => setFilter(Number(e.target.value))}
                >
                  <option value={0}>全部任务</option>
                  {status.tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      #{t.id} {t.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="icon-button"
                aria-label="刷新采集记录"
                onClick={() => {
                  bump((n) => n + 1);
                  void refresh();
                }}
              >
                <RefreshCw size={16} />
              </button>
            </div>
            {!runs.length && (
              <p className="cg-empty-log">
                {status.providers.some((p) => p.available)
                  ? "暂无记录。保存后先测试连接，再选择要下载的视频。"
                  : "暂无采集记录"}
              </p>
            )}
            {!showLog && latest && (
              <>
                {latest.id !== active?.id &&
                  (latest.status !== "completed" ||
                    latest.mode === "check" ||
                    latest.mode === "preview" ||
                    latest.message?.includes("请")) && (
                    <RunSummary run={latest} open={() => setDetail(latest)} />
                  )}
                <CollectGallery
                  key={filter}
                  task={filter}
                  revision={[
                    latest.id,
                    latest.status,
                    latest.saved,
                    revision,
                  ].join("-")}
                />
              </>
            )}
            {showLog &&
              runs.map((r) => (
                <RunSummary key={r.id} run={r} open={() => setDetail(r)} />
              ))}
            {showLog && runs.length >= 20 && (
              <button
                className="text-button"
                onClick={async () => {
                  try {
                    const more = await api<Status>(
                      "/collect?before=" +
                        runs[runs.length - 1].id +
                        "&task=" +
                        filter,
                    );
                    if (!more.runs.length) notify("已到最早记录");
                    setOlder((prev) => [
                      ...prev,
                      ...more.runs.filter(
                        (r) => !prev.some((x) => x.id === r.id),
                      ),
                    ]);
                  } catch (e) {
                    notify((e as Error).message);
                  }
                }}
              >
                更早记录
              </button>
            )}
          </section>
        </div>
      )}
      {bark && <BarkSettings close={() => setBark(false)} />}
      {detail && (
        <CollectItems
          run={detail.id}
          provider={detail.provider}
          preview={detail.preview}
          busy={locked}
          close={() => setDetail(undefined)}
          onSelect={(items) =>
            action("/run?mode=selected&task=" + detail.taskId, "POST", {
              previewId: detail.id,
              items,
            })
          }
        />
      )}
    </div>
  );
}
