import { test, expect } from "@playwright/test";

test("bookmarks setup, schedule, progress and stop", async ({ page }, info) => {
  const local = {
    id: 18,
    name: "私人视频",
    root: "/media/library",
    kind: "local",
  };
  let config = {
    id: 1,
    name: "X 收藏",
    provider: "x",
    scope: "",
    total: 0,
    sourceId: 0,
    enabled: false,
    minutes: 30,
    lookback: 50,
    lastRun: 0,
  };
  let active = false,
    stopped = false,
    checked = false;
  await page.route("**/api/sources", (r) =>
    r.fulfill({ json: [local, { id: 19, kind: "p115", name: "网盘" }] }),
  );
  await page.route("**/api/collect", async (r) => {
    const req = r.request();
    if (req.method() === "PUT" || req.method() === "POST") {
      expect(req.method()).toBe(config.sourceId ? "PUT" : "POST");
      const { cookie, ...next } = req.postDataJSON();
      expect(next.sourceId).toBe(local.id);
      if (!config.sourceId) expect(cookie).toBe("auth_token=fake; ct0=mock");
      config = { ...config, ...next, id: 1, name: next.name || "X 收藏" };
      return r.fulfill({ json: { ok: true } });
    }
    return r.fulfill({
      json: {
        providers: [
          {
            id: "x",
            name: "X 收藏",
            scope: "书签文件夹 ID",
            credential: "X Cookie",
            hint: "auth_token=…; ct0=…",
            available: true,
          },
        ],
        tasks: config.sourceId ? [config] : [],
        available: true,
        proxy: true,
        protected: false,
        total: 0,
        config,
        runs:
          checked || active || stopped
            ? [
                {
                  id: 7,
                  taskId: 1,
                  name: "X 收藏",
                  provider: "x",
                  mode: active || stopped ? "recent" : "check",
                  status: active
                    ? "running"
                    : stopped
                      ? "canceled"
                      : "completed",
                  started: 1797000000,
                  checked: 5,
                  found: 3,
                  saved: 0,
                  skipped: 0,
                  failed: 0,
                  message: active
                    ? "正在下载 @test"
                    : stopped
                      ? "已停止，保留下载完成的视频"
                      : "书签读取正常，本次未下载",
                },
              ]
            : [],
      },
    });
  });
  await page.route("**/api/collect/run*", (r) => {
    if (r.request().url().includes("mode=check")) checked = true;
    else active = true;
    return r.fulfill({ json: { id: 7 } });
  });
  await page.route("**/api/collect/runs/7/cancel", (r) => {
    active = false;
    stopped = true;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "采集", exact: true }).click();
  const input = page.getByLabel("auth_token", { exact: true });
  await expect(input).toBeVisible();
  const help = page.getByText("如何获取 Cookie？多久换一次？");
  await help.click();
  await expect(page.getByText("不用加字段名或分号")).toBeVisible();
  await help.click();
  await expect(
    page.getByLabel("保存到本地媒体源").getByRole("option"),
  ).toHaveCount(1);
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByLabel("采集间隔（分钟）")).toHaveValue("30");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: `../artifacts/${info.project.name}-collect.png`,
    fullPage: true,
  });
  await input.fill(" fake ");
  await page.getByLabel("ct0", { exact: true }).fill("mock");
  await page.getByRole("button", { name: "保存配置" }).click();
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByText("书签读取正常，本次未下载")).toBeVisible();
  await page.getByRole("button", { name: "开启定时" }).click();
  await expect(page.getByRole("button", { name: "暂停定时" })).toBeVisible();
  await page.getByRole("button", { name: "立即采集" }).click();
  await expect(page.getByText("正在下载 @test")).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑" })).toBeDisabled();
  await page.screenshot({
    path: `../artifacts/${info.project.name}-collect-running.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "停止本次" }).click();
  await expect(page.getByText("已停止，保留下载完成的视频")).toBeVisible();
  await page.getByRole("button", { name: "编辑" }).click();
  await expect(input).toHaveValue("");
});

test("manual picking, history and notification opt-in", async ({
  page,
}, info) => {
  let mode = "idle";
  let payload: number[] = [];
  const config = {
    id: 4,
    sourceId: 1,
    name: "旅行收藏",
    provider: "x",
    scope: "5678",
    minutes: 30,
    lookback: 50,
    enabled: false,
    total: 2,
  };
  const row = {
    id: 8,
    taskId: 4,
    name: config.name,
    provider: "x",
    mode: "recent",
    started: 1797000000,
    checked: 4,
    found: 2,
    saved: 1,
    failed: 0,
    skipped: 1,
    status: "completed",
    hasItems: true,
  };
  const base = {
    num: 1,
    duration: 32,
    author: "travel",
    cover: "",
    message: "",
    file: "",
    videoId: 0,
  };
  await page.route("**/api/sources", (r) =>
    r.fulfill({
      json: [{ id: 1, name: "旅行", root: "/media", kind: "local" }],
    }),
  );
  await page.route("**/api/collect", (r) =>
    r.fulfill({
      json: {
        providers: [
          {
            id: "x",
            name: "X 收藏",
            available: true,
            scope: "书签文件夹 ID",
            credential: "X Cookie",
          },
        ],
        tasks: [config, { ...config, id: 5, name: "摄影" }],
        runs:
          mode === "idle"
            ? [row]
            : [
                {
                  ...row,
                  id: 9,
                  mode,
                  preview: mode === "preview",
                  hasItems: mode !== "preview",
                },
                row,
              ],
      },
    }),
  );
  const titles = [
    "城市漫步",
    "海上日落",
    "蓝调时刻，从山顶看远处的灯火慢慢亮起",
    "湖畔的清晨",
    "云的影子",
    "归途",
    "在海风里等一场日落",
    "雪山",
    "林间",
  ];
  await page.route("**/api/collect/videos?*", (r) => {
    const q = new URL(r.request().url()).searchParams.get("q") || "";
    const clips = titles
      .map((title, i) => {
        const [sky, water, light] = [
          ["#e2b48d", "#51576d", "#ffefbf"],
          ["#bd6959", "#533b52", "#ffb966"],
          ["#7b91bf", "#243460", "#fee1ac"],
          ["#8cb7be", "#24515d", "#f0ecd2"],
        ][i % 4];
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250"><defs><linearGradient id="h" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="${light}"/></linearGradient></defs><path fill="url(#h)" d="M0 0H400V250H0z"/><circle fill="${light}" cx="${90 + 29 * i}" cy="92" r="32"/><path fill="${water}" d="M0 170L${43 + i * 20} 86 167 150 278 ${55 + i * 12} 400 166V250H0z"/><path fill="${sky}" opacity=".5" d="M0 183H400V250H0z"/></svg>`;
        return {
          ...base,
          id: i + 1,
          post: String(345 + i),
          title,
          size: (4 + i) * 1048576,
          cover: "data:image/svg+xml," + encodeURIComponent(svg),
          file: "X/" + (345 + i) + "_1.mp4",
          savedAt: 1797000000,
          provider: "x",
          task: config.name,
        };
      })
      .filter((c) => c.title.includes(q));
    return r.fulfill({
      json: {
        items: clips,
        total: clips.length,
        bytes: clips.reduce((n, c) => n + c.size, 0),
        more: false,
      },
    });
  });
  await page.route("**/api/collect?task=5", (r) =>
    r.fulfill({
      json: {
        providers: [{ id: "x", name: "X 收藏", available: true }],
        tasks: [config, { ...config, id: 5, name: "摄影" }],
        runs: [],
      },
    }),
  );
  await page.route("**/api/collect/runs/*/items*", (r) => {
    const preview = mode === "preview" && r.request().url().includes("runs/9/");
    return r.fulfill({
      json: {
        items: [
          {
            ...base,
            id: 1,
            title: "城市漫步",
            post: "345",
            size: preview ? 0 : 4194304,
            status: preview ? "pending" : "saved",
          },
          {
            ...base,
            id: 2,
            title: "海上日落",
            post: "678",
            size: preview ? 0 : 5242880,
            status: preview ? "pending" : "skipped",
          },
        ],
        more: false,
      },
    });
  });
  await page.route("**/api/collect/run?*", (r) => {
    const u = new URL(r.request().url());
    mode = u.searchParams.get("mode")!;
    expect(u.searchParams.get("task")).toBe("4");
    if (mode === "selected") {
      payload = r.request().postDataJSON().items;
      expect(r.request().postDataJSON().previewId).toBe(9);
    }
    return r.fulfill({ json: { id: 9 } });
  });
  let bark = {
    configured: false,
    enabled: false,
    auth: true,
    collection: true,
    sync: true,
    lastAt: 0,
    lastResult: "",
  };
  await page.route("**/api/notifications/bark", (r) => {
    if (r.request().method() === "PUT") {
      const data = r.request().postDataJSON();
      expect(data.key).toBe("fixture");
      bark = { ...bark, configured: true, enabled: data.enabled };
    }
    return r.fulfill({ json: bark });
  });
  await page.route("**/api/notifications/bark/test", (r) => {
    bark.lastAt = 1797000000;
    bark.lastResult = "推送成功";
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "采集", exact: true }).click();
  await expect(page.getByText(/4.0 MB/)).toBeVisible();
  await page.getByLabel("筛选采集记录").selectOption("5");
  await expect(page.getByText(/暂无记录/)).toBeVisible();
  await page.getByLabel("筛选采集记录").selectOption("0");
  await expect(page.getByText(/4.0 MB/)).toBeVisible();
  await page.screenshot({
    path: "../artifacts/" + info.project.name + "-gallery.png",
    scale: "css",
  });
  await page.getByLabel("搜索采集视频").fill("日落");
  await expect(page.locator(".cg-tile")).toHaveCount(2);
  await page.getByRole("button", { name: /海上日落/ }).click();
  const viewer = page.getByRole("dialog", { name: "视频预览" });
  await expect(viewer.getByText("X/346_1.mp4")).toBeVisible();
  await viewer.getByRole("button", { name: "下一个视频" }).click();
  await expect(viewer.getByText("在海风里等一场日落")).toBeVisible();
  await viewer.getByRole("button", { name: "关闭预览" }).click();
  await page.getByRole("button", { name: "运行日志" }).click();
  await page.getByRole("button", { name: "文件明细" }).click();
  await expect(
    page.getByRole("dialog", { name: "文件明细" }).getByText("城市漫步"),
  ).toBeVisible();
  await page.getByRole("button", { name: "关闭明细" }).click();
  await page.getByRole("button", { name: "视频", exact: true }).click();
  await page.getByRole("button", { name: "选择收藏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "选择收藏" });
  await dialog.getByRole("checkbox", { name: /海上日落/ }).check();
  await expect(dialog.getByRole("button", { name: /采集所选/ })).toBeEnabled();
  await page.screenshot({
    path: `../artifacts/${info.project.name}-collect-pick.png`,
  });
  await dialog.getByRole("button", { name: /采集所选/ }).click();
  await expect.poll(() => payload).toEqual([2]);
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "通知", exact: true }).click();
  await expect(page.getByLabel("启用自动通知")).not.toBeChecked();
  await page.getByLabel("设备密钥").fill("fixture");
  await page.getByLabel("启用自动通知").check();
  await page.getByRole("button", { name: "保存通知设置" }).click();
  await page.getByRole("button", { name: "发送测试" }).click();
  await expect(page.getByText(/推送成功/)).toBeVisible();
  await page.getByRole("button", { name: "关闭通知" }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "配置通知" }).click();
  await expect(page.getByLabel("启用自动通知")).toBeChecked();
  await page.getByRole("button", { name: "关闭通知" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
});

