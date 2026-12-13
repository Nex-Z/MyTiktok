import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { unlinkSync } from "node:fs";
import { join } from "node:path";

test("HEVC with AAC renders video frames, seeks and stops on swipe", async ({
  page,
  request,
}) => {
  for (const s of await (await request.get("/api/sources")).json())
    await request.delete(`/api/sources/${s.id}`);
  const { root } = await (await request.get("/api/directories?kind=local")).json();
  const file = join(root, "compat-hevc.mp4");
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=440", "-t", "12",
    "-c:v", "libx265", "-preset", "ultrafast", "-x265-params",
    "pools=1:log-level=error", "-tag:v", "hvc1", "-c:a", "aac", file,
  ], { windowsHide: true });
  const source = await (await request.post("/api/sources", {
    data: { name: "兼容测试", kind: "local", root, intervalHours: 0 },
  })).json();
  try {
    await expect.poll(async () =>
      (await (await request.get("/api/jobs")).json())[0]?.status,
    ).toBe("completed");
    const { items } = await (await request.get("/api/feed?sort=title")).json();
    const hevc = items.find((v: { title: string }) => v.title === "compat-hevc.mp4");
    const native = items.find((v: { title: string }) => v.title === "Ocean walk.mp4");
    const first = items.find((v: { title: string }) => v.title === "Evening light.mp4");
    const cloud = test.info().project.name === "mobile";
    const queue = cloud ? [first, { ...hevc, kind: "p115" }, native] : [hevc, native];
    await page.route("**/api/feed?*", (route) => route.fulfill({
      json: { items: queue, total: queue.length, next: "" },
    }));
    const streams: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("compat=1")) streams.push(r.url());
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const video = page.locator(".video-shell video");
    if (cloud) {
      await expect.poll(() => page.locator(".preload video").evaluate(
        (v: HTMLVideoElement) => !v.hasAttribute("src") || v.readyState >= 2,
      )).toBe(true);
      expect(streams).toHaveLength(0);
      await page.keyboard.press("ArrowDown");
    }
    await expect(video).toHaveAttribute("src", new RegExp("/" + hevc.id + "/play"));
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) =>
      v.videoWidth > 0 && v.currentTime > 0 && v.getVideoPlaybackQuality().totalVideoFrames > 1,
    ), { timeout: 8000 }).toBe(true);
    const transcoded = streams.length > 0;
    await page.getByLabel("播放进度").fill("6");
    await expect.poll(async () =>
      (await (await request.get("/api/videos/" + hevc.id)).json()).position,
      { timeout: 9000 },
    ).toBeGreaterThanOrEqual(6);
    await page.getByLabel("播放进度").blur();
    await page.keyboard.press("ArrowDown");
    await expect(video).toHaveAttribute("src", new RegExp("/" + native.id + "/play"));
    await expect(video).toHaveJSProperty("paused", false);
    await expect(page.locator('video[src*="compat=1"]')).toHaveCount(0);
    expect(streams).toHaveLength(transcoded ? 2 : 0);
    await page.getByRole("button", { name: "视频信息", exact: true }).click();
    await page.getByRole("button", { name: "兼容播放", exact: true }).click();
    await expect(video).toHaveAttribute("src", /compat=1/);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) =>
      v.videoWidth > 0 && v.currentTime > 0 && !v.paused,
    ), { timeout: 8000 }).toBe(true);
  } finally {
    await request.delete("/api/sources/" + source.id);
    unlinkSync(file);
  }
});
