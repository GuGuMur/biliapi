import axios from "axios";
import dayjs from "dayjs";
import he from "he";
import CryptoJs from "crypto-js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];

const CACHE_TTL_MS = 60 * 1000;
const responseCache = new Map();

let sessionState = null;

function getMixinKey(orig) {
  return MIXIN_KEY_ENC_TAB.map((n) => orig[n] || "")
    .join("")
    .slice(0, 32);
}

function durationToSec(duration) {
  if (typeof duration === "number") return duration;
  if (typeof duration === "string") {
    return duration
      .split(":")
      .reduce((prev, curr) => 60 * prev + (Number(curr) || 0), 0);
  }
  return 0;
}

function formatMedia(result) {
  const title = he.decode(
    (result.title ?? "").replace(/(<em(.*?)>)|(<\/em>)/g, "")
  );
  const rawPic = result.pic ?? result.cover ?? "";
  return {
    id: result.cid ?? result.bvid ?? result.aid,
    aid: Number(result.aid),
    bvid: result.bvid,
    artist: result.author ?? result.owner?.name ?? "",
    title,
    alias: title.match(/《(.+?)》/)?.[1],
    album: result.bvid ?? result.aid,
    artwork: rawPic.startsWith("//") ? `https:${rawPic}` : rawPic,
    duration: durationToSec(result.duration ?? result.duration_text),
    tags: result.tag ? String(result.tag).split(",") : undefined,
    date: dayjs.unix(result.pubdate || result.created || 0).format("YYYY-MM-DD"),
  };
}

async function fetchBiliTicket(csrf = "") {
  const ts = Math.floor(Date.now() / 1000);
  const hexsign = CryptoJs.HmacSHA256(`ts${ts}`, "XgwSnGZ1p").toString(
    CryptoJs.enc.Hex
  );
  const { data } = await axios.post(
    "https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket",
    null,
    {
      timeout: 10000,
      params: {
        key_id: "ec02",
        hexsign,
        "context[ts]": ts,
        csrf,
      },
      headers: {
        "User-Agent": USER_AGENT,
      },
    }
  );
  if (!data?.data?.nav) {
    throw new Error(`GenWebTicket failed: ${JSON.stringify(data)}`);
  }
  return data.data;
}

async function fetchSpi() {
  const { data } = await axios.get(
    "https://api.bilibili.com/x/frontend/finger/spi",
    {
      timeout: 10000,
      headers: {
        "User-Agent": USER_AGENT,
        Referer: "https://www.bilibili.com/",
      },
    }
  );
  if (!data?.data?.b_3) {
    throw new Error(`SPI failed: ${JSON.stringify(data)}`);
  }
  return data.data;
}

async function getSession(forceRefresh = false) {
  const now = Date.now();
  if (
    !forceRefresh &&
    sessionState &&
    now < sessionState.expiresAt &&
    new Date(sessionState.createdAt).getDate() === new Date(now).getDate()
  ) {
    return sessionState;
  }

  const [spi, ticketData] = await Promise.all([fetchSpi(), fetchBiliTicket("")]);
  const imgUrl = ticketData.nav.img;
  const subUrl = ticketData.nav.sub;
  const imgKey = imgUrl.slice(
    imgUrl.lastIndexOf("/") + 1,
    imgUrl.lastIndexOf(".")
  );
  const subKey = subUrl.slice(
    subUrl.lastIndexOf("/") + 1,
    subUrl.lastIndexOf(".")
  );
  const mixinKey = getMixinKey(imgKey + subKey);
  const ticketExpires =
    (ticketData.created_at || Math.floor(now / 1000)) + (ticketData.ttl || 3600);

  const cookieParts = [
    `buvid3=${spi.b_3}`,
    `buvid4=${spi.b_4}`,
    `b_nut=${Math.floor(now / 1000)}`,
    `bili_ticket=${ticketData.ticket}`,
    `bili_ticket_expires=${ticketExpires}`,
  ];
  if (process.env.BILI_COOKIE) {
    cookieParts.push(process.env.BILI_COOKIE.trim());
  }

  sessionState = {
    mixinKey,
    cookieHeader: cookieParts.join("; "),
    createdAt: now,
    expiresAt: now + Math.min((ticketData.ttl || 3600) * 1000, 30 * 60 * 1000),
  };
  return sessionState;
}

