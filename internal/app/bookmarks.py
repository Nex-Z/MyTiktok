"""One isolated gallery-dl session. Only newline-delimited events go to stdout."""
import json
import logging
import re
import sys
from datetime import timezone

from gallery_dl import config, exception, extractor, output
from gallery_dl.extractor.message import Message


def emit(**data):
    print(json.dumps(data), flush=True)


def collect(settings):
    opts = {
        "cookies": settings["cookies"], "ratelimit": "abort", "retries": 2,
        "timeout": 25, "videos": True, "text-tweets": True, "articles": False,
        "quoted": False, "previews": False, "proxy-env": False,
    }
    if settings.get("proxy"):
        opts["proxy"] = settings["proxy"]
    for name, value in opts.items():
        config.set(("extractor", "twitter"), name, value)

    scope = settings.get("scope")
    if settings.get("likes"):
        if not re.fullmatch(r"@?[a-zA-Z0-9_]{1,15}", scope or ""):
            raise ValueError("Invalid X handle")
        timeline = extractor.find(f"https://x.com/{scope.removeprefix('@')}/likes")
    else:
        timeline = extractor.find("https://x.com/i/history/bookmarks/" + scope
                                  if scope else "https://x.com/i/bookmarks")
    # gallery-dl exposes the preview on the source entity, before flattening it.
    extract_files = timeline._extract_files
    def with_thumbnails(data, tweet):
        files = extract_files(data, tweet)
        for entity in data.get("extended_entities", {}).get("media", []):
            if entity.get("type") != "video":
                continue
            variants = {v.get("url") for v in entity.get("video_info", {}).get("variants", [])}
            for item in files:
                if item.get("url") in variants:
                    item["thumbnail"] = entity.get("media_url_https")
        return files
    timeline._extract_files = with_thumbnails
    checked = left = 0
    for kind, url, item in timeline:
        if kind == Message.Directory:
            checked += 1
            left = item["count"]
            emit(checked=checked)
        elif kind == Message.Url:
            left -= 1
            if item.get("type") == "video":
                date = item.get("date_bookmarked")
                emit(post=str(item["tweet_id"]), num=item["num"], url=url,
                     thumbnail=item.get("thumbnail"), duration=item.get("duration", 0),
                     author=item["author"].get("name") or "unknown",
                     caption=(item.get("content") or "")[:2000],
                     bookmarked=int(date.replace(tzinfo=timezone.utc).timestamp()) if date else 0)
        if not left and checked == settings["lookback"]:
            break
    emit(done=True)


if __name__ == "__main__":
    output.initialize_logging(logging.CRITICAL)
    logging.disable(logging.CRITICAL)
    try:
        settings = json.load(sys.stdin)
        collect(settings)
    except exception.NotFoundError:
        emit(error="user" if settings.get("likes") else "extract")
    except (exception.AuthenticationError, exception.AuthorizationError, exception.AuthRequired):
        emit(error="auth")
    except Exception as exc:
        # Upstream exception text may contain private URLs or headers.
        message = str(exc).lower()
        if "rate limit" in message or "429" in message:
            emit(error="rate")
        elif any(term in message for term in ("authenticate", "401 ", "403 ", "login required")):
            emit(error="auth")
        else:
            emit(error="extract")
