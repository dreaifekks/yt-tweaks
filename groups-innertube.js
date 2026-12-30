// Same-origin InnerTube API engine running in YouTube's MAIN world.
// Handles WebCrypto SAPISIDHASH authentication, dual lockupViewModel + videoRenderer parsing,
// 60s FEsubscriptions & subscribed-channel caching, per-channel video backfill, and
// serialized CustomEvent RPC with the isolated-world groups-view.js controller.
(() => {
  if (globalThis.__yttInnerTubeLoaded) return;
  globalThis.__yttInnerTubeLoaded = true;

  const REQ_EVENT = "ytt:innertube-req";
  const RES_EVENT = "ytt:innertube-res";
  const SUBS_CACHE_TTL = 60_000;
  const CHANNELS_CACHE_TTL = 60_000;
  const CHANNEL_VIDEOS_PARAMS = "EgZ2aWRlb3PyBgQKAjoA";
  const RAW_UC_RE = /^UC[A-Za-z0-9_-]{20,}$/;
  const TABS_RE = /(?:\/(?:videos|shorts|streams|playlists|community|featured|about|releases|podcasts))+$/i;
  const WALK_KEYS = [
    "contents", "twoColumnBrowseResultsRenderer", "twoColumnSearchResultsRenderer", "primaryContents",
    "tabs", "tabRenderer", "content", "richGridRenderer", "richItemRenderer", "sectionListRenderer",
    "itemSectionRenderer", "gridRenderer", "items", "onResponseReceivedActions", "onResponseReceivedCommands",
    "appendContinuationItemsAction", "reloadContinuationItemsCommand", "continuationItems",
  ];

  let subsCache = null; // { fetchedAt, videos, continuation, pageCount }
  let subsInflight = null;
  let channelsCache = null; // { fetchedAt, channels }
  let channelsInflight = null;
  const handleResolveCache = new Map();

  const safeDecode = (str) => {
    try { return decodeURIComponent(str); } catch { return str; }
  };

  const normalizeChannelKey = (input) => {
    if (typeof input !== "string") return "";
    const raw = input.trim();
    if (!raw) return "";
    if (RAW_UC_RE.test(raw)) return `/channel/${raw}`;
    let pathname = raw;
    if (raw.startsWith("@")) pathname = `/${raw}`;
    else if (/^https?:\/\//i.test(raw) || raw.startsWith("//")) {
      try { pathname = new URL(raw.startsWith("//") ? `https:${raw}` : raw).pathname; } catch { return ""; }
    }
    pathname = pathname.split(/[?#]/, 1)[0];
    if (!pathname.startsWith("/")) pathname = `/${pathname}`;
    pathname = pathname.replace(/\/+/g, "/").replace(/\/+$/, "").replace(TABS_RE, "").replace(/\/+$/, "");

    const hm = /^\/@([^/]+)$/.exec(pathname);
    if (hm) { const h = safeDecode(hm[1]).trim().toLowerCase(); return h ? `/@${h}` : ""; }
    const cm = /^\/channel\/([A-Za-z0-9_-]+)$/.exec(pathname);
    if (cm) return `/channel/${cm[1]}`;
    const custom = /^\/(c|user)\/([^/]+)$/i.exec(pathname);
    if (custom) { const s = safeDecode(custom[2]).trim().toLowerCase(); return s ? `/${custom[1].toLowerCase()}/${s}` : ""; }
    return "";
  };

  const normalizeUrl = (url) => {
    if (typeof url !== "string") return "";
    const t = url.trim();
    return t.startsWith("//") ? `https:${t}` : t;
  };

  const readText = (node) => {
    if (!node) return "";
    if (typeof node === "string") return node.trim();
    if (typeof node.content === "string") return node.content.trim();
    if (typeof node.simpleText === "string") return node.simpleText.trim();
    if (Array.isArray(node.runs)) return node.runs.map((r) => r?.text || "").join("").trim();
    return "";
  };

  const parseDurationText = (text) => {
    const clean = String(text || "").trim();
    if (!/^\d+:\d{2}(?::\d{2})?$/.test(clean)) return null;
    const p = clean.split(":").map(Number);
    if (p.some((n) => !Number.isFinite(n))) return null;
    return p.length === 2 ? p[0] * 60 + p[1] : p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : null;
  };

  const normalizeWatchedPercent = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(100, Math.round(n));
  };

  const readMetadataPart = (part) => {
    if (!part || typeof part !== "object") return "";
    const text = readText(part.text);
    if (part.leadingIcon || /^\d+(?:\.\d+)?(?:万|萬|億|亿|[KkMmBb])?$/.test(text)) {
      const a11y =
        (typeof part.accessibilityLabel === "string" && part.accessibilityLabel.trim()) ||
        (typeof part.text?.accessibilityLabel === "string" && part.text.accessibilityLabel.trim()) ||
        (typeof part.accessibility?.accessibilityData?.label === "string" && part.accessibility.accessibilityData.label.trim()) ||
        "";
      if (a11y) return a11y;
    }
    return text;
  };

  const NOT_INTERESTED_RE = /not\s+interested|不感兴趣|興味なし|관심\s*없음|pas\s+intéressé|kein\s+interesse|no\s+me\s+interesa/i;
  // On FEsubscriptions YouTube labels the single-video hide feedback action "隐藏" / "Hide" / "非表示".
  const HIDE_VIDEO_RE = /^(?:hide|隐藏|隱藏|非表示|숨기기)$/i;
  const HIDE_FEEDBACK_ICONS = new Set(["NOT_INTERESTED", "VISIBILITY_OFF", "HIDE"]);
  const isHideFeedbackItem = (title, icon) => HIDE_FEEDBACK_ICONS.has(icon) || NOT_INTERESTED_RE.test(title) || HIDE_VIDEO_RE.test(title);

  const findFeedbackTokenInCommand = (cmd) => {
    if (!cmd || typeof cmd !== "object") return "";
    if (typeof cmd.feedbackEndpoint?.feedbackToken === "string" && cmd.feedbackEndpoint.feedbackToken) {
      return cmd.feedbackEndpoint.feedbackToken;
    }
    if (cmd.innertubeCommand) {
      const t = findFeedbackTokenInCommand(cmd.innertubeCommand);
      if (t) return t;
    }
    for (const list of [cmd.serialCommand?.commands, cmd.commandExecutorCommand?.commands, cmd.commands]) {
      if (!Array.isArray(list)) continue;
      for (const sub of list) {
        const t = findFeedbackTokenInCommand(sub);
        if (t) return t;
      }
    }
    return "";
  };

  const extractLockupFeedbackToken = (menuButton) => {
    if (!menuButton || typeof menuButton !== "object") return "";
    let matched = "";
    const walkMenu = (node) => {
      if (!node || typeof node !== "object" || matched) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walkMenu(node[i]);
        return;
      }
      const item = node.listItemViewModel;
      if (item && typeof item === "object") {
        const tok = findFeedbackTokenInCommand(item.rendererContext?.commandContext?.onTap);
        if (tok) {
          const title = readText(item.title);
          const iconName = String(item.leadingImage?.sources?.[0]?.clientResource?.imageName || "");
          if (isHideFeedbackItem(title, iconName)) {
            matched = tok;
          }
        }
        return;
      }
      for (const val of Object.values(node)) {
        if (val && typeof val === "object") walkMenu(val);
      }
    };
    walkMenu(menuButton);
    return matched;
  };

  const extractVideoRendererFeedbackToken = (menu) => {
    const items = menu?.menuRenderer?.items;
    if (!Array.isArray(items)) return "";
    for (const entry of items) {
      const svc = entry?.menuServiceItemRenderer;
      if (!svc) continue;
      const tok = findFeedbackTokenInCommand(svc.serviceEndpoint);
      if (!tok) continue;
      const title = readText(svc.text);
      const iconType = String(svc.icon?.iconType || "");
      if (isHideFeedbackItem(title, iconType)) return tok;
    }
    return "";
  };

  // ---- Auth & InnerTube client config ---------------------------------------------------

  const getYtcfg = (key) => {
    const cfg = globalThis.ytcfg;
    if (!cfg) return undefined;
    try { if (typeof cfg.get === "function") return cfg.get(key); } catch { /* ignore */ }
    return cfg.data_?.[key];
  };

  const getCookie = (name) => {
    const prefix = `${name}=`;
    for (const part of (document.cookie || "").split(";")) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length);
    }
    return "";
  };

  const buildAuthHeader = async () => {
    const sapisid = getCookie("SAPISID") || getCookie("__Secure-3PAPISID");
    if (!sapisid || !globalThis.crypto?.subtle?.digest) return "";
    const unixSec = Math.floor(Date.now() / 1000);
    const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`${unixSec} ${sapisid} ${location.origin}`));
    const hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    return `SAPISIDHASH ${unixSec}_${hex}`;
  };

  const buildContext = () => {
    const raw = getYtcfg("INNERTUBE_CONTEXT");
    if (raw && typeof raw === "object") {
      try { return structuredClone(raw); } catch { return JSON.parse(JSON.stringify(raw)); }
    }
    return {
      client: { clientName: "WEB", clientVersion: "2.20260101.00.00", hl: document.documentElement.lang || "zh-CN", gl: "US" },
    };
  };

  const innertubePost = async (endpoint, payload) => {
    const context = buildContext();
    const apiKey = getYtcfg("INNERTUBE_API_KEY");
    const headers = {
      "Content-Type": "application/json",
      "X-Origin": location.origin,
      "X-Goog-AuthUser": String(getYtcfg("SESSION_INDEX") ?? 0),
      "X-Youtube-Client-Name": String(getYtcfg("INNERTUBE_CLIENT_NAME") ?? "1"),
      "X-Youtube-Client-Version": String(getYtcfg("INNERTUBE_CLIENT_VERSION") || context?.client?.clientVersion || "2.20260101.00.00"),
    };
    const delegatedId = getYtcfg("DELEGATED_SESSION_ID");
    const visitorData = getYtcfg("VISITOR_DATA") || context?.client?.visitorData;
    if (delegatedId) headers["X-Goog-PageId"] = String(delegatedId);
    if (visitorData) headers["X-Goog-Visitor-Id"] = String(visitorData);
    const auth = await buildAuthHeader();
    if (auth) headers.Authorization = auth;

    const qs = apiKey ? `?key=${encodeURIComponent(apiKey)}&prettyPrint=false` : "?prettyPrint=false";
    const fetchOpts = {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({ context, ...payload }),
    };
    if (typeof AbortSignal?.timeout === "function") fetchOpts.signal = AbortSignal.timeout(12_000);
    const res = await fetch(`${location.origin}/youtubei/v1/${endpoint}${qs}`, fetchOpts);
    if (!res.ok) throw new Error(`InnerTube ${endpoint} HTTP ${res.status}`);
    return res.json();
  };

  // ---- Unified video parsers (lockupViewModel + videoRenderer / gridVideoRenderer) ------

  const extractChannelRoute = (cmd) => {
    if (!cmd || typeof cmd !== "object") return { channelId: "", channelHandle: "", channelKey: "" };
    const browseEp = cmd.browseEndpoint || cmd.navigationEndpoint?.browseEndpoint;
    const webUrl = cmd.commandMetadata?.webCommandMetadata?.url || cmd.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || "";
    let channelId = "";
    let channelHandle = "";
    let channelKey = "";
    for (const raw of [browseEp?.canonicalBaseUrl, webUrl, browseEp?.browseId]) {
      const k = normalizeChannelKey(raw || "");
      if (!k) continue;
      if (!channelKey) channelKey = k;
      if (k.startsWith("/@") && !channelHandle) channelHandle = k;
      else if (k.startsWith("/channel/") && !channelId) channelId = k;
    }
    return { channelId, channelHandle, channelKey: channelHandle || channelId || channelKey };
  };

  const extractBrowseChannelMeta = (json) => {
    const cm = json?.metadata?.channelMetadataRenderer;
    if (cm && typeof cm === "object") {
      const cid = normalizeChannelKey(cm.externalId || "");
      const hdl = normalizeChannelKey(cm.vanityChannelUrl || "");
      const name = typeof cm.title === "string" ? cm.title.trim() : "";
      if (name || cid || hdl) {
        return {
          channelName: name,
          channelId: cid.startsWith("/channel/") ? cid : "",
          channelHandle: hdl.startsWith("/@") ? hdl : "",
          channelKey: hdl.startsWith("/@") ? hdl : cid,
          channelAvatar: normalizeUrl(cm.avatar?.thumbnails?.at(-1)?.url || cm.avatar?.thumbnails?.[0]?.url || ""),
        };
      }
    }
    const c4 = json?.header?.c4TabbedHeaderRenderer;
    if (c4 && typeof c4 === "object") {
      const cid = normalizeChannelKey(c4.channelId || "");
      const hdl = normalizeChannelKey(c4.channelHandleText ? readText(c4.channelHandleText) : "");
      return {
        channelName: typeof c4.title === "string" ? c4.title.trim() : "",
        channelId: cid.startsWith("/channel/") ? cid : "",
        channelHandle: hdl.startsWith("/@") ? hdl : "",
        channelKey: hdl.startsWith("/@") ? hdl : cid,
        channelAvatar: normalizeUrl(c4.avatar?.thumbnails?.at(-1)?.url || ""),
      };
    }
    return null;
  };

  const finalizeVideo = (v, fallback) => {
    const hasOwnAuthor = Boolean(v.channelKey || v.channelHandle || v.channelId);
    const fb = !hasOwnAuthor ? fallback : null;
    const channelName = v.channelName || fb?.channelName || "";
    const channelId = v.channelId || fb?.channelId || "";
    const channelHandle = v.channelHandle || fb?.channelHandle || "";
    const channelKey = channelHandle || channelId || v.channelKey || fb?.channelKey || "";
    const channelAvatar = v.channelAvatar || fb?.channelAvatar || "";
    return {
      videoId: v.videoId,
      url: `/watch?v=${v.videoId}`,
      title: v.title,
      thumbnail: v.thumbnail,
      durationText: v.durationText,
      durationSec: v.durationSec,
      channelName,
      channelKey,
      channelHandle,
      channelId,
      channelAvatar,
      viewsText: v.viewsText || "",
      publishedText: v.publishedText || "",
      watchedPercent: normalizeWatchedPercent(v.watchedPercent),
      feedbackToken: typeof v.feedbackToken === "string" ? v.feedbackToken : "",
      isShort: Boolean(v.isShort),
      isList: Boolean(v.isList),
      isLive: Boolean(v.isLive),
      source: v.source,
    };
  };

  const parseLockupViewModel = (lv, source, fallbackChannel) => {
    if (!lv || typeof lv !== "object") return null;
    const contentType = lv.contentType || "";
    const onTap = lv.rendererContext?.commandContext?.onTap?.innertubeCommand;
    const tapUrl = onTap?.commandMetadata?.webCommandMetadata?.url || "";
    const watchEp = onTap?.watchEndpoint;
    const reelEp = onTap?.reelWatchEndpoint;

    const isList =
      contentType === "LOCKUP_CONTENT_TYPE_PLAYLIST" ||
      contentType === "LOCKUP_CONTENT_TYPE_ALBUM" ||
      Boolean(watchEp?.playlistId || onTap?.watchPlaylistEndpoint) ||
      tapUrl.includes("list=") ||
      tapUrl.startsWith("/playlist");

    const allowContentId =
      !isList &&
      (contentType === "LOCKUP_CONTENT_TYPE_VIDEO" || contentType === "LOCKUP_CONTENT_TYPE_SHORT") &&
      typeof lv.contentId === "string" &&
      lv.contentId.length >= 6 &&
      !lv.contentId.startsWith("PL") &&
      !RAW_UC_RE.test(lv.contentId);
    const videoId = watchEp?.videoId || reelEp?.videoId || (allowContentId ? lv.contentId : "");
    const meta = lv.metadata?.lockupMetadataViewModel;
    const title = readText(meta?.title);
    if (!videoId || !title) return null;

    const thumbVm = lv.contentImage?.thumbnailViewModel || lv.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel;
    const thumbnail = normalizeUrl(thumbVm?.image?.sources?.at(-1)?.url || "");

    let durationText = "";
    let shortsBadge = false;
    let isLive = false;
    let watchedPercent = 0;
    for (const overlay of thumbVm?.overlays || []) {
      const pb =
        overlay?.thumbnailBottomOverlayViewModel?.progressBar?.thumbnailOverlayProgressBarViewModel ||
        overlay?.thumbnailOverlayProgressBarViewModel;
      if (pb && pb.startPercent != null && !watchedPercent) {
        watchedPercent = normalizeWatchedPercent(pb.startPercent);
      }
      const badges = [
        ...(overlay?.thumbnailBottomOverlayViewModel?.badges || []),
        ...(overlay?.thumbnailOverlayBadgeViewModel?.thumbnailBadges || []),
      ];
      for (const b of badges) {
        const vm = b?.thumbnailBadgeViewModel;
        if (!vm) continue;
        const style = String(vm.badgeStyle || "");
        const txt = String(vm.text || "").trim();
        if (style === "THUMBNAIL_OVERLAY_BADGE_STYLE_SHORTS" || /^shorts$/i.test(txt)) shortsBadge = true;
        if (style === "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE" || /^(?:live|直播|ライブ)$/i.test(txt)) isLive = true;
        if (!durationText && txt && !/^shorts$/i.test(txt)) durationText = txt;
      }
    }
    const durationSec = parseDurationText(durationText);
    const isShort =
      Boolean(reelEp) ||
      tapUrl.startsWith("/shorts/") ||
      contentType === "LOCKUP_CONTENT_TYPE_SHORT" ||
      shortsBadge ||
      (durationSec !== null && durationSec > 0 && durationSec < 60);

    const avatarVm = meta?.image?.decoratedAvatarViewModel;
    const channelAvatar = normalizeUrl(avatarVm?.avatar?.avatarViewModel?.image?.sources?.at(-1)?.url || avatarVm?.avatar?.avatarViewModel?.image?.sources?.[0]?.url || "");
    let route = extractChannelRoute(avatarVm?.rendererContext?.commandContext?.onTap?.innertubeCommand);
    const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
    const rowParts = rows.map((r) => (r?.metadataParts || []).map(readMetadataPart).filter(Boolean));

    if (!route.channelKey && rows[0]?.metadataParts) {
      for (const part of rows[0].metadataParts) {
        for (const run of part?.text?.commandRuns || []) {
          const r = extractChannelRoute(run?.onTap?.innertubeCommand);
          if (r.channelKey) { route = r; break; }
        }
        if (route.channelKey) break;
      }
    }

    // Dec 2026 lockupViewModel collapsed [channelName] + [views, published] into a single row
    // [channelName, viewsPart, publishedPart]. Support both single-row and legacy two-row shapes.
    let channelName = "";
    let statsParts = [];
    if (avatarVm) {
      channelName = rowParts[0]?.[0] || "";
      statsParts = rowParts[0]?.length > 1 ? rowParts[0].slice(1) : rowParts[1] || [];
    } else if (fallbackChannel && !route.channelKey) {
      channelName = fallbackChannel.channelName || "";
      if (rowParts[0]?.[0] === channelName) {
        statsParts = rowParts[0].length > 1 ? rowParts[0].slice(1) : rowParts[1] || [];
      } else {
        statsParts = rowParts[0] || [];
      }
    } else if (rowParts[0]?.length >= 3) {
      channelName = rowParts[0][0] || "";
      statsParts = rowParts[0].slice(1);
    } else if (rowParts.length >= 2) {
      channelName = rowParts[0]?.[0] || "";
      statsParts = rowParts[1] || [];
    } else {
      statsParts = rowParts[0] || [];
    }

    const feedbackToken = extractLockupFeedbackToken(meta?.menuButton || lv.menuButton);

    return finalizeVideo(
      {
        videoId, title, thumbnail, durationText, durationSec, channelName, channelAvatar,
        ...route, viewsText: statsParts[0], publishedText: statsParts[1], watchedPercent, feedbackToken, isShort, isList, isLive, source,
      },
      fallbackChannel,
    );
  };

  const parseVideoRenderer = (vr, source, fallbackChannel) => {
    if (!vr || typeof vr !== "object") return null;
    const nav = vr.navigationEndpoint;
    const navUrl = nav?.commandMetadata?.webCommandMetadata?.url || "";
    const watchEp = nav?.watchEndpoint;
    const reelEp = nav?.reelWatchEndpoint;
    const isList = Boolean(watchEp?.playlistId) || navUrl.includes("list=") || navUrl.startsWith("/playlist");
    const videoId = vr.videoId || watchEp?.videoId || reelEp?.videoId || "";
    const title = readText(vr.title);
    if (!videoId || !title) return null;

    const thumbnail = normalizeUrl(vr.thumbnail?.thumbnails?.at(-1)?.url || "");
    let durationText = readText(vr.lengthText);
    let shortsOverlay = false;
    let isLive = Array.isArray(vr.badges) && vr.badges.some((b) => String(b?.metadataBadgeRenderer?.style || "").includes("LIVE"));
    let watchedPercent = 0;
    for (const ov of vr.thumbnailOverlays || []) {
      const rp = ov?.thumbnailOverlayResumePlaybackRenderer;
      if (rp && rp.percentDurationWatched != null && !watchedPercent) {
        watchedPercent = normalizeWatchedPercent(rp.percentDurationWatched);
      }
      const ts = ov?.thumbnailOverlayTimeStatusRenderer;
      if (!ts) continue;
      const style = String(ts.style || "");
      const txt = readText(ts.text);
      if (style === "SHORTS" || /^shorts$/i.test(txt)) shortsOverlay = true;
      if (style === "LIVE" || /^(?:live|直播|ライブ)$/i.test(txt)) isLive = true;
      if (!durationText && txt && !/^shorts$/i.test(txt)) durationText = txt;
    }
    const durationSec = parseDurationText(durationText);
    const isShort = Boolean(reelEp) || navUrl.startsWith("/shorts/") || shortsOverlay || (durationSec !== null && durationSec > 0 && durationSec < 60);

    const bylineRun = vr.ownerText?.runs?.[0] || vr.longBylineText?.runs?.[0] || vr.shortBylineText?.runs?.[0];
    const route = extractChannelRoute(bylineRun?.navigationEndpoint);
    const channelName = bylineRun?.text?.trim() || readText(vr.ownerText) || readText(vr.longBylineText) || readText(vr.shortBylineText);
    const channelAvatar = normalizeUrl(
      vr.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails?.at(-1)?.url ||
        vr.channelThumbnail?.thumbnails?.at(-1)?.url ||
        "",
    );
    const feedbackToken = extractVideoRendererFeedbackToken(vr.menu);

    return finalizeVideo(
      {
        videoId, title, thumbnail, durationText, durationSec, channelName, channelAvatar, ...route,
        viewsText: readText(vr.shortViewCountText) || readText(vr.viewCountText),
        publishedText: readText(vr.publishedTimeText),
        watchedPercent,
        feedbackToken,
        isShort, isList, isLive, source,
      },
      fallbackChannel,
    );
  };

  const extractVideosAndContinuation = (json, source, explicitFallback = null) => {
    const channelMeta = extractBrowseChannelMeta(json) || explicitFallback;
    const videos = [];
    const seen = new Set();
    let continuation = "";

    const push = (v) => {
      if (v?.videoId && !seen.has(v.videoId)) { seen.add(v.videoId); videos.push(v); }
    };

    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { for (let i = 0; i < node.length; i++) walk(node[i]); return; }
      if (node.reelShelfRenderer || node.shortsLockupViewModel || node.reelItemRenderer || node.playlistRenderer || node.radioRenderer) return;
      if (node.lockupViewModel) { push(parseLockupViewModel(node.lockupViewModel, source, channelMeta)); return; }
      const vr = node.videoRenderer || node.gridVideoRenderer || node.compactVideoRenderer;
      if (vr) { push(parseVideoRenderer(vr, source, channelMeta)); return; }
      if (node.continuationItemRenderer) {
        const tok =
          node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
          node.continuationItemRenderer?.button?.buttonRenderer?.command?.continuationCommand?.token ||
          "";
        if (tok && !continuation) continuation = tok;
        return;
      }
      for (const k of WALK_KEYS) if (k in node && node[k]) walk(node[k]);
      if (!continuation && Array.isArray(node.continuations)) {
        for (const c of node.continuations) {
          if (c?.nextContinuationData?.continuation) { continuation = c.nextContinuationData.continuation; break; }
        }
      }
    };

    walk(json);
    return { videos, continuation, channelMeta };
  };

  const extractChannelsAndContinuation = (json) => {
    const channels = [];
    const seen = new Set();
    let continuation = "";
    const addCh = ({ channelId, channelHandle, channelKey, name, avatar }) => {
      const key = channelHandle || channelId || channelKey;
      if (!key || seen.has(key)) return;
      seen.add(key);
      channels.push({
        key,
        handle: channelHandle || (key.startsWith("/@") ? key : ""),
        channelId: channelId || (key.startsWith("/channel/") ? key : ""),
        name: name || key.replace(/^\/(?:channel\/|c\/|user\/)?/, ""),
        avatar: normalizeUrl(avatar),
      });
    };

    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { for (let i = 0; i < node.length; i++) walk(node[i]); return; }
      const ch = node.channelRenderer || node.gridChannelRenderer;
      if (ch) {
        const r = extractChannelRoute(ch.navigationEndpoint);
        const cid = normalizeChannelKey(ch.channelId || "") || r.channelId;
        addCh({ channelId: cid, channelHandle: r.channelHandle, channelKey: r.channelHandle || cid || r.channelKey, name: readText(ch.title), avatar: ch.thumbnail?.thumbnails?.at(-1)?.url || "" });
        return;
      }
      if (node.guideEntryRenderer) {
        const ge = node.guideEntryRenderer;
        const r = extractChannelRoute(ge.navigationEndpoint);
        if (r.channelId.startsWith("/channel/UC") || r.channelHandle.startsWith("/@")) {
          addCh({ ...r, name: readText(ge.formattedTitle), avatar: ge.thumbnail?.thumbnails?.at(-1)?.url || "" });
        }
        return;
      }
      if (node.continuationItemRenderer) {
        const tok = node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token || "";
        if (tok && !continuation) continuation = tok;
        return;
      }
      for (const val of Object.values(node)) if (val && typeof val === "object") walk(val);
    };

    walk(json);
    return { channels, continuation };
  };

  // ---- High-level cached actions --------------------------------------------------------

  const mergeUniqueVideos = (existing, incoming) => {
    const seen = new Set(existing.map((v) => v.videoId));
    const merged = [...existing];
    for (const v of incoming) {
      if (v?.videoId && !seen.has(v.videoId)) { seen.add(v.videoId); merged.push(v); }
    }
    return merged;
  };

  const getSubscriptionsFeed = async ({ forceRefresh = false, pages = 1 } = {}) => {
    const wantPages = Math.max(1, Math.min(4, Number(pages) || 1));
    const fresh = subsCache && Date.now() - subsCache.fetchedAt < SUBS_CACHE_TTL;

    if (!forceRefresh && fresh) {
      while (subsCache.pageCount < wantPages && subsCache.continuation) {
        const parsed = extractVideosAndContinuation(await innertubePost("browse", { continuation: subsCache.continuation }), "subscriptions");
        subsCache.videos = mergeUniqueVideos(subsCache.videos, parsed.videos);
        subsCache.continuation = parsed.continuation || "";
        subsCache.pageCount++;
      }
      return { videos: subsCache.videos, continuation: subsCache.continuation, fetchedAt: subsCache.fetchedAt, cached: true };
    }

    if (subsInflight && !forceRefresh) {
      const res = await subsInflight;
      if (wantPages > 1 && subsCache && subsCache.pageCount < wantPages && subsCache.continuation) {
        return getSubscriptionsFeed({ forceRefresh: false, pages: wantPages });
      }
      return { ...res, cached: true };
    }

    subsInflight = (async () => {
      const first = extractVideosAndContinuation(await innertubePost("browse", { browseId: "FEsubscriptions" }), "subscriptions");
      let { videos, continuation } = first;
      let pageCount = 1;
      while (pageCount < wantPages && continuation) {
        const next = extractVideosAndContinuation(await innertubePost("browse", { continuation }), "subscriptions");
        videos = mergeUniqueVideos(videos, next.videos);
        continuation = next.continuation || "";
        pageCount++;
      }
      subsCache = { fetchedAt: Date.now(), videos, continuation, pageCount };
      return { videos, continuation, fetchedAt: subsCache.fetchedAt, cached: false };
    })();

    try { return await subsInflight; } finally { subsInflight = null; }
  };

  const fetchMoreSubscriptions = async ({ continuation } = {}) => {
    if (!continuation) return { videos: [], continuation: "" };
    const parsed = extractVideosAndContinuation(await innertubePost("browse", { continuation }), "subscriptions");
    if (subsCache && subsCache.continuation === continuation) {
      subsCache.videos = mergeUniqueVideos(subsCache.videos, parsed.videos);
      subsCache.continuation = parsed.continuation || "";
      subsCache.pageCount++;
    }
    return { videos: parsed.videos, continuation: parsed.continuation || "" };
  };

  const searchVideos = async ({ query, continuation, params } = {}) => {
    const body = continuation ? { continuation } : { query: String(query || "").trim() };
    if (!continuation && params) body.params = params;
    if (!continuation && !body.query) return { videos: [], continuation: "", query: "" };
    const parsed = extractVideosAndContinuation(await innertubePost("search", body), "search");
    return { videos: parsed.videos, continuation: parsed.continuation || "", query: query || "" };
  };

  const resolveChannelBrowseTarget = async ({ key, channelId, handle }) => {
    const normCid = normalizeChannelKey(channelId || (key?.startsWith("/channel/") ? key : ""));
    if (normCid.startsWith("/channel/UC")) return { browseId: normCid.slice("/channel/".length), params: CHANNEL_VIDEOS_PARAMS };
    const normHandle = normalizeChannelKey(handle || key || "");
    if (!normHandle) return null;
    if (handleResolveCache.has(normHandle)) return handleResolveCache.get(normHandle);
    const resolved = await innertubePost("navigation/resolve_url", { url: `https://www.youtube.com${normHandle}/videos` });
    const ep = resolved?.endpoint?.browseEndpoint;
    if (!ep?.browseId) return null;
    const target = { browseId: ep.browseId, params: ep.params || CHANNEL_VIDEOS_PARAMS };
    handleResolveCache.set(normHandle, target);
    return target;
  };

  const getChannelVideos = async ({ key, channelId, handle, continuation, fallbackName, fallbackAvatar } = {}) => {
    const explicitFallback = {
      channelName: fallbackName || "",
      channelId: normalizeChannelKey(channelId || ""),
      channelHandle: normalizeChannelKey(handle || (key?.startsWith("/@") ? key : "")),
      channelKey: normalizeChannelKey(handle || channelId || key || ""),
      channelAvatar: normalizeUrl(fallbackAvatar || ""),
    };
    if (continuation) {
      const parsed = extractVideosAndContinuation(await innertubePost("browse", { continuation }), "channel", explicitFallback);
      return { videos: parsed.videos, continuation: parsed.continuation || "", channelMeta: parsed.channelMeta };
    }
    const target = await resolveChannelBrowseTarget({ key, channelId, handle });
    if (!target) return { videos: [], continuation: "", channelMeta: explicitFallback };
    const parsed = extractVideosAndContinuation(await innertubePost("browse", { browseId: target.browseId, params: target.params }), "channel", explicitFallback);
    return { videos: parsed.videos, continuation: parsed.continuation || "", channelMeta: parsed.channelMeta };
  };

  const getSubscribedChannels = async ({ forceRefresh = false } = {}) => {
    if (!forceRefresh && channelsCache && Date.now() - channelsCache.fetchedAt < CHANNELS_CACHE_TTL) {
      return { channels: channelsCache.channels, cached: true };
    }
    if (channelsInflight && !forceRefresh) return channelsInflight;

    channelsInflight = (async () => {
      const byKey = new Map();
      const ingest = (list) => {
        for (const ch of list || []) {
          if (!ch?.key) continue;
          const prev = byKey.get(ch.key);
          if (!prev) byKey.set(ch.key, { ...ch });
          else {
            if (!prev.handle && ch.handle) prev.handle = ch.handle;
            if (!prev.channelId && ch.channelId) prev.channelId = ch.channelId;
            if (!prev.avatar && ch.avatar) prev.avatar = ch.avatar;
            if ((!prev.name || prev.name.startsWith("@")) && ch.name) prev.name = ch.name;
          }
        }
      };

      try {
        const first = extractChannelsAndContinuation(await innertubePost("browse", { browseId: "FEchannels" }));
        ingest(first.channels);
        let cont = first.continuation;
        for (let p = 0; p < 2 && cont; p++) {
          const more = extractChannelsAndContinuation(await innertubePost("browse", { continuation: cont }));
          ingest(more.channels);
          cont = more.continuation;
        }
      } catch { /* fallback to guide */ }

      if (byKey.size === 0) {
        try { ingest(extractChannelsAndContinuation(await innertubePost("guide", {})).channels); } catch { /* logged out */ }
      }
      if (subsCache?.videos?.length) {
        ingest(subsCache.videos.filter((v) => v.channelKey).map((v) => ({
          key: v.channelKey, handle: v.channelHandle, channelId: v.channelId, name: v.channelName, avatar: v.channelAvatar,
        })));
      }
      const channels = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
      channelsCache = { fetchedAt: Date.now(), channels };
      return { channels, cached: false };
    })();

    try { return await channelsInflight; } finally { channelsInflight = null; }
  };

  const addToWatchLater = async ({ videoId } = {}) => {
    const id = String(videoId || "").trim();
    if (!id) throw new Error("Missing videoId");
    const res = await innertubePost("browse/edit_playlist", {
      playlistId: "WL",
      actions: [{ action: "ACTION_ADD_VIDEO", addedVideoId: id }],
    });
    if (res?.error || (typeof res?.status === "string" && res.status && res.status !== "STATUS_SUCCEEDED")) {
      throw new Error(res?.status || res?.error?.message || "Watch Later failed");
    }
    return { videoId: id };
  };

  const sendNotInterested = async ({ feedbackToken } = {}) => {
    const token = String(feedbackToken || "").trim();
    if (!token) return { sent: false };
    const res = await innertubePost("feedback", { feedbackTokens: [token] });
    const responses = Array.isArray(res?.feedbackResponses) ? res.feedbackResponses : null;
    if (res?.error || (responses && responses.length > 0 && responses.some((r) => r?.isProcessed === false))) {
      throw new Error(res?.error?.message || "Feedback not processed");
    }
    return { sent: true };
  };

  const handlers = {
    getSubscriptionsFeed,
    fetchMoreSubscriptions,
    searchVideos,
    getChannelVideos,
    getSubscribedChannels,
    addToWatchLater,
    sendNotInterested,
  };

  document.addEventListener(REQ_EVENT, async (event) => {
    let req;
    try { req = JSON.parse(event.detail); } catch { return; }
    if (!req?.id || !req?.action) return;
    const handler = handlers[req.action];
    const reply = (payload) => document.dispatchEvent(new CustomEvent(RES_EVENT, { detail: JSON.stringify({ id: req.id, ...payload }) }));
    if (!handler) return reply({ ok: false, error: `Unknown action: ${req.action}` });
    try { reply({ ok: true, data: await handler(req.params || {}) }); }
    catch (err) { reply({ ok: false, error: String(err?.message || err) }); }
  });
})();