function signWbi(params, mixinKey) {
  const wts = Math.floor(Date.now() / 1000).toString();
  const signed = { ...params, wts };
  const query = Object.keys(signed)
    .sort()
    .map((key) => {
      const val = String(signed[key]).replace(/[!'()*]/g, "");
      return `${encodeURIComponent(key)}=${encodeURIComponent(val)}`;
    })
    .join("&");
  const w_rid = CryptoJs.MD5(query + mixinKey).toString();
  return { ...signed, w_rid };
}

async function fetchArcSearch(uid, page, ps, session) {
  const params = signWbi(
    {
      mid: uid,
      ps,
      tid: 0,
      pn: page,
      web_location: 1550101,
      order_avoided: true,
      order: "pubdate",
      keyword: "",
      platform: "web",
      dm_img_list: "[]",
      dm_img_str: "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ",
      dm_cover_img_str:
        "QU5HTEUgKE5WSURJQSwgTlZJRElBIEdlRm9yY2UgR1RYIDE2NTAgKDB4MDAwMDFGOTEpIERpcmVjdDNEMTEgdnNfNV8wIHBzXzVfMCwgRDNEMTEpR29vZ2xlIEluYy4gKE5WSURJQS",
      dm_img_inter: '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
    },
    session.mixinKey
  );

  const { data: res } = await axios.get(
    "https://api.bilibili.com/x/space/wbi/arc/search",
    {
      timeout: 12000,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Origin: "https://space.bilibili.com",
        Referer: `https://space.bilibili.com/${uid}/video`,
        Cookie: session.cookieHeader,
      },
      params,
    }
  );

  if (res?.code !== 0 || !res?.data?.list?.vlist) {
    const err = new Error(
      `Bilibili arc/search error (code=${res?.code}): ${res?.message || "unknown"}`
    );
    err.biliCode = res?.code;
    throw err;
  }

  const resultData = res.data;
  return {
    isEnd: resultData.page.pn * resultData.page.ps >= resultData.page.count,
    data: resultData.list.vlist.map(formatMedia),
  };
}

async function fetchSpaceDynamicFallback(uid, session) {
  const params = signWbi(
    {
      host_mid: uid,
      features: "itemOpusStyle",
      web_location: "333.999",
    },
    session.mixinKey
  );

  const { data: res } = await axios.get(
    "https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space",
    {
      timeout: 12000,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain, */*",
        Origin: "https://space.bilibili.com",
        Referer: `https://space.bilibili.com/${uid}/dynamic`,
        Cookie: session.cookieHeader,
      },
      params,
    }
  );

  if (res?.code !== 0 || !Array.isArray(res?.data?.items)) {
    const err = new Error(
      `Bilibili dynamic fallback error (code=${res?.code}): ${res?.message || "unknown"}`
    );
    err.biliCode = res?.code;
    throw err;
  }

  const videos = res.data.items
    .filter((item) => item?.type === "DYNAMIC_TYPE_AV")
    .map((item) => {
      const arc = item.modules?.module_dynamic?.major?.archive || {};
      const author = item.modules?.module_author || {};
      return formatMedia({
        aid: arc.aid,
        bvid: arc.bvid,
        title: arc.title,
        cover: arc.cover,
        duration_text: arc.duration_text,
        author: author.name,
        pubdate: author.pub_ts,
      });
    });

  return {
    isEnd: !res.data.has_more,
    data: videos,
    source: "dynamic_fallback",
  };
}

export async function getArtistWorks(
  artistItem,
  page = 1,
  _type = "main",
  options = {}
) {
  const uid = String(artistItem.id).trim();
  const ps = Math.min(Math.max(Number(options.ps) || 30, 1), 50);
  const pn = Math.max(Number(page) || 1, 1);
  const cacheKey = `${uid}:${pn}:${ps}`;

  if (!options.bypassCache) {
    const cached = responseCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.value;
    }
  }

  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const session = await getSession(attempt > 0);
      const result = await fetchArcSearch(uid, pn, ps, session);
      responseCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return result;
    } catch (err) {
      lastError = err;
      const retryable =
        err?.biliCode === -352 ||
        err?.biliCode === -799 ||
        err?.biliCode === -403 ||
        err?.response?.status === 412;
      if (!retryable) {
        break;
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }

  // Fallback to space dynamic feed if arc/search is blocked
  try {
    const session = await getSession(true);
    const fallback = await fetchSpaceDynamicFallback(uid, session);
    if (fallback.data.length > 0) {
      responseCache.set(cacheKey, {
        value: fallback,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return fallback;
    }
  } catch {
    // Throw the primary arc/search error for clearer diagnostics
  }

  throw lastError;
}
