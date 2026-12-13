import { test, expect, type APIRequestContext } from "@playwright/test";

async function seed(request: APIRequestContext) {
  const sources = await (await request.get("/api/sources")).json();
  for (const s of sources) await request.delete(`/api/sources/${s.id}`);
  const dirs = await (await request.get("/api/directories?kind=local")).json();
  const created = await request.post("/api/sources", {
    data: {
      name: "浏览测试",
      kind: "local",
      root: dirs.root,
      intervalHours: 0,
    },
  });
  expect(created.ok()).toBe(true);
  const source = await created.json();
  await expect
    .poll(async () => {
      const j = await (await request.get("/api/jobs")).json();
      return j[0]?.status;
    })
    .toBe("completed");
  const feed = await (await request.get("/api/feed?sort=title")).json();
  const ocean = feed.items.find(
    (v: { title: string }) => v.title === "Ocean walk.mp4",
  );
  await request.put(`/api/videos/${ocean.id}/favorite`, {
    data: { value: true },
  });
  await request.put(`/api/videos/${ocean.id}/history`, {
    data: { position: 3 },
  });
  return source;
}
test("115 swipe plays buffered frames without reopening the stream", async ({
  page,
  request,
}) => {
  await seed(request);
  const feed = await (await request.get("/api/feed?sort=title")).json();
  const items = feed.items
    .slice(0, 3)
    .map((v: object) => ({ ...v, kind: "p115" }));
  await page.route("**/api/feed?*", (route) =>
    route.fulfill({ json: { items, next: "", total: items.length } }),
  );
  const requests: number[] = [];
  const watched: number[] = [];
  await page.route("**/api/videos/*/history", (route) => {
    watched.push(Number(route.request().url().split("/").at(-2)));
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/videos/*/play*", async (route) => {
    const id = Number(route.request().url().split("/").at(-2));
    requests.push(id);
    // A second cold start cannot succeed, even via the proxy.
    if (requests.indexOf(id) !== requests.length - 1) return route.abort();
    await route.continue();
  });
  await page.goto("/");
  const video = page.locator(".video-shell video");
  await expect.poll(() => watched.includes(items[0].id)).toBe(true);
  for (const [i, item] of items.entries()) {
    if (i === 0) continue;
    const next = page.locator(".preload video");
    await expect.poll(() => requests).toEqual(items.slice(0, i + 1).map((v) => v.id));
    await expect
      .poll(() => next.evaluate((v: HTMLVideoElement) => v.readyState))
      .toBeGreaterThanOrEqual(2);
    await expect(next).toHaveJSProperty("paused", true);
    await expect(next).toHaveJSProperty("muted", true);
    expect(watched).not.toContain(item.id);
    const buffered = await next.elementHandle();
    // The navigation gesture guard allows one move per 500 ms.
    if (i > 1) await page.waitForTimeout(520);
    await page.keyboard.press("ArrowDown");
    await expect(video).toHaveAttribute("src", new RegExp("/" + item.id + "/play"));
    expect(await video.evaluate((el, warm) => el === warm, buffered)).toBe(true);
    await expect.poll(() => watched.includes(item.id)).toBe(true);
    expect(requests.filter((id) => id === item.id)).toHaveLength(1);
  }
  await expect(page.locator(".preload video")).toHaveCount(0);
});

test("115 quick return keeps the idle video, pause and position without another download", async ({
  page,
  request,
}) => {
  await seed(request);
  const feed = await (await request.get("/api/feed?sort=title")).json();
  const items = feed.items.slice(0, 2).map((v: object) => ({ ...v, kind: "p115" }));
  await page.route("**/api/feed?*", (route) =>
    route.fulfill({ json: { items, next: "", total: 2 } }),
  );
  const streams: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.endsWith("/play")) streams.push(r.url());
  });
  await page.clock.install();
  await page.goto("/");
  const active = page.locator(".video-shell video");
  await expect.poll(() => active.evaluate(
    (v: HTMLVideoElement) => v.currentTime,
  )).toBeGreaterThan(0);
  const first = await active.elementHandle();
  await page.keyboard.press("Space");
  await page.getByLabel("播放进度").fill("3");
  await page.getByLabel("播放进度").blur();
  await expect(active).toHaveJSProperty("networkState", 1);
  await expect(active).toHaveJSProperty("seeking", false);
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveJSProperty("paused", false);
  await expect(active).toHaveJSProperty("networkState", 1);
  const second = await active.elementHandle();
  await page.waitForTimeout(550);
  await page.keyboard.press("ArrowUp");
  await expect(active).toHaveJSProperty("paused", true);
  expect(await active.evaluate((el, old) => el === old, first)).toBe(true);
  expect(await active.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(3, 1);
  expect(await page.locator("video").evaluateAll(
    (vs) => vs.every((v) => (v as HTMLVideoElement).paused),
  )).toBe(true);
  await page.waitForTimeout(550);
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveJSProperty("paused", false);
  expect(await active.evaluate((el, old) => el === old, second)).toBe(true);
  const previous = page.locator(".previous-buffer video");
  await expect(previous).toHaveJSProperty("paused", true);
  await expect(previous).toHaveJSProperty("muted", true);
  await expect(previous).toHaveAttribute("preload", "none");
  if (test.info().project.name === "mobile") {
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(active).toHaveJSProperty("paused", true);
  } else {
    await page.clock.fastForward(16000);
    await expect(active).toHaveJSProperty("paused", false);
  }
  await expect(previous).toHaveCount(0);
  await expect(page.locator("video")).toHaveCount(1);
  expect(streams).toHaveLength(2);
});

