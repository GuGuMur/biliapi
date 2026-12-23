"""Vercel Python serverless function for fetching Bilibili user videos."""

from __future__ import annotations

from datetime import datetime
import hashlib
import hmac
import html
from http.server import BaseHTTPRequestHandler
import json
import os
import re
import time
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse

import httpx

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

MIXIN_KEY_ENC_TAB = (
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
)

CACHE_TTL = 60.0
_RESPONSE_CACHE: dict[str, tuple[dict[str, Any], float]] = {}
_SESSION_CACHE: dict[str, Any] | None = None


def _mixin_key(orig: str) -> str:
    return "".join(orig[i] for i in MIXIN_KEY_ENC_TAB if i < len(orig))[:32]


def _duration_to_sec(val: Any) -> int:
    if isinstance(val, int):
        return val
    if isinstance(val, str):
        total = 0
        for part in val.split(":"):
            total = total * 60 + (int(part) if part.isdigit() else 0)
        return total
    return 0


def _format_media(item: dict[str, Any]) -> dict[str, Any]:
    title = html.unescape(re.sub(r"</?em[^>]*>", "", str(item.get("title") or "")))
    raw_pic = str(item.get("pic") or item.get("cover") or "")
    alias_match = re.search(r"《(.+?)》", title)
    ts = int(item.get("pubdate") or item.get("created") or 0)
    date_str = datetime.fromtimestamp(ts).strftime("%Y-%m-%d") if ts else ""
    return {
        "id": item.get("cid") or item.get("bvid") or item.get("aid"),
        "aid": int(item["aid"]),
        "bvid": item.get("bvid"),
        "artist": item.get("author") or (item.get("owner") or {}).get("name") or "",
        "title": title,
        "alias": alias_match.group(1) if alias_match else None,
        "album": item.get("bvid") or item.get("aid"),
        "artwork": f"https:{raw_pic}" if raw_pic.startswith("//") else raw_pic,
        "duration": _duration_to_sec(item.get("duration") or item.get("duration_text")),
        "date": date_str,
    }


def _get_session(client: httpx.Client, force_refresh: bool = False) -> dict[str, Any]:
    global _SESSION_CACHE
    now = time.time()
    if not force_refresh and _SESSION_CACHE and now < _SESSION_CACHE["expires_at"]:
        return _SESSION_CACHE

    spi = client.get(
        "https://api.bilibili.com/x/frontend/finger/spi",
        headers={"User-Agent": USER_AGENT, "Referer": "https://www.bilibili.com/"},
    ).json()["data"]

    ts = int(now)
    hexsign = hmac.new(b"XgwSnGZ1p", f"ts{ts}".encode(), hashlib.sha256).hexdigest()
    ticket_data = client.post(
        "https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket",
        params={"key_id": "ec02", "hexsign": hexsign, "context[ts]": ts, "csrf": ""},
        headers={"User-Agent": USER_AGENT},
    ).json()["data"]

    nav = ticket_data["nav"]
    img_key = nav["img"].rsplit("/", 1)[-1].split(".", 1)[0]
    sub_key = nav["sub"].rsplit("/", 1)[-1].split(".", 1)[0]
    mixin = _mixin_key(img_key + sub_key)
    expires = int(ticket_data.get("created_at") or ts) + int(ticket_data.get("ttl") or 3600)

    cookies = [
        f"buvid3={spi['b_3']}",
        f"buvid4={spi.get('b_4', '')}",
        f"b_nut={ts}",
        f"bili_ticket={ticket_data['ticket']}",
        f"bili_ticket_expires={expires}",
    ]
    if extra := os.environ.get("BILI_COOKIE", "").strip():
        cookies.append(extra)

    _SESSION_CACHE = {
        "mixin_key": mixin,
        "cookie": "; ".join(cookies),
        "expires_at": now + 1800,
    }
    return _SESSION_CACHE