test("likes reuse a saved X login without exposing the cookie", async ({
  page,
}, info) => {
  const first = {
    id: 7,
    name: "我的书签",
    provider: "x",
    scope: "",
    sourceId: 1,
    minutes: 30,
    lookback: 50,
    enabled: false,
    total: 1,
  };
  const tasks = [first];
  const providers = [
    {
      id: "x",
      name: "X · 我的书签",
      scope: "书签文件夹 ID",
      credential: "X Cookie",
      available: true,
    },
    {
      id: "x-likes",
      name: "X · 我的喜欢",
      scope: "我的 X 用户名",
      credential: "X Cookie",
      available: true,
    },
  ];
  await page.route("**/api/sources", (r) =>
    r.fulfill({
      json: [{ id: 1, kind: "local", root: "/media", name: "视频" }],
    }),
  );
  let preview = false;
  await page.route("**/api/collect", async (r) => {
    if (r.request().method() === "POST") {
      const body = r.request().postDataJSON();
      expect(body).toMatchObject({
        provider: "x-likes",
        scope: "@own_name",
        reuseTaskId: 7,
        cookie: "",
        enabled: false,
      });
      tasks.push({
        ...first,
        provider: body.provider,
        id: 8,
        scope: body.scope,
        name: "X · 我的喜欢",
      });
      return r.fulfill({ json: { id: 8 } });
    }
    return r.fulfill({
      json: {
        providers,
        tasks,
        proxy: true,
        protected: true,
        runs: preview
          ? [
              {
                id: 21,
                taskId: 8,
                provider: "x-likes",
                mode: "preview",
                status: "completed",
                name: tasks[1].name,
                preview: true,
                checked: 2,
                found: 1,
                started: 1797000000,
              },
            ]
          : [],
      },
    });
  });
  await page.route("**/api/collect/run?*", (r) => {
    const params = new URL(r.request().url()).searchParams;
    expect(params.get("task")).toBe("8");
    expect(params.get("mode")).toBe("preview");
    preview = true;
    return r.fulfill({ json: { id: 21 } });
  });
  await page.route("**/api/collect/runs/21/items*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: 1,
            author: "tester",
            title: "视频一",
            post: "123",
            num: 1,
            status: "pending",
          },
        ],
        more: false,
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "采集", exact: true }).click();
  await page.getByRole("button", { name: "新增任务" }).click();
  await page.getByLabel("采集来源").selectOption("x-likes");
  await expect(page.getByLabel("书签文件夹 ID")).toHaveCount(0);
  await expect(page.getByLabel("X 登录信息")).toHaveValue("7");
  await expect(page.getByLabel("auth_token", { exact: true })).toHaveCount(0);
  await page.getByLabel("我的 X 用户名").fill("@own_name");
  await page.getByLabel("X 登录信息").selectOption("0");
  await expect(page.getByLabel("auth_token", { exact: true })).toBeEmpty();
  await page.getByLabel("X 登录信息").selectOption("7");
  await page.screenshot({
    path: "../artifacts/" + info.project.name + "-likes.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "保存配置" }).click();
  await expect(page.getByText(/@own_name 的喜欢/)).toBeVisible();
  await page.getByRole("button", { name: "选择喜欢的视频" }).click();
  const dialog = page.getByRole("dialog", { name: "选择喜欢的视频" });
  await expect(dialog.getByRole("link", { name: "原帖" })).toHaveAttribute(
    "href",
    "https://x.com/i/status/123",
  );
  await expect(dialog.getByRole("checkbox")).toBeEnabled();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBeTruthy();
});