test("115 stalled direct connection switches to the NAS proxy once", async ({
  page,
  request,
}) => {
  await seed(request);
  const feed = await (await request.get("/api/feed?sort=title")).json();
  const item = { ...feed.items[0], kind: "p115" };
  await page.route("**/api/feed?*", (route) =>
    route.fulfill({ json: { items: [item], next: "", total: 1 } }),
  );
  const attempts: string[] = [];
  await page.route("**/api/videos/*/play*", (route) => {
    const query = new URL(route.request().url()).search;
    attempts.push(query);
    // Leave the direct request pending without a network error.
    if (query === "?proxy=1") return route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect
    .poll(() => page.locator(".video-shell video").evaluate(
      (v: HTMLVideoElement) => v.currentTime,
    ), { timeout: 6500 })
    .toBeGreaterThan(0);
  expect(attempts).toEqual(["", "?proxy=1"]);
});

test("search, filters, indexed folders and quick preview", async ({
  page,
  request,
}, info) => {
  const source = await seed(request);
  await page.goto("/");
  await page.getByRole("button", { name: "搜索媒体" }).click();
  for (const tab of ["首页", "我的收藏", "最近观看"]) {
    if (tab === "我的收藏")
      await page.getByRole("button", { name: "我的", exact: true }).click();
    if (tab !== "首页")
      await page.getByRole("button", { name: tab, exact: true }).click();
    await page.getByRole("textbox", { name: "搜索媒体" }).fill("Ocean walk");
    await expect(page.locator(".video-card")).toHaveCount(1);
    await page.getByRole("button", { name: "筛选媒体" }).click();
    await page.getByLabel("画幅筛选").selectOption("landscape");
    await expect(page.getByText("没有匹配的媒体")).toBeVisible();
    await page.getByLabel("画幅筛选").selectOption("portrait");
    await expect(page.locator(".video-card")).toHaveCount(1);
    await page.getByLabel("时长筛选").selectOption("long");
    await expect(page.getByText("没有匹配的媒体")).toBeVisible();
    await page.getByLabel("时长筛选").selectOption("short");
    await page.getByRole("button", { name: "查看结果" }).click();
    await expect(page.locator(".video-card")).toHaveCount(1);
  }
  await page.getByRole("button", { name: "文件速览", exact: true }).click();
  await expect(page.locator(".video-card")).toHaveCount(4);
  expect(
    (await page.locator(".video-card").first().boundingBox())!.y,
  ).toBeLessThanOrEqual(info.project.name === "desktop" ? 200 : 220);
  if (info.project.name === "desktop")
    await page
      .locator(".folder-sidebar")
      .getByRole("button", { name: "浏览测试" })
      .click();
  else await page.getByLabel("媒体源筛选").selectOption(String(source.id));
  await expect(page.locator(".folder-grid")).toContainText("旅行");
  await expect(page.locator(".video-card")).toHaveCount(3);
  await page
    .locator(".folder-grid")
    .getByRole("button", { name: /旅行/ })
    .click();
  await page
    .locator(".folder-grid")
    .getByRole("button", { name: /第二天/ })
    .click();
  await expect(page.locator(".video-card")).toHaveCount(1);
  await expect(page.locator(".breadcrumbs")).toContainText("第二天");
  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.locator(".file-row")).toHaveCount(1);
  await page.locator(".file-row").click();
  if (info.project.name === "desktop") {
    await expect(page.locator(".quick-preview video")).toBeVisible();
    await expect(
      page.locator(".quick-preview .desktop-video-details .video-details"),
    ).toContainText("旅行/第二天");
    await page.screenshot({
      path: "../artifacts/desktop-explorer-v2.png",
      fullPage: true,
    });
    await page.getByRole("button", { name: "打开播放器" }).click();
  } else {
    await expect(
      page.getByRole("dialog", { name: "媒体播放器" }),
    ).toBeVisible();
  }
  await expect(
    page.locator(".immersive-view .video-shell video"),
  ).toBeVisible();
  await page.getByRole("button", { name: "返回列表" }).click();
  await expect(page.locator(".file-row")).toHaveCount(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await request.delete(`/api/sources/${source.id}`);
});
test("long press opens information, movement cancels it, exit stops playback", async ({
  page,
  request,
}, info) => {
  const source = await seed(request);
  await page.goto("/");
  if (await page.getByRole("button", { name: "搜索媒体" }).isVisible())
    await page.getByRole("button", { name: "搜索媒体" }).click();
  await page.locator(".video-open").first().click();
  const shell = page.locator(".immersive-view .video-shell");
  const video = shell.locator("video");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
  const first = await video.getAttribute("src");
  // Synthetic touch objects also exercise handlers on the desktop browser project.
  await shell.evaluate((target) => {
    const e = new Event("touchstart", { bubbles: true });
    Object.defineProperty(e, "touches", {
      value: [{ clientX: 150, clientY: 400 }],
    });
    target.dispatchEvent(e);
  });
  const sheet = page.getByRole("dialog", { name: "视频基础信息" });
  await expect(sheet).toBeVisible();
  await expect(video).toHaveAttribute("src", first!);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(true);
  await expect(sheet).toContainText("分辨率");
  const bounds = await page.locator(".immersive-view").boundingBox();
  expect(bounds?.y).toBe(0);
  expect(bounds?.height).toBe(page.viewportSize()?.height);
  await page.screenshot({
    path: `../artifacts/${info.project.name}-info-v2.png`,
    fullPage: info.project.name === "desktop",
  });
  await shell.evaluate((target) => {
    const e = new Event("touchend", { bubbles: true });
    Object.defineProperty(e, "changedTouches", {
      value: [{ clientX: 150, clientY: 400 }],
    });
    target.dispatchEvent(e);
  });
  await page.getByRole("button", { name: "关闭视频信息" }).click();
  await expect(sheet).not.toBeVisible();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false);
  await shell.evaluate((target) => {
    for (const [type, y] of [
      ["touchstart", 500],
      ["touchmove", 200],
    ] as const) {
      const e = new Event(type, { bubbles: true });
      Object.defineProperty(e, "touches", {
        value: [{ clientX: 150, clientY: y }],
      });
      target.dispatchEvent(e);
    }
  });
  await page.waitForTimeout(650);
  await expect(sheet).not.toBeVisible();
  await shell.evaluate((target) => {
    const e = new Event("touchend", { bubbles: true });
    Object.defineProperty(e, "changedTouches", {
      value: [{ clientX: 150, clientY: 200 }],
    });
    target.dispatchEvent(e);
  });
  await expect(video).not.toHaveAttribute("src", first!);
  await page.getByRole("button", { name: "返回列表" }).click();
  await expect(page.locator("video")).toHaveCount(0);
  await request.delete(`/api/sources/${source.id}`);
});

test("portrait details stay visible and follow the current video on desktop", async ({
  page,
  request,
}, info) => {
  await seed(request);
  await page.route("**/api/feed?*", async (route) => {
    const data = await (await route.fetch()).json();
    const items = data.items.filter((item: { title: string }) =>
      ["Ocean walk.mp4", "Nested ocean.mp4"].includes(item.title),
    );
    await route.fulfill({ json: { items, total: items.length, next: "" } });
  });
  const desktop = info.project.name === "desktop";
  if (desktop) await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  const frame = page.locator(".home-player .video-shell");
  const details = page.locator(".home-player .desktop-video-details");
  await expect(frame).toBeVisible();
  if (desktop) {
    await expect(details.getByText("所在目录")).toBeInViewport();
    const box = (await frame.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(648);
    expect((await details.boundingBox())!.x).toBeGreaterThan(box.x + box.width);
    const before = await details.locator("h3").innerText();
    await page.getByRole("button", { name: "下一条", exact: true }).click();
    await expect(details.locator("h3")).not.toHaveText(before);
    await expect(details.locator("h3")).toHaveText(
      await frame.locator("h2").innerText(),
    );
    await page.getByRole("button", { name: "切换全屏" }).click();
    await expect(details).toBeHidden();
    await page.evaluate(() => document.exitFullscreen());
    await expect(details).toBeVisible();
  } else {
    await expect(details).toBeHidden();
    await page.getByRole("button", { name: "视频信息", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("所在目录");
  }
});

test("Douyin home: independent likes, mute, center pause and fullscreen", async ({
  page,
  request,
}, info) => {
  await seed(request);
  await page.goto("/");
  const video = page.locator(".home-player .video-shell video");
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
  await expect(page.locator(".source-badge")).toHaveCount(0);
  await expect(page.locator(".transport button")).toHaveCount(0);
  await page.getByRole("button", { name: "喜欢", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "取消喜欢", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "开启声音", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "静音", exact: true }),
  ).toBeVisible();
  await video.click({ position: { x: 100, y: 180 } });
  await expect(page.getByRole("button", { name: "继续播放" })).toBeVisible();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(true);
  await page.screenshot({
    path: `../artifacts/${info.project.name}-home-v3.png`,
  });
  await page.getByRole("button", { name: "继续播放" }).click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false);
  await page.getByRole("button", { name: "切换全屏" }).click();
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(true);
  await page.evaluate(() => document.exitFullscreen());
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await expect(page.locator(".home-player video")).toHaveCount(0);
  await expect(page.locator(".video-card")).toHaveCount(1);
  await expect(page.locator(".sidebar nav")).not.toContainText("最近观看");
});

test("sync task creation, schedule toggle and paginated cloud selection", async ({
  page,
  request,
}, info) => {
  const source = await seed(request);
  await page.route("**/api/p115/status", (r) =>
    r.fulfill({ json: { connected: true } }),
  );
  await page.route("**/api/directories?kind=p115*", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        entries: url.searchParams.get("cursor")
          ? [{ key: "22", name: "备份目标", dir: true }]
          : [{ key: "11", name: "其他目录", dir: true }],
        next: url.searchParams.get("cursor") ? "" : "256",
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "同步", exact: true }).click();
  await page.getByRole("button", { name: "新增同步任务" }).click();
  await page
    .getByLabel("本地目录", { exact: true })
    .selectOption(String(source.id));
  await page.getByRole("button", { name: "更多目录" }).click();
  await page.getByRole("button", { name: "备份目标" }).click();
  await page.getByLabel("开启定时同步", { exact: false }).uncheck();
  await page.getByRole("button", { name: "创建任务", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".sync-task")).toContainText("定时已关闭");
  const tasks = await (await request.get("/api/sync/tasks")).json();
  expect(tasks[0].target).toBe("22");
  expect(tasks[0].enabled).toBe(false);
  await page.getByRole("button", { name: "开启定时", exact: true }).click();
  await expect(page.locator(".sync-task")).toContainText("每 6 小时同步");
  await page.getByRole("button", { name: "关闭定时", exact: true }).click();
  await page.screenshot({
    path: `../artifacts/${info.project.name}-sync-v3.png`,
    fullPage: true,
  });
});

test("mobile controls shrink in portrait and disappear in landscape", async ({
  page,
  request,
}, info) => {
  test.skip(info.project.name !== "mobile", "Touch layout");
  await seed(request);
  await page.goto("/");
  const player = page.locator(".home-player .player-layout");
  const video = player.locator(".video-shell video");
  await expect(video).toBeVisible();
  await expect(player).toHaveClass(/controls-hidden/, { timeout: 6000 });
  await expect(player.locator(".video-bottom h2")).toBeHidden();
  const bottom = await player.locator(".video-bottom").boundingBox();
  expect(bottom!.height).toBeLessThanOrEqual(40);
  await page.screenshot({ path: "../artifacts/mobile-compact-idle.png" });
  await page.setViewportSize({ width: 915, height: 412 });
  await expect(player).toHaveClass(/touch-wide/);
  expect((await player.locator(".stage").boundingBox())!.width).toBe(915);
  await expect(player).toHaveClass(/controls-hidden/, { timeout: 6000 });
  await expect(player.locator(".player-actions")).toBeHidden();
  await expect(player.locator(".video-bottom")).toBeHidden();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false);
  await page.screenshot({ path: "../artifacts/mobile-wide-idle.png" });
  await video.tap({ position: { x: 400, y: 160 } });
  await expect(player).toHaveClass(/controls-visible/);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false);
  await expect(player.locator(".player-actions")).toBeVisible();
  await video.tap({ position: { x: 400, y: 160 } });
  await expect(page.getByRole("button", { name: "继续播放" })).toBeVisible();
  await page.waitForTimeout(2600);
  await expect(player).toHaveClass(/controls-visible/);
  await page.getByRole("button", { name: "继续播放" }).click();
  const seek = player.getByLabel("播放进度");
  await seek.dispatchEvent("pointerdown", { pointerId: 1 });
  await page.waitForTimeout(2600);
  await expect(player).toHaveClass(/controls-visible/);
  await seek.fill("4");
  await seek.dispatchEvent("pointerup", { pointerId: 1 });
  await expect(player).toHaveClass(/controls-hidden/, { timeout: 6000 });
  await video.tap({ position: { x: 400, y: 160 } });
  await page.waitForTimeout(220);
  await page.screenshot({ path: "../artifacts/mobile-wide-controls.png" });
});

