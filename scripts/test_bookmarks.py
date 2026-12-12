"""Offline contract test against the exact gallery-dl extractor used in Docker."""
import json
import runpy
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from gallery_dl import extractor
from gallery_dl.extractor.twitter import TwitterAPI

collect = runpy.run_path(str(Path(__file__).parents[1] / "internal/app/bookmarks.py"))["collect"]


def media(n, kind):
    data = {"type": kind, "media_url_https": f"https://pbs.twimg.com/media/{n}.jpg",
            "original_info": {"width": 1280, "height": 720}}
    if kind != "photo":
        data["video_info"] = {"duration_millis": 3500, "variants": [
            {"bitrate": k, "url": f"https://video.twimg.com/{n}_{k}.mp4"}
            for k in (1000, 2000)]}
    return data


class Bookmarks(unittest.TestCase):
    def test_video_selection(self):
        def posts(ex):
            self.assertEqual(ex.cookies.get("auth_token", domain=".x.com"), "mock")
            self.assertEqual(ex.cookies.get("ct0", domain=".x.com"), "mock2")
            self.assertEqual(ex._proxies["https"], "http://localhost:4567")
            for idx, types in enumerate([[], ["photo", "video", "animated_gif", "video"]]):
                yield {"sortIndex": str(1797000000000 << 20), "user": {},
                       "legacy": {"lang": "en", "id_str": str(1450000000000000000 - idx),
                                  "entities": {}, "full_text": "Hello!" if idx else "Text",
                                  "extended_entities": {"media": [
                                      media(i, k) for i, k in enumerate(types, 1)]}}}
            self.fail("should stop after requested number of posts")

        cls = type(extractor.find("https://x.com/i/bookmarks"))
        out = StringIO()
        with patch.object(cls, "tweets", posts), patch.object(cls, "_transform_user",
                lambda *_: {"name": "tester"}), redirect_stdout(out):
            collect({"cookies": {"auth_token": "mock", "ct0": "mock2"}, "lookback": 2,
                     "proxy": "http://localhost:4567"})
        events = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual(events[:2], [{"checked": 1}, {"checked": 2}])
        self.assertEqual(events[-1], {"done": True})
        clips = events[2:-1]
        self.assertEqual([v["num"] for v in clips], [2, 4])
        for v in clips:
            self.assertTrue(v["thumbnail"].startswith("https://pbs.twimg.com/"))
            self.assertEqual(v["duration"], 3.5)
            self.assertTrue(v["url"].endswith("_2000.mp4"))
            self.assertEqual(v["post"], "1449999999999999999")
            self.assertEqual(v["caption"], "Hello!")
            self.assertEqual(v["bookmarked"], 1797000000)

    def test_own_likes(self):
        def posts(api, endpoint, variables, **kwargs):
            self.assertTrue(endpoint.endswith("/Likes"))
            self.assertEqual(variables["userId"], "123")
            self.assertEqual(api.extractor.cookies.get("auth_token", domain=".x.com"), "mock")
            yield {"user": {}, "legacy": {"lang": "en", "id_str": "1450000000000000001",
                   "entities": {}, "full_text": "A liked video",
                   "extended_entities": {"media": [media(1, "video")]}}}
            self.fail("lookback did not stop the likes timeline")

        cls = type(extractor.find("https://x.com/own_name/likes"))
        out = StringIO()
        with patch.object(TwitterAPI, "_user_id", return_value="123") as resolve, \
                patch.object(TwitterAPI, "_pagination_tweets", posts), \
                patch.object(cls, "_transform_user", lambda *_: {"name": "tester"}), redirect_stdout(out):
            collect({"scope": "@own_name", "likes": True, "lookback": 1,
                     "cookies": {"auth_token": "mock", "ct0": "mock2"}})
        resolve.assert_called_once_with("own_name")
        checked, video, done = map(json.loads, out.getvalue().splitlines())
        self.assertEqual(checked, {"checked": 1})
        self.assertEqual(video["bookmarked"], 0)
        self.assertEqual(video["caption"], "A liked video")
        self.assertEqual(video["duration"], 3.5)
        self.assertTrue(video["url"].endswith("_2000.mp4"))
        self.assertTrue(video["thumbnail"].startswith("https://pbs.twimg.com/"))
        self.assertEqual(done, {"done": True})

    def test_folder(self):
        cls = type(extractor.find("https://x.com/i/bookmarks"))
        def empty(ex):
            self.assertEqual(ex.user, "1234")
            return iter(())
        with patch.object(cls, "tweets", empty), redirect_stdout(StringIO()):
            collect({"scope": "1234", "cookies": {"auth_token": "mock", "ct0": "mock2"}, "lookback": 1})


if __name__ == "__main__":
    unittest.main()