def _sign_wbi(params: dict[str, Any], mixin_key: str) -> dict[str, str]:
    signed = {k: v for k, v in params.items() if v is not None}
    signed["wts"] = str(int(time.time()))
    filtered = {
        k: "".join(ch for ch in str(v) if ch not in "!'()*")
        for k, v in sorted(signed.items())
    }
    w_rid = hashlib.md5((urlencode(filtered) + mixin_key).encode("utf-8")).hexdigest()
    return {**filtered, "w_rid": w_rid}


def fetch_user_videos(uid: str, pn: int = 1, ps: int = 30, bypass_cache: bool = False) -> dict[str, Any]:
    cache_key = f"{uid}:{pn}:{ps}"
    if not bypass_cache and cache_key in _RESPONSE_CACHE:
        val, exp = _RESPONSE_CACHE[cache_key]
        if time.time() < exp:
            return val

    last_err: Exception | None = None
    with httpx.Client(timeout=12.0) as client:
        for attempt in range(3):
            try:
                sess = _get_session(client, force_refresh=attempt > 0)
                params = _sign_wbi(
                    {
                        "mid": uid,
                        "ps": ps,
                        "tid": 0,
                        "pn": pn,
                        "web_location": 1550101,
                        "order_avoided": "true",
                        "order": "pubdate",
                        "keyword": "",
                        "platform": "web",
                        "dm_img_list": "[]",
                        "dm_img_str": "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ",
                        "dm_cover_img_str": (
                            "QU5HTEUgKE5WSURJQSwgTlZJRElBIEdlRm9yY2UgR1RYIDE2NTAgKDB4MDAwMDFGOTEp"
                            "IERpcmVjdDNEMTEgdnNfNV8wIHBzXzVfMCwgRDNEMTEpR29vZ2xlIEluYy4gKE5WSURJQS"
                        ),
                        "dm_img_inter": '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
                    },
                    sess["mixin_key"],
                )
                resp = client.get(
                    "https://api.bilibili.com/x/space/wbi/arc/search",
                    params=params,
                    headers={
                        "User-Agent": USER_AGENT,
                        "Accept": "application/json, text/plain, */*",
                        "Origin": "https://space.bilibili.com",
                        "Referer": f"https://space.bilibili.com/{uid}/video",
                        "Cookie": sess["cookie"],
                    },
                )
                resp.raise_for_status()
                body = resp.json()
                if body.get("code") == 0 and ((body.get("data") or {}).get("list") or {}).get("vlist") is not None:
                    data = body["data"]
                    page_info = data["page"]
                    result = {
                        "isEnd": page_info["pn"] * page_info["ps"] >= page_info["count"],
                        "data": [_format_media(v) for v in data["list"]["vlist"]],
                    }
                    _RESPONSE_CACHE[cache_key] = (result, time.time() + CACHE_TTL)
                    return result
                last_err = RuntimeError(f"Bilibili code={body.get('code')}: {body.get('message')}")
                if body.get("code") not in (-352, -799, -403):
                    break
            except Exception as exc:
                last_err = exc
            time.sleep(0.4 * (attempt + 1))

    raise last_err or RuntimeError("Failed to fetch Bilibili videos")


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        if path in ("/", "/api"):
            self._send_json(200, {"status": True, "message": "deployed successfully (python)"})
            return

        match = re.match(r"^(?:/api)?/bili/(\d+)$", path)
        if not match:
            self._send_json(404, {"error": "Not Found"})
            return

        uid = match.group(1)
        qs = parse_qs(parsed.query)
        pn = max(int((qs.get("pn") or qs.get("page") or ["1"])[0]), 1)
        ps = min(max(int((qs.get("ps") or ["30"])[0]), 1), 50)
        refresh = (qs.get("refresh") or ["0"])[0].lower() in ("1", "true")

        try:
            data = fetch_user_videos(uid, pn=pn, ps=ps, bypass_cache=refresh)
            self._send_json(200, data)
        except Exception as exc:
            self._send_json(502, {"error": "Failed to fetch bilibili videos", "message": str(exc)})