test("audio, static image and pinch zoom reset", async ({
  page,
  request,
}, info) => {
  const source = await seed(request);
  const dirs = await (await request.get("/api/directories?kind=local")).json();
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const audio = path.join(dirs.root, "e2e-tone.wav"),
    picture = path.join(dirs.root, "e2e-still.jpg");
  try {
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440",
        "-t",
        "4",
        audio,
      ],
      { windowsHide: true },
    );
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=orange:s=600x400",
        "-frames:v",
        "1",
        picture,
      ],
      { windowsHide: true },
    );
    await request.post(`/api/sources/${source.id}/scan`);
    await expect
      .poll(async () => {
        const jobs = await (await request.get("/api/jobs")).json();
        return jobs[0]?.status;
      })
      .toBe("completed");
    await page.goto("/");
    await page.getByRole("button", { name: "搜索媒体", exact: true }).click();
    await page.getByRole("button", { name: "筛选媒体" }).click();
    await page.getByLabel("媒体类型", { exact: true }).selectOption("audio");
    await page.getByRole("button", { name: "查看结果" }).click();
    await expect(page.locator(".video-card")).toHaveCount(1);
    await page.locator(".video-open").click();
    const el = page.locator("audio.audio-element");
    await expect(el).toHaveCount(1);
    if (
      await page
        .getByRole("button", { name: "点击播放", exact: true })
        .isVisible()
    )
      await page.getByRole("button", { name: "点击播放", exact: true }).click();
    await expect
      .poll(() => el.evaluate((v: HTMLAudioElement) => v.currentTime))
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "返回列表" }).click();
    await expect(page.locator("audio")).toHaveCount(0);
    await page.getByRole("button", { name: "筛选媒体" }).click();
    await page.getByLabel("媒体类型", { exact: true }).selectOption("image");
    await page.getByRole("button", { name: "查看结果" }).click();
    await expect(page.locator(".video-card")).toHaveCount(1);
    await page.locator(".video-open").click();
    await expect(page.locator(".media-picture")).toBeVisible();
    await page.getByRole("button", { name: "图片信息", exact: true }).click();
    const details = page.getByRole("dialog", { name: "图片基础信息" });
    await expect(details).not.toContainText("时长");
    await expect(details).not.toContainText("声音");
    await page.getByRole("button", { name: "关闭图片信息" }).click();
    await expect(page.getByLabel("播放进度")).toHaveCount(0);
    const shell = page.locator(".immersive-view .video-shell");
    await shell.evaluate((target) => {
      for (const [type, points] of [
        [
          "touchstart",
          [
            [120, 160],
            [220, 160],
          ],
        ],
        [
          "touchmove",
          [
            [70, 160],
            [270, 160],
          ],
        ],
        ["touchend", []],
      ] as const) {
        const e = new Event(type, { bubbles: true });
        Object.defineProperty(e, "touches", {
          value: points.map(([clientX, clientY]) => ({ clientX, clientY })),
        });
        Object.defineProperty(e, "changedTouches", { value: [] });
        target.dispatchEvent(e);
      }
    });
    await expect(page.getByRole("button", { name: "恢复缩放" })).toBeVisible();
    await expect(page.locator(".media-picture")).toHaveAttribute(
      "style",
      /scale\(2\)/,
    );
    await page.getByRole("button", { name: "恢复缩放" }).click();
    await expect(page.locator(".media-picture")).toHaveAttribute(
      "style",
      /scale\(1\)/,
    );
    await page.screenshot({
      path: `../artifacts/${info.project.name}-mixed-media.png`,
    });
    await page.getByRole("button", { name: "返回列表" }).click();
  } finally {
    for (const file of [audio, picture])
      if (fs.existsSync(file)) fs.unlinkSync(file);
    await request.delete(`/api/sources/${source.id}`);
  }
});