test("one saved likes task stays editable and protects its media source", async ({
  page,
}, info) => {
  const task = {
    id: 2,
    provider: "x-likes",
    name: "X · 我的喜欢",
    scope: "@own_name",
    sourceId: 2,
    minutes: 30,
    lookback: 50,
    enabled: false,
    total: 40,
  };
  const providers = [
    { id: "x", name: "X · 我的书签", credential: "X Cookie", available: true },
    {
      id: "x-likes",
      name: "X · 我的喜欢",
      scope: "我的 X 用户名",
      credential: "X Cookie",
      available: true,
    },
  ];
  await page.route("**/api/sources", (r) =>
    r.fulfill({
      json: [
        { id: 1, kind: "p115", root: "0", name: "网盘" },
        {
          id: 2,
          kind: "local",
          root: "/media",
          name: "本地视频",
          collectTasks: 1,
        },
      ],
    }),
  );
  await page.route("**/api/collect", (r) => {
    const req = r.request();
    if (req.method() !== "GET") {
      expect(req.method()).toBe("PUT");
      const body = req.postDataJSON();
      expect(body).toMatchObject({
        id: 2,
        name: task.name,
        provider: "x-likes",
        scope: task.scope,
        cookie: "",
        sourceId: 2,
        enabled: false,
        minutes: 60,
        lookback: 20,
      });
      expect(body.reuseTaskId).toBeUndefined();
      task.minutes = body.minutes;
      task.lookback = body.lookback;
      return r.fulfill({ json: { id: 2, ok: true } });
    }
    return r.fulfill({
      json: {
        tasks: [task],
        providers,
        runs: [],
        protected: true,
        proxy: true,
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "采集", exact: true }).click();
  const list = page.getByRole("list", { name: "已创建的采集任务" });
  const edit = list.getByRole("button", { name: "编辑", exact: true });
  await expect(list.getByText(task.name)).toBeVisible();
  await expect(edit).toBeInViewport();
  await page.screenshot({
    path: "../artifacts/" + info.project.name + "-saved-likes.png",
    scale: "css",
  });
  await page.getByRole("button", { name: "新增任务" }).click();
  await expect(
    page.getByRole("heading", { name: "新建采集任务" }),
  ).toBeVisible();
  await edit.click();
  await expect(
    page.getByRole("heading", { name: "编辑采集任务" }),
  ).toBeVisible();
  await expect(page.getByLabel("我的 X 用户名")).toHaveValue(task.scope);
  await expect(page.getByLabel("auth_token", { exact: true })).toBeEmpty();
  await page.getByLabel("检查最近喜欢（条）").fill("20");
  await page.getByLabel("采集间隔（分钟）").fill("60");
  await page.getByRole("button", { name: "保存配置" }).click();
  await expect(page.getByText("每次检查最近 20 条")).toBeVisible();
  await edit.click();
  await expect(page.getByLabel("采集间隔（分钟）")).toHaveValue("60");
  await expect(page.getByLabel("开启定时采集")).not.toBeChecked();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBeTruthy();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByText(/关联 1 个采集任务/)).toBeVisible();
  await page.getByRole("button",{name:"更多操作 本地视频"}).click();
  await expect(
    page.getByRole("button", { name: "删除 本地视频" }),
  ).toBeDisabled();
});