test("home survives repeat navigation, empty search and browser Back with paused progress", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/");
  const video = page.locator(".home-player .video-shell video");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
  const id = await video.getAttribute("src");
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "继续播放" })).toBeVisible();
  await page.getByLabel("播放进度").fill("4");
  await page.getByRole("button", { name: "首页", exact: true }).click();
  await expect(video).toHaveAttribute("src", id!);
  await page.getByRole("button", { name: "搜索媒体" }).click();
  const query = page.getByRole("textbox", { name: "搜索媒体" });
  await expect(query).toBeFocused();
  await query.fill("无此片名");
  await expect(page.getByText("没有匹配的媒体")).toBeVisible();
  await page.getByRole("button", { name: "返回播放" }).click();
  await expect(video).toHaveAttribute("src", id!);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeCloseTo(4, 0);
  await expect(video).toHaveJSProperty("paused", true);
  await page.getByRole("button", { name: "搜索媒体" }).click();
  await query.fill("Ocean walk");
  await page.locator(".video-open").first().click();
  await page.getByRole("button", { name: "视频信息", exact: true }).click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.goBack();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.locator(".immersive-view")).toBeVisible();
  await page.goBack();
  await expect(query).toHaveValue("Ocean walk");
  await expect(page.locator(".immersive-view")).toHaveCount(0);
  await page.goBack();
  await expect(video).toHaveAttribute("src", id!);
});

test("favorite error, retry and removal keep list and count consistent", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/");
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await expect(page.getByText("还没有喜欢的内容")).toBeVisible();
  await page.getByRole("button", { name: "我的收藏" }).click();
  await page.getByRole("button", { name: "列表视图" }).click();
  const undo = page.getByRole("button", { name: /取消收藏 Ocean walk/ });
  await page.route(
    "**/api/videos/*/favorite",
    (route) =>
      route.fulfill({
        status: 500,
        json: { error: { message: "模拟保存错误" } },
      }),
    { times: 1 },
  );
  await undo.click();
  await expect(page.locator(".toast")).toContainText("取消收藏失败");
  await expect(page.locator(".toast .lucide-check")).toHaveCount(0);
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(page.locator(".file-row")).toHaveCount(0);
  await expect(page.getByText("还没有收藏", { exact: true })).toBeVisible();
  await expect(page.locator(".results-heading")).toContainText("0 项");
});

test("source dialog traps focus and handles Escape", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const add = page.getByRole("button", { name: "添加媒体源", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "添加媒体源" });
  await page.keyboard.press("Tab");
  await expect
    .poll(() => dialog.evaluate((d) => d.contains(document.activeElement)))
    .toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
});

test("drop waits for confirmation and only failed uploads remain for retry", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "上传音视频" }).click();
  const requests: string[] = [];
  await page.route("**/api/local/batch?*", async (route) => {
    requests.push(route.request().postDataBuffer()!.toString());
    await route.fulfill({
      json: {
        saved: 1,
        message: "",
        items:
          requests.length === 1
            ? [{ name: "one.mp4" }, { name: "two.mp4", error: "模拟错误" }]
            : [{ name: "two.mp4" }],
      },
    });
  });
  const drop = page.locator(".upload-drop");
  await drop.evaluate((el) => {
    const dataTransfer = new DataTransfer();
    for (const name of ["one.mp4", "two.mp4"])
      dataTransfer.items.add(new File(["test"], name, { type: "video/mp4" }));
    el.dispatchEvent(
      new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }),
    );
  });
  await expect(page.locator(".pending-files li")).toHaveCount(2);
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "上传 2 个文件" }).click();
  await expect(page.locator(".pending-files li")).toHaveCount(1);
  await page.getByRole("button", { name: "重试 1 个文件" }).click();
  await expect(page.locator(".pending-files li")).toHaveCount(0);
  expect(requests[1]).toContain("two.mp4");
  expect(requests[1]).not.toContain("one.mp4");
});
