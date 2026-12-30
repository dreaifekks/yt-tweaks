// Phase 3 decoupled views on youtube.com (Isolated World):
//   1. Home native top chip bar (.ytt-native-chip) + #ytt-direction-stage
//   2. Left sidebar exclusive group workspace (#ytt-group-workspace) + full management panel
(() => {
  if (globalThis.YTTGroupsView) return;

  const REQ_EVENT = "ytt:innertube-req";
  const RES_EVENT = "ytt:innertube-res";
  const PENDING_WS_KEY = "ytt-pending-workspace";
  const HASH_PREFIX = "#ytt-group=";
  const DIR_INITIAL_MIN = 20;
  const DIR_INITIAL_MAX = 24;
  const DIR_PAGE_SIZE = 18;
  const WS_PAGE_SIZE = 20;
  const MAX_AUTO_TAGS = 20;
  const RPC_TIMEOUT_MS = 20_000;

  const { el, stopTypingKeys, buildChannelInfo, buildRenameInput, avatarNode, getGuideSubscribedChannels } = globalThis.YTTUi;
  const FeedControls = globalThis.YTTFeedControls;

  let state = YTTGroups.emptyState();
  let stateLoaded = false;
  let blockWordTests = [];
  let blockWordsSig = "[]";
  let hideShortsSetting = YTT_DEFAULTS.hideShorts;
  let hideListsSetting = YTT_DEFAULTS.hideLists;
  const settingsReady = Promise.all([
    chrome.storage.local
      .get({ blockWords: YTT_DEFAULTS.blockWords, hideShorts: YTT_DEFAULTS.hideShorts, hideLists: YTT_DEFAULTS.hideLists })
      .then(({ blockWords, hideShorts, hideLists }) => {
        blockWordTests = compileBlockWords(blockWords);
        blockWordsSig = JSON.stringify(blockWords || []);
        hideShortsSetting = Boolean(hideShorts);
        hideListsSetting = Boolean(hideLists);
      }),
    FeedControls.ready,
  ]);

  // InnerTube RPC bridge.
  let rpcSeq = 0;
  const pendingRpc = new Map();

  // Mind-set 1: Home direction exploration state.
  let activeDirectionGroupId = "";
  let directionReqSeq = 0;
  let directionStageEl = null;
  let directionSentinelObs = null;
  let dirAdvOpen = false;
  let lastChipBarSig = "";
  const boundChipBars = new WeakSet();
  const directionSessions = new Map();
  const directionConfigSigs = new Map();

  // Mind-set 2: Sidebar exclusive group workspace state.
  let activeWorkspaceId = "";
  let wsReqSeq = 0;
  let wsRootEl = null;
  let wsSentinelObs = null;
  let wsPanelOpen = false;
  let wsAdvOpen = false;
  let wsRenamingGroup = false;
  let wsRenamingSub = false;
  let wsCreatingSub = false;
  let wsPendingDeleteGroup = false;
  let wsPendingDeleteSub = false;
  let wsMemberQuery = "";
  let wsSubQuery = "";
  let wsStatusText = "";
  let wsStatusTimer = 0;
  let wsVideoCount = 0;
  let wsSubscribedRoster = [];
  let wsRosterLoaded = false;
  let wsRosterLoading = false;
  let wsFeedSession = null;
  let wsFeedKey = "";
  let lastWsHeaderSig = "";
  let lastWsPanelSig = "";

  let reconcileQueued = false;
  const resizeObservers = new WeakMap();

  // ---- InnerTube Cross-World RPC --------------------------------------------------------

  document.addEventListener(RES_EVENT, (event) => {
    let res;
    try { res = JSON.parse(event.detail); } catch { return; }
    if (!res?.id || !pendingRpc.has(res.id)) return;
    const entry = pendingRpc.get(res.id);
    pendingRpc.delete(res.id);
    clearTimeout(entry.timer);
    if (res.ok) entry.resolve(res.data);
    else entry.reject(new Error(res.error || "InnerTube request failed"));
  });

  const innertube = (action, params = {}) =>
    new Promise((resolve, reject) => {
      const id = `r_${++rpcSeq}_${Date.now()}`;
      const timer = setTimeout(() => { pendingRpc.delete(id); reject(new Error(`InnerTube ${action} timed out`)); }, RPC_TIMEOUT_MS);
      pendingRpc.set(id, { resolve, reject, timer });
      document.dispatchEvent(new CustomEvent(REQ_EVENT, { detail: JSON.stringify({ id, action, params }) }));
    });

  // ---- Filtering, member channel matching, grid columns & card rendering ----------------

  const compileBlockWords = (words) =>
    (Array.isArray(words) ? words : []).flatMap((word) => {
      const m = /^\/(.+)\/([a-z]*)$/.exec(word);
      if (!m) { const low = String(word || "").toLowerCase(); return low ? [(t) => t.toLowerCase().includes(low)] : []; }
      try { const re = new RegExp(m[1], m[2].replace(/[gy]/g, "")); return [(t) => re.test(t)]; } catch { return []; }
    });

  const isVideoBlocked = (video) => {
    if (!video?.videoId) return true;
    const isShort = Boolean(video.isShort) || (video.durationSec !== null && video.durationSec > 0 && video.durationSec < 60) || (typeof video.url === "string" && video.url.startsWith("/shorts/"));
    if (hideShortsSetting && isShort) return true;
    const isList = Boolean(video.isList) || (typeof video.url === "string" && video.url.includes("list="));
    if (hideListsSetting && isList) return true;
    if (blockWordTests.length > 0) {
      const title = video.title || "";
      const author = video.channelName || "";
      for (const fn of blockWordTests) if ((title && fn(title)) || (author && fn(author))) return true;
    }
    return false;
  };

  const matchMemberChannel = (video, allowedKeys, handlelessTitleMap, learnedPairs, { allowTitleFallback = false } = {}) => {
    for (const k of [video.channelKey, video.channelHandle, video.channelId]) {
      if (!k || !allowedKeys.has(k)) continue;
      if (video.channelHandle?.startsWith("/@") && video.channelId) {
        const rec = YTTGroups.findChannel(state, video.channelId);
        if (rec && !rec.handle && !YTTGroups.findChannel(state, video.channelHandle)) {
          learnedPairs.push({ key: rec.key, handle: video.channelHandle, byTitle: false });
        }
      }
      return { matched: true, matchedChannelKey: k };
    }
    if (allowTitleFallback && handlelessTitleMap.size > 0 && video.channelName) {
      const rawCandidates = handlelessTitleMap.get(YTTGroups.normalizeChannelTitle(video.channelName));
      // Reject same-named candidates whose stored UC ID conflicts with the video's explicit UC ID.
      const candidates = (rawCandidates || []).filter((c) => !video.channelId || !c.channelId || c.channelId === video.channelId);
      if (candidates.length > 0) {
        const knownOther =
          (video.channelHandle && YTTGroups.findChannel(state, video.channelHandle)) ||
          (video.channelId && YTTGroups.findChannel(state, video.channelId));
        if (!knownOther) {
          if (video.channelHandle?.startsWith("/@") && rawCandidates.length === 1 && candidates.length === 1) {
            learnedPairs.push({ key: candidates[0].key, handle: video.channelHandle, byTitle: true });
          }
          return { matched: true, matchedChannelKey: candidates[0].key };
        }
      }
    }
    return { matched: false, matchedChannelKey: "" };
  };

  const syncGridColumns = (gridEl) => {
    if (!gridEl) return;
    const html = document.documentElement;
    const cardWidth = Number(html.dataset.yttCardWidth) || YTT_DEFAULTS.cardWidth;
    const maxCols = Number(html.dataset.yttMaxColumns) || YTT_DEFAULTS.maxColumns;
    const width = gridEl.clientWidth || gridEl.parentElement?.clientWidth || window.innerWidth - 280;
    const cols = width > 0 ? Math.min(maxCols, Math.max(1, Math.floor((width + 16) / (cardWidth + 16)))) : Math.min(maxCols, 4);
    gridEl.style.setProperty("--ytt-cols", String(cols));
  };

  const attachGridResize = (gridEl) => {
    syncGridColumns(gridEl);
    if (resizeObservers.has(gridEl)) return;
    const ro = new ResizeObserver(() => syncGridColumns(gridEl));
    ro.observe(gridEl);
    resizeObservers.set(gridEl, ro);
  };

  const cardMenuHandlers = {
    onWatchLater: async (video) => {
      try {
        await innertube("addToWatchLater", { videoId: video.videoId });
        FeedControls.showToast("已保存到「稍后观看」");
      } catch {
        FeedControls.showToast("保存失败，请确认已登录 YouTube");
      }
    },
    onNotInterested: async (video) => {
      FeedControls.hideVideo(video.videoId);
      if (!video.feedbackToken) {
        FeedControls.showToast("已隐藏该视频");
        return;
      }
      try {
        await innertube("sendNotInterested", { feedbackToken: video.feedbackToken });
        FeedControls.showToast("已隐藏并同步到 YouTube");
      } catch {
        FeedControls.showToast("已本地隐藏，同步到 YouTube 失败");
      }
    },
    onBlockChannel: (video) => {
      FeedControls.blockChannel({
        key: video.channelKey,
        handle: video.channelHandle,
        channelId: video.channelId,
        name: video.channelName,
      });
      FeedControls.showToast(`已屏蔽探索频道：${video.channelName || video.channelKey}`);
    },
  };

  const createVideoCard = (video, { showMemberBadge = false } = {}) => {
    const channelHref = video.channelHandle || video.channelId || video.channelKey || "#";
    const metaParts = [video.viewsText, video.publishedText].filter(Boolean).join(" · ");
    const videoUrl = video.url || `/watch?v=${video.videoId}`;
    const watchedPct = Math.min(100, Math.max(0, Math.round(Number(video.watchedPercent) || 0)));
    return el(
      "article",
      {
        className: "ytt-video-card",
        dataset: {
          videoId: video.videoId,
          channelKey: video.channelKey || "",
          channelHandle: video.channelHandle || "",
          channelId: video.channelId || "",
          source: video.source || "",
          member: video.isMember ? "true" : "false",
        },
      },
      el(
        "a",
        { className: "ytt-card-thumb", href: videoUrl },
        video.thumbnail ? el("img", { className: "ytt-card-thumb-img", src: video.thumbnail, alt: "", loading: "lazy" }) : el("div", { className: "ytt-card-thumb-placeholder" }),
        video.durationText ? el("span", { className: video.isLive ? "ytt-card-duration ytt-card-live" : "ytt-card-duration", textContent: video.durationText }) : null,
        showMemberBadge && video.isMember ? el("span", { className: "ytt-card-member-badge", textContent: "组内订阅" }) : null,
        watchedPct > 0
          ? el("div", { className: "ytt-card-progress", "aria-hidden": "true" }, el("div", { className: "ytt-card-progress-fill", style: `width:${watchedPct}%` }))
          : null,
      ),
      el(
        "div",
        { className: "ytt-card-body" },
        el("a", { className: "ytt-card-avatar-link", href: channelHref, title: video.channelName || "" }, avatarNode(video.channelAvatar, video.channelName, "ytt-card-avatar")),
        el(
          "div",
          { className: "ytt-card-meta" },
          el("a", { className: "ytt-card-title", href: videoUrl, title: video.title, textContent: video.title }),
          el("a", { className: "ytt-card-channel", href: channelHref, textContent: video.channelName || video.channelKey || "" }),
          metaParts ? el("div", { className: "ytt-card-stats", textContent: metaParts }) : null,
        ),
        FeedControls.createCardMenuButton(video, cardMenuHandlers),
      ),
    );
  };

  const renderSkeletonCards = (gridEl, count = 8) => {
    const cards = Array.from({ length: count }, () =>
      el(
        "div",
        { className: "ytt-card-skeleton", "aria-hidden": "true" },
        el("div", { className: "ytt-card-thumb ytt-skel-box" }),
        el(
          "div",
          { className: "ytt-card-body" },
          el("div", { className: "ytt-card-avatar ytt-skel-box" }),
          el("div", { className: "ytt-card-meta" }, el("div", { className: "ytt-skel-line" }), el("div", { className: "ytt-skel-line ytt-skel-short" })),
        ),
      ),
    );
    gridEl.replaceChildren(...cards);
  };

  const hideNativeEl = (node, attr) => {
    if (!node) return;
    if (!node.hidden) node.hidden = true;
    if (!node.hasAttribute(attr)) node.setAttribute(attr, "true");
  };

  const mountBeforeNativeContents = (node, homeBrowse) => {
    const richGrid = homeBrowse.querySelector("ytd-rich-grid-renderer");
    const nativeContents = richGrid?.querySelector(":scope > #contents");
    if (richGrid && nativeContents) {
      if (node.parentElement !== richGrid || node.nextElementSibling !== nativeContents) richGrid.insertBefore(node, nativeContents);
    } else if (richGrid) {
      if (node.parentElement !== richGrid) richGrid.prepend(node);
    } else if (node.parentElement !== homeBrowse) {
      homeBrowse.prepend(node);
    }
  };

  // ---- Mind-set 1: Home Native Top Chip Bar & #ytt-direction-stage ----------------------

  const getHomeBrowse = () => (location.pathname === "/" ? document.querySelector('ytd-browse[page-subtype="home"]:not([hidden])') : null);

  const findNativeChipBar = (homeBrowse) => {
    if (!homeBrowse) return null;
    const fcb = homeBrowse.querySelector("ytd-feed-filter-chip-bar-renderer");
    const polymerBar = fcb?.querySelector("#chips");
    if (polymerBar) {
      const nativeChips = [...polymerBar.children].filter((c) => c.matches("yt-chip-cloud-chip-renderer"));
      const pinParent = fcb.querySelector("#chips-content") || fcb;
      if (nativeChips.length > 0) return { container: polymerBar, firstChip: nativeChips[0], nativeChips, pinParent };
    }
    const cbvm = homeBrowse.querySelector("chip-bar-view-model");
    const vmBar = cbvm?.querySelector('[role="tablist"]');
    if (vmBar) {
      const nativeChips = [...vmBar.children].filter((c) => c.matches(".ytChipBarViewModelChipWrapper"));
      if (nativeChips.length > 0) return { container: vmBar, firstChip: nativeChips[0], nativeChips, pinParent: cbvm };
    }
    return null;
  };

  const exitDirectionStage = () => {
    const wasActive = Boolean(activeDirectionGroupId || directionStageEl);
    activeDirectionGroupId = "";
    dirAdvOpen = false;
    directionReqSeq++;
    FeedControls.closeCardMenu();
    if (directionSentinelObs) { directionSentinelObs.disconnect(); directionSentinelObs = null; }
    if (directionStageEl) { directionStageEl.remove(); directionStageEl = null; }
    for (const slot of document.querySelectorAll(".ytt-chipbar-adv-slot")) slot.remove();
    for (const node of document.querySelectorAll("[data-ytt-hidden-by-direction]")) {
      node.removeAttribute("data-ytt-hidden-by-direction");
      if (!node.hasAttribute("data-ytt-hidden-by-workspace")) node.hidden = false;
    }
    for (const bar of document.querySelectorAll("[data-ytt-group-active]")) bar.removeAttribute("data-ytt-group-active");
    for (const chip of document.querySelectorAll("[data-ytt-native-dimmed]")) chip.removeAttribute("data-ytt-native-dimmed");
    if (wasActive) { lastChipBarSig = ""; mountHomeNativeChips(); }
  };

  const buildGroupConfigSig = (groupId) => {
    const g = state.groups.find((x) => x.id === groupId);
    if (!g) return "";
    return JSON.stringify({
      n: g.name,
      q: YTTGroups.buildDirectionQueries(state, groupId),
      // Key by stable primary channel keys so passive @handle backfill does not wipe active pagination sessions.
      k: YTTGroups.getGroupChannels(state, groupId).map((c) => c.key).sort(),
      bw: blockWordsSig,
      hs: hideShortsSetting,
      hl: hideListsSetting,
      fs: FeedControls.getSettingsSig(),
    });
  };

  const invalidateChangedDirectionSessions = () => {
    let activeChanged = false;
    const liveIds = new Set(state.groups.map((g) => g.id));
    for (const id of [...directionSessions.keys()]) {
      if (!liveIds.has(id)) {
        directionSessions.delete(id);
        directionConfigSigs.delete(id);
        if (id === activeDirectionGroupId) activeChanged = true;
      }
    }
    if (activeDirectionGroupId && !liveIds.has(activeDirectionGroupId)) {
      activeChanged = true;
    }
    for (const g of state.groups) {
      const nextSig = buildGroupConfigSig(g.id);
      if (directionConfigSigs.get(g.id) !== undefined && directionConfigSigs.get(g.id) !== nextSig) {
        directionSessions.delete(g.id);
        if (g.id === activeDirectionGroupId) activeChanged = true;
      }
      directionConfigSigs.set(g.id, nextSig);
    }
    return activeChanged;
  };

  const invalidateDirectionCache = (groupId = "") => {
    if (groupId) directionSessions.delete(groupId);
    else directionSessions.clear();
  };

  const reloadActiveDirectionStage = () => {
    if (!activeDirectionGroupId) return;
    const reloadId = activeDirectionGroupId;
    directionSessions.delete(reloadId);
    if (!state.groups.some((g) => g.id === reloadId)) {
      exitDirectionStage();
      return;
    }
    openDirectionStage(reloadId, { forceReload: true });
  };

  const queuedDirectionCount = (s) => s.memberQueue.length + s.streamAQueue.length + s.streamBQueue.length;

  // Alternate highest- and lowest-viewed videos (with slight top/bottom jitter when >=4 remain)
  // so non-view-sorted streams read like a recommendation feed instead of a wall of low-view clips.
  const takeFromStreamQueue = (queue, altEnabled, session, flagKey) => {
    if (!altEnabled || queue.length <= 1) return queue.shift();
    queue.sort((a, b) => b.viewCount - a.viewCount);
    session[flagKey] = !session[flagKey];
    const offset = queue.length >= 4 ? Math.floor(Math.random() * 2) : 0;
    return queue.splice(session[flagKey] ? offset : queue.length - 1 - offset, 1)[0];
  };

  // Member first, then roughly 1 member per 3 cards; explore slots interleave A/B by ratioA.
  const takeExploreVideo = (session) => {
    const hasA = session.streamAQueue.length > 0;
    const hasB = session.streamBQueue.length > 0;
    if (!hasA) return takeFromStreamQueue(session.streamBQueue, session.altB, session, "pickHighB");
    if (!hasB) return takeFromStreamQueue(session.streamAQueue, session.altA, session, "pickHighA");
    session.exploreAccA += session.ratioA;
    if (session.exploreAccA >= 100) {
      session.exploreAccA -= 100;
      return takeFromStreamQueue(session.streamAQueue, session.altA, session, "pickHighA");
    }
    return takeFromStreamQueue(session.streamBQueue, session.altB, session, "pickHighB");
  };

  const mixDirectionBatch = (session, targetCount) => {
    const batch = [];
    let exploreStreak = 0;
    while (batch.length < targetCount && queuedDirectionCount(session) > 0) {
      const hasExplore = session.streamAQueue.length + session.streamBQueue.length > 0;
      if (session.memberQueue.length > 0 && (exploreStreak >= 2 || !hasExplore || batch.length === 0)) {
        batch.push(session.memberQueue.shift());
        exploreStreak = 0;
      } else {
        batch.push(takeExploreVideo(session));
        exploreStreak++;
      }
    }
    return batch;
  };

  const syncRenderedCardProgress = (rootEl, videoId, pct) => {
    if (!rootEl || pct <= 0) return;
    for (const card of rootEl.querySelectorAll(".ytt-video-card")) {
      if (card.dataset.videoId !== videoId) continue;
      const thumb = card.querySelector(".ytt-card-thumb");
      if (!thumb) continue;
      let fill = thumb.querySelector(".ytt-card-progress-fill");
      if (!fill) {
        fill = el("div", { className: "ytt-card-progress-fill" });
        thumb.append(el("div", { className: "ytt-card-progress", "aria-hidden": "true" }, fill));
      }
      fill.style.width = `${pct}%`;
    }
  };

  const removeFromList = (arr, item) => {
    const idx = arr.indexOf(item);
    if (idx !== -1) arr.splice(idx, 1);
  };

  const mergeDuplicateDirectionVideo = (session, raw) => {
    const existing = session.itemsById.get(raw.videoId);
    if (!existing) return;
    if (!existing.feedbackToken && raw.feedbackToken) existing.feedbackToken = raw.feedbackToken;
    const incomingPct = Math.min(100, Math.max(0, Math.round(Number(raw.watchedPercent) || 0)));
    if (incomingPct <= (Number(existing.watchedPercent) || 0)) return;
    existing.watchedPercent = incomingPct;
    if (FeedControls.shouldHideByWatched(existing)) {
      session.itemsById.delete(raw.videoId);
      removeFromList(session.memberQueue, existing);
      removeFromList(session.streamAQueue, existing);
      removeFromList(session.streamBQueue, existing);
      removeFromList(session.rendered, existing);
      if (directionStageEl && activeDirectionGroupId === session.groupId) {
        for (const card of directionStageEl.querySelectorAll(".ytt-video-card")) {
          if (card.dataset.videoId === raw.videoId) card.remove();
        }
      }
    } else if (directionStageEl && activeDirectionGroupId === session.groupId) {
      syncRenderedCardProgress(directionStageEl, raw.videoId, incomingPct);
    }
  };

  // source: "subs" | "streamA" | "streamB"
  const ingestDirectionVideos = (session, videos, groupId, source) => {
    const fromSubs = source === "subs";
    const allowedKeys = YTTGroups.getFilterKeys(state, groupId);
    const handlelessMap = YTTGroups.getHandlelessTitleMap(state, groupId);
    const learnedPairs = [];
    for (const raw of videos || []) {
      if (!raw?.videoId) continue;
      if (session.seenIds.has(raw.videoId)) {
        mergeDuplicateDirectionVideo(session, raw);
        continue;
      }
      // Record watched-filtered IDs in seenIds so progress-less duplicates from /search cannot reappear.
      if (FeedControls.shouldHideByWatched(raw)) {
        session.seenIds.add(raw.videoId);
        continue;
      }
      if (isVideoBlocked(raw) || FeedControls.isVideoHidden(raw)) continue;
      // Title fallback is strictly limited to FEsubscriptions; never infer handles from /search results.
      const m = matchMemberChannel(raw, allowedKeys, handlelessMap, learnedPairs, { allowTitleFallback: fromSubs });
      if (fromSubs && !m.matched) continue;
      const viewCount = FeedControls.parseViewCount(raw.viewsText);
      const item = { ...raw, isMember: m.matched, viewCount };
      if (!m.matched) {
        if (FeedControls.isChannelBlocked(item) || !FeedControls.passesViewBounds(item)) continue;
      }
      session.seenIds.add(raw.videoId);
      session.itemsById.set(raw.videoId, item);
      if (m.matched) session.memberQueue.push(item);
      else if (source === "streamA") session.streamAQueue.push(item);
      else session.streamBQueue.push(item);
    }
    if (learnedPairs.length > 0) YTTGroups.learnChannelHandles(learnedPairs);
  };

  const hasStreamContinuation = (session, kind) => session.searchStreams.some((s) => s.kind === kind && Boolean(s.continuation));

  const getDirectionStreamDeficit = (session, minTotal, mixTarget = minTotal) => {
    const totalShort = queuedDirectionCount(session) < minTotal;
    const memberSlots = Math.min(session.memberQueue.length, Math.ceil(mixTarget / 3));
    const exploreSlots = Math.max(0, mixTarget - memberSlots);
    const hasA = session.searchStreams.some((s) => s.kind === "streamA");
    const hasB = session.searchStreams.some((s) => s.kind === "streamB");
    const wantA = hasA ? (hasB ? Math.ceil((exploreSlots * session.ratioA) / 100) : exploreSlots) : 0;
    const wantB = hasB ? (hasA ? Math.ceil((exploreSlots * (100 - session.ratioA)) / 100) : exploreSlots) : 0;
    return {
      needSubs: Boolean(session.subsContinuation) && totalShort,
      needA: hasStreamContinuation(session, "streamA") && (session.streamAQueue.length < wantA || totalShort),
      needB: hasStreamContinuation(session, "streamB") && (session.streamBQueue.length < wantB || totalShort),
    };
  };

  const fetchNextDirectionStreams = async (session, groupId, { needSubs = true, needA = true, needB = true } = {}) => {
    const tasks = [];
    if (needSubs && session.subsContinuation) {
      const cont = session.subsContinuation;
      session.subsContinuation = "";
      tasks.push(
        innertube("fetchMoreSubscriptions", { continuation: cont })
          .then((res) => { session.subsContinuation = res.continuation || ""; ingestDirectionVideos(session, res.videos, groupId, "subs"); })
          .catch(() => {}),
      );
    }
    for (const stream of session.searchStreams) {
      if (!stream.continuation) continue;
      if (stream.kind === "streamA" && !needA) continue;
      if (stream.kind === "streamB" && !needB) continue;
      const cont = stream.continuation;
      stream.continuation = "";
      tasks.push(
        innertube("searchVideos", { query: stream.query, continuation: cont })
          .then((res) => { stream.continuation = res.continuation || ""; ingestDirectionVideos(session, res.videos, groupId, stream.kind); })
          .catch(() => {}),
      );
    }
    if (tasks.length === 0) return false;
    await Promise.all(tasks);
    return true;
  };

  const hasMoreDirectionData = (s) =>
    queuedDirectionCount(s) > 0 || Boolean(s.subsContinuation) || s.searchStreams.some((x) => Boolean(x.continuation));

  const syncChipBarAdvButton = (btn) => {
    if (!btn) return;
    btn.textContent = dirAdvOpen ? "高级 ▴" : "高级 ▾";
    btn.classList.toggle("ytt-active", dirAdvOpen);
    btn.setAttribute("aria-expanded", String(dirAdvOpen));
  };

  const syncChipBarAdvSlot = (barInfo) => {
    if (!activeDirectionGroupId || !barInfo?.pinParent) {
      for (const slot of document.querySelectorAll(".ytt-chipbar-adv-slot")) slot.remove();
      return;
    }
    for (const stale of document.querySelectorAll(".ytt-chipbar-adv-slot")) {
      if (stale.parentElement !== barInfo.pinParent) stale.remove();
    }
    let slot = barInfo.pinParent.querySelector(":scope > .ytt-chipbar-adv-slot");
    if (!slot) {
      slot = el(
        "div",
        { className: "ytt-chipbar-adv-slot" },
        el("button", {
          type: "button",
          className: "ytt-dir-adv-toggle",
          dataset: { yttAdvToggle: "direction" },
          "aria-expanded": "false",
          textContent: "高级 ▾",
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            dirAdvOpen = !dirAdvOpen;
            renderDirectionAdvHost();
            if (dirAdvOpen && window.scrollY > 240) window.scrollTo({ top: 0, behavior: "smooth" });
          },
        }),
      );
      barInfo.pinParent.append(slot);
    }
    syncChipBarAdvButton(slot.querySelector(".ytt-dir-adv-toggle"));
  };

  const renderDirectionAdvHost = () => {
    for (const btn of document.querySelectorAll('[data-ytt-adv-toggle="direction"]')) syncChipBarAdvButton(btn);
    if (!directionStageEl) return;
    const host = directionStageEl.querySelector(".ytt-dir-adv-host");
    if (!host) return;
    if (dirAdvOpen) {
      if (!host.querySelector(".ytt-adv-panel")) host.replaceChildren(FeedControls.createAdvancedPanel());
    } else if (host.children.length > 0) {
      host.replaceChildren();
    }
  };

  const ensureDirectionStageMounted = (homeBrowse) => {
    const richGrid = homeBrowse.querySelector("ytd-rich-grid-renderer");
    const nativeContents = richGrid?.querySelector(":scope > #contents");
    hideNativeEl(nativeContents, "data-ytt-hidden-by-direction");
    if (!directionStageEl) {
      directionStageEl = el(
        "section",
        { id: "ytt-direction-stage", className: "ytt-direction-stage", "aria-label": "方向探索视频" },
        el("div", { className: "ytt-dir-adv-host" }),
        el("div", { className: "ytt-video-grid" }),
        el("div", { className: "ytt-stage-footer" }),
        el("div", { className: "ytt-stage-sentinel", "aria-hidden": "true" }),
      );
    }
    renderDirectionAdvHost();
    // Re-parent the existing in-memory stage if YouTube SPA replaced ytd-rich-grid-renderer.
    mountBeforeNativeContents(directionStageEl, homeBrowse);
    attachGridResize(directionStageEl.querySelector(".ytt-video-grid"));
    return directionStageEl;
  };

  const loadMoreDirectionPage = async (groupId) => {
    const session = directionSessions.get(groupId);
    if (!session || session.loadingMore || !hasMoreDirectionData(session) || activeDirectionGroupId !== groupId || !directionStageEl) return;
    session.loadingMore = true;
    const reqSeq = directionReqSeq;
    const footer = directionStageEl.querySelector(".ytt-stage-footer");
    if (footer) footer.textContent = "正在加载更多视频…";
    try {
      for (let guard = 0; guard < 2; guard++) {
        const deficit = getDirectionStreamDeficit(session, DIR_PAGE_SIZE);
        if (!deficit.needSubs && !deficit.needA && !deficit.needB) break;
        if (!(await fetchNextDirectionStreams(session, groupId, deficit))) break;
      }
      if (reqSeq !== directionReqSeq || activeDirectionGroupId !== groupId || !directionStageEl) return;
      const batch = mixDirectionBatch(session, DIR_PAGE_SIZE);
      if (batch.length > 0) {
        const frag = document.createDocumentFragment();
        for (const v of batch) { session.rendered.push(v); frag.append(createVideoCard(v, { showMemberBadge: true })); }
        directionStageEl.querySelector(".ytt-video-grid").append(frag);
      }
      if (footer) footer.textContent = hasMoreDirectionData(session) ? "" : "已展示全部探索视频";
    } finally {
      session.loadingMore = false;
    }
  };

  const shouldTriggerSentinel = () =>
    window.scrollY > 0 || (document.documentElement.scrollHeight || 0) <= window.innerHeight + 60;

  const attachDirectionSentinel = (groupId) => {
    if (directionSentinelObs) directionSentinelObs.disconnect();
    const sentinel = directionStageEl?.querySelector(".ytt-stage-sentinel");
    if (!sentinel) return;
    directionSentinelObs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && shouldTriggerSentinel()) loadMoreDirectionPage(groupId);
    }, { rootMargin: "320px 0px" });
    directionSentinelObs.observe(sentinel);
  };

  const openDirectionStage = async (groupId, { forceReload = false } = {}) => {
    const homeBrowse = getHomeBrowse();
    if (!homeBrowse || activeWorkspaceId || !state.groups.some((g) => g.id === groupId)) return;
    if (!forceReload && activeDirectionGroupId === groupId) { exitDirectionStage(); return; }

    await settingsReady;
    activeDirectionGroupId = groupId;
    const reqSeq = ++directionReqSeq;
    lastChipBarSig = "";
    mountHomeNativeChips();

    const stage = ensureDirectionStageMounted(homeBrowse);
    const grid = stage.querySelector(".ytt-video-grid");
    const footer = stage.querySelector(".ytt-stage-footer");

    const cached = directionSessions.get(groupId);
    if (cached && cached.configSig === buildGroupConfigSig(groupId) && cached.rendered.length > 0) {
      grid.replaceChildren(...cached.rendered.map((v) => createVideoCard(v, { showMemberBadge: true })));
      footer.textContent = hasMoreDirectionData(cached) ? "" : "已展示全部探索视频";
      attachDirectionSentinel(groupId);
      return;
    }

    renderSkeletonCards(grid, 8);
    footer.textContent = "";
    const queries = YTTGroups.buildDirectionQueries(state, groupId);
    const fs = FeedControls.getSettings();
    const paramsA = FeedControls.getSearchParams(fs.streamA.sort, fs.streamA.time);
    const paramsB = FeedControls.getSearchParams(fs.streamB.sort, fs.streamB.time);
    const sameParams = paramsA === paramsB;
    const useA = fs.ratioA > 0;
    const useB = fs.ratioA < 100 && (!useA || !sameParams);
    const bothViewsSort = fs.streamA.sort === "views" && fs.streamB.sort === "views";
    const altA = Boolean(fs.altViews) && fs.streamA.sort !== "views";
    const altB = Boolean(fs.altViews) && (fs.streamB.sort !== "views" || bothViewsSort);

    const activeStreams = [];
    if (useA) activeStreams.push({ kind: "streamA", params: paramsA });
    if (useB) activeStreams.push({ kind: "streamB", params: paramsB });

    const session = {
      groupId,
      configSig: buildGroupConfigSig(groupId),
      seenIds: new Set(),
      itemsById: new Map(),
      memberQueue: [],
      streamAQueue: [],
      streamBQueue: [],
      ratioA: fs.ratioA,
      altA,
      altB,
      exploreAccA: 50,
      pickHighA: false,
      pickHighB: false,
      rendered: [],
      subsContinuation: "",
      searchStreams: queries.flatMap((query) => activeStreams.map(({ kind, params }) => ({ query, kind, params, continuation: "" }))),
      loadingMore: false,
    };

    try {
      const [subsRes, ...searchResList] = await Promise.all([
        innertube("getSubscriptionsFeed", { pages: 2 }).catch(() => ({ videos: [], continuation: "" })),
        ...session.searchStreams.map(({ query, params }) => innertube("searchVideos", { query, params }).catch(() => ({ videos: [], continuation: "", query }))),
      ]);
      if (reqSeq !== directionReqSeq || activeDirectionGroupId !== groupId) return;

      session.subsContinuation = subsRes?.continuation || "";
      ingestDirectionVideos(session, subsRes?.videos || [], groupId, "subs");
      searchResList.forEach((res, idx) => {
        const stream = session.searchStreams[idx];
        stream.continuation = res?.continuation || "";
        ingestDirectionVideos(session, res?.videos || [], groupId, stream.kind);
      });

      // Gather >= 20 clean videos (and per-stream ratio quota for the initial 24-card batch) before rendering.
      for (let round = 0; round < 2; round++) {
        const deficit = getDirectionStreamDeficit(session, DIR_INITIAL_MIN, DIR_INITIAL_MAX);
        if (!deficit.needSubs && !deficit.needA && !deficit.needB) break;
        if (!(await fetchNextDirectionStreams(session, groupId, deficit)) || reqSeq !== directionReqSeq || activeDirectionGroupId !== groupId) break;
      }
      if (reqSeq !== directionReqSeq || activeDirectionGroupId !== groupId || !directionStageEl) return;

      const initialBatch = mixDirectionBatch(session, DIR_INITIAL_MAX);
      session.rendered = initialBatch;
      directionSessions.set(groupId, session);

      if (initialBatch.length === 0) {
        grid.replaceChildren(el("div", { className: "ytt-empty-state", textContent: "暂未拉取到该方向的相关视频，可在左侧边栏分组管理中补充方向词。" }));
        footer.textContent = "";
      } else {
        grid.replaceChildren(...initialBatch.map((v) => createVideoCard(v, { showMemberBadge: true })));
        footer.textContent = hasMoreDirectionData(session) ? "" : "已展示全部探索视频";
      }
      attachDirectionSentinel(groupId);
    } catch (err) {
      if (reqSeq !== directionReqSeq || activeDirectionGroupId !== groupId || !directionStageEl) return;
      grid.replaceChildren(el("div", { className: "ytt-empty-state", textContent: `加载方向视频失败：${err?.message || err}` }));
    }
  };

  const isNativeChipSelected = (chip) =>
    Boolean(
      chip &&
        (chip.hasAttribute("selected") ||
          chip.classList.contains("iron-selected") ||
          chip.getAttribute("aria-selected") === "true" ||
          chip.querySelector('.ytChipShapeActive, [aria-selected="true"]')),
    );

  const bindNativeChipBarCapture = (container) => {
    if (boundChipBars.has(container)) return;
    boundChipBars.add(container);
    container.addEventListener("click", (e) => {
      if (!activeDirectionGroupId || e.target.closest(".ytt-native-chip, .ytt-chipbar-adv-slot")) return;
      const nativeChip = e.target.closest("yt-chip-cloud-chip-renderer, .ytChipBarViewModelChipWrapper");
      if (!nativeChip) return;
      const isAlreadySelected = isNativeChipSelected(nativeChip);
      exitDirectionStage();
      if (isAlreadySelected) {
        // Intercept redundant click on the already-selected native chip (whether "All" or e.g. "Music")
        // so returning to it is a 0ms in-place restore instead of reloading or toggling the filter off.
        e.preventDefault();
        e.stopImmediatePropagation();
        e.stopPropagation();
      }
    }, true);
  };

  const mountHomeNativeChips = () => {
    const homeBrowse = getHomeBrowse();
    if (!homeBrowse || activeWorkspaceId || state.groups.length === 0) {
      if (activeDirectionGroupId) exitDirectionStage();
      for (const chip of document.querySelectorAll(".ytt-native-chip")) chip.remove();
      for (const slot of document.querySelectorAll(".ytt-chipbar-adv-slot")) slot.remove();
      for (const bar of document.querySelectorAll("[data-ytt-group-active]")) bar.removeAttribute("data-ytt-group-active");
      for (const chip of document.querySelectorAll("[data-ytt-native-dimmed]")) chip.removeAttribute("data-ytt-native-dimmed");
      lastChipBarSig = "";
      return;
    }
    if (activeDirectionGroupId && !state.groups.some((g) => g.id === activeDirectionGroupId)) exitDirectionStage();
    const barInfo = findNativeChipBar(homeBrowse);
    if (!barInfo) return;

    const { container, firstChip, nativeChips } = barInfo;
    bindNativeChipBarCapture(container);
    const shouldDim = Boolean(activeDirectionGroupId);
    if (container.hasAttribute("data-ytt-group-active") !== shouldDim) container.toggleAttribute("data-ytt-group-active", shouldDim);
    for (const nc of nativeChips) {
      if (nc.hasAttribute("data-ytt-native-dimmed") !== shouldDim) nc.toggleAttribute("data-ytt-native-dimmed", shouldDim);
    }
    syncChipBarAdvSlot(barInfo);

    const sig = JSON.stringify({ groups: state.groups.map((g) => `${g.id}:${g.name}`), active: activeDirectionGroupId });
    const existing = [...container.querySelectorAll(":scope > .ytt-native-chip")];
    const positionedRight =
      existing.length === state.groups.length &&
      existing[0]?.previousElementSibling === firstChip &&
      existing.every((btn, i) => btn.dataset.yttGroupId === state.groups[i].id && (i === 0 || btn.previousElementSibling === existing[i - 1]));
    if (positionedRight && sig === lastChipBarSig) return;
    lastChipBarSig = sig;

    for (const old of existing) old.remove();
    const buttons = state.groups.map((g) => {
      const active = activeDirectionGroupId === g.id;
      return el("button", {
        type: "button",
        role: "tab",
        className: active ? "ytt-native-chip ytt-active" : "ytt-native-chip",
        "aria-selected": String(active),
        dataset: { yttGroupId: g.id },
        textContent: g.name,
        onClick: (e) => { e.preventDefault(); e.stopPropagation(); openDirectionStage(g.id); },
      });
    });
    firstChip.after(...buttons);
  };

  // ---- Mind-set 2: Exclusive Group Workspace (#ytt-group-workspace) + Panel -------------

  const parseWorkspaceHash = () => {
    const h = location.hash || "";
    if (!h.startsWith(HASH_PREFIX)) return "";
    try { return decodeURIComponent(h.slice(HASH_PREFIX.length)); } catch { return h.slice(HASH_PREFIX.length); }
  };

  const emitWorkspaceChange = () => document.dispatchEvent(new CustomEvent("ytt:workspace-change", { detail: { targetId: activeWorkspaceId } }));

  const setWsStatus = (msg) => {
    wsStatusText = msg;
    clearTimeout(wsStatusTimer);
    const s = wsRootEl?.querySelector(".ytt-ws-status");
    if (s) s.textContent = msg;
    if (msg) wsStatusTimer = setTimeout(() => { wsStatusText = ""; const elN = wsRootEl?.querySelector(".ytt-ws-status"); if (elN) elN.textContent = ""; }, 4500);
  };

  const closeWorkspace = ({ updateUrl = true } = {}) => {
    const wasOpen = Boolean(activeWorkspaceId || wsRootEl);
    activeWorkspaceId = "";
    wsAdvOpen = false;
    wsReqSeq++;
    FeedControls.closeCardMenu();
    wsFeedSession = null;
    wsFeedKey = "";
    lastWsHeaderSig = "";
    lastWsPanelSig = "";
    wsRenamingGroup = wsRenamingSub = wsCreatingSub = wsPendingDeleteGroup = wsPendingDeleteSub = false;
    if (wsSentinelObs) { wsSentinelObs.disconnect(); wsSentinelObs = null; }
    if (wsRootEl) { wsRootEl.remove(); wsRootEl = null; }
    for (const node of document.querySelectorAll("[data-ytt-hidden-by-workspace]")) {
      node.removeAttribute("data-ytt-hidden-by-workspace");
      if (!node.hasAttribute("data-ytt-hidden-by-direction")) node.hidden = false;
    }
    if (updateUrl && location.pathname === "/" && parseWorkspaceHash()) history.pushState({}, "", "/");
    if (wasOpen) { emitWorkspaceChange(); lastChipBarSig = ""; mountHomeNativeChips(); }
  };

  const mergeChannelRoster = (sources) => {
    const records = [];
    const keyIndex = new Map();
    for (const list of sources) {
      for (const raw of list || []) {
        const info = buildChannelInfo(raw || {});
        if (!info) continue;
        let hit = null;
        for (const k of [info.key, info.handle, info.channelId]) if (k && keyIndex.has(k)) { hit = keyIndex.get(k); break; }
        if (!hit) { records.push({ ...info }); hit = records[records.length - 1]; }
        else {
          if (!hit.handle && info.handle) hit.handle = info.handle;
          if (!hit.channelId && info.channelId) hit.channelId = info.channelId;
          if (!hit.avatar && info.avatar) hit.avatar = info.avatar;
          if ((!hit.name || hit.name.startsWith("UC") || hit.name.startsWith("@")) && info.name) hit.name = info.name;
          if (hit.handle && hit.key.startsWith("/channel/")) hit.key = hit.handle;
        }
        for (const k of [hit.key, hit.handle, hit.channelId]) if (k) keyIndex.set(k, hit);
      }
    }
    return records.sort((a, b) => a.name.localeCompare(b.name));
  };

  const refreshSubscribedRoster = async (force = false) => {
    const domChannels = getGuideSubscribedChannels();
    // Aggregate strictly real subscribed sources (never mix arbitrary unsubscribed grouped channels).
    wsSubscribedRoster = mergeChannelRoster([wsSubscribedRoster, domChannels]);
    renderWorkspaceBatchList();
    if ((wsRosterLoaded && !force) || wsRosterLoading) return;
    wsRosterLoading = true;
    try {
      const [chRes, subsRes] = await Promise.all([
        innertube("getSubscribedChannels", { forceRefresh: force }).catch(() => ({ channels: [] })),
        innertube("getSubscriptionsFeed", { pages: 1 }).catch(() => ({ videos: [] })),
      ]);
      const subsAuthors = (subsRes?.videos || []).filter((v) => v.channelKey).map((v) => ({
        key: v.channelKey, handle: v.channelHandle, channelId: v.channelId, name: v.channelName, avatar: v.channelAvatar,
      }));
      wsSubscribedRoster = mergeChannelRoster([domChannels, chRes?.channels || [], subsAuthors]);
      wsRosterLoaded = true;
      renderWorkspaceBatchList();
    } finally {
      wsRosterLoading = false;
    }
  };

  const updateWorkspaceStatsText = () => {
    const statsEl = wsRootEl?.querySelector(".ytt-ws-stats");
    if (statsEl && activeWorkspaceId) {
      statsEl.textContent = `${wsVideoCount} 个视频 · ${YTTGroups.getGroupChannels(state, activeWorkspaceId).length} 个频道`;
    }
  };

  const triggerJsonImport = () => {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".json,application/json";
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      if (!file) return;
      try {
        await YTTGroups.importJson(await file.text());
        invalidateDirectionCache();
        setWsStatus(`已导入并合并：${file.name}`);
      } catch (err) { setWsStatus(`导入失败：${err?.message || err}`); }
    });
    picker.click();
  };

  const triggerJsonExport = async () => {
    const url = URL.createObjectURL(new Blob([await YTTGroups.exportJson()], { type: "application/json" }));
    const a = el("a", { href: url, download: "yt-tweaks-groups.json" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setWsStatus("已导出 yt-tweaks-groups.json");
  };

  const renderWorkspaceHeader = (force = false) => {
    if (!wsRootEl || !activeWorkspaceId) return;
    const found = YTTGroups.findTarget(state, activeWorkspaceId);
    const headerWrap = wsRootEl.querySelector(".ytt-ws-header-wrap");
    if (!found || !headerWrap) return;
    const { group, subgroup } = found;
    const chCount = YTTGroups.getGroupChannels(state, activeWorkspaceId).length;
    const sig = JSON.stringify({
      id: activeWorkspaceId, name: group.name, subs: group.subgroups.map((s) => `${s.id}:${s.name}`), chCount,
      wsPanelOpen, wsRenamingGroup, wsRenamingSub, wsCreatingSub, wsPendingDeleteSub,
    });
    if (!force && sig === lastWsHeaderSig && headerWrap.children.length > 0) { updateWorkspaceStatsText(); return; }
    lastWsHeaderSig = sig;

    const titleNode = wsRenamingGroup
      ? buildRenameInput("ytt-ws-rename-input", group.name, async (save, next) => {
          wsRenamingGroup = false;
          if (save && next && next !== group.name) await YTTGroups.renameGroup(group.id, next);
          renderWorkspaceHeader(true);
        })
      : el(
          "div",
          { className: "ytt-ws-title-group" },
          el("h1", { className: "ytt-ws-title", textContent: group.name }),
          el("button", {
            type: "button", className: "ytt-ws-icon-btn", title: "重命名分组", dataset: { yttWsAction: "rename-group" }, textContent: "✎",
            onClick: () => { wsRenamingGroup = true; renderWorkspaceHeader(true); const i = wsRootEl?.querySelector(".ytt-ws-rename-input"); i?.focus(); i?.select(); },
          }),
        );

    const topRow = el(
      "div",
      { className: "ytt-ws-header" },
      el(
        "div",
        { className: "ytt-ws-header-left" },
        titleNode,
        el("span", { className: "ytt-ws-stats", textContent: `${wsVideoCount} 个视频 · ${chCount} 个频道` }),
        el("span", { className: "ytt-ws-status", textContent: wsStatusText }),
      ),
      el(
        "div",
        { className: "ytt-ws-header-actions" },
        el("button", { type: "button", className: "ytt-ws-btn", dataset: { yttWsAction: "import" }, textContent: "导入", onClick: triggerJsonImport }),
        el("button", { type: "button", className: "ytt-ws-btn", dataset: { yttWsAction: "export" }, textContent: "导出", onClick: triggerJsonExport }),
        el("button", {
          type: "button",
          className: wsPanelOpen ? "ytt-ws-btn ytt-ws-btn-primary ytt-active" : "ytt-ws-btn ytt-ws-btn-primary",
          dataset: { yttWsAction: "toggle-panel" },
          "aria-expanded": String(wsPanelOpen),
          textContent: wsPanelOpen ? "收起管理 ▴" : "管理分组 ▾",
          onClick: () => { wsPanelOpen = !wsPanelOpen; renderWorkspaceChrome(); if (wsPanelOpen) refreshSubscribedRoster(); },
        }),
      ),
    );

    const subItems = [
      el("button", {
        type: "button", className: activeWorkspaceId === group.id ? "ytt-ws-pill ytt-active" : "ytt-ws-pill",
        dataset: { yttSubPill: group.id }, textContent: "全部",
        onClick: () => { if (activeWorkspaceId !== group.id) openWorkspace(group.id); },
      }),
      ...group.subgroups.map((s) =>
        el("button", {
          type: "button", className: activeWorkspaceId === s.id ? "ytt-ws-pill ytt-active" : "ytt-ws-pill",
          dataset: { yttSubPill: s.id }, textContent: s.name,
          onClick: () => { if (activeWorkspaceId !== s.id) openWorkspace(s.id); },
        }),
      ),
    ];

    if (wsCreatingSub) {
      const subInp = el("input", { type: "text", className: "ytt-ws-inline-input", placeholder: "输入子分组名…", maxLength: 40 });
      stopTypingKeys(subInp);
      subInp.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); wsCreatingSub = false; renderWorkspaceHeader(true); } });
      subItems.push(
        el(
          "form",
          {
            className: "ytt-ws-sub-create-form",
            onSubmit: async (e) => {
              e.preventDefault();
              const name = subInp.value.trim();
              if (!name) return;
              wsCreatingSub = false;
              await YTTGroups.createSubgroup(group.id, name);
              invalidateDirectionCache(group.id);
              renderWorkspaceChrome();
            },
          },
          subInp,
          el("button", { type: "submit", className: "ytt-ws-btn ytt-ws-btn-sm", textContent: "添加" }),
          el("button", { type: "button", className: "ytt-ws-btn ytt-ws-btn-sm", textContent: "取消", onClick: () => { wsCreatingSub = false; renderWorkspaceHeader(true); } }),
        ),
      );
    } else {
      subItems.push(
        el("button", {
          type: "button", className: "ytt-ws-pill ytt-ws-pill-add", dataset: { yttWsAction: "new-subgroup" }, textContent: "+ 新建子组",
          onClick: () => { wsCreatingSub = true; renderWorkspaceHeader(true); wsRootEl?.querySelector(".ytt-ws-sub-create-form input")?.focus(); },
        }),
      );
    }

    if (subgroup) {
      if (wsRenamingSub) {
        subItems.push(
          buildRenameInput("ytt-ws-sub-rename-input", subgroup.name, async (save, next) => {
            wsRenamingSub = false;
            if (save && next && next !== subgroup.name) { await YTTGroups.renameSubgroup(group.id, subgroup.id, next); invalidateDirectionCache(group.id); }
            renderWorkspaceHeader(true);
          }),
        );
      } else {
        subItems.push(
          el("button", {
            type: "button", className: "ytt-ws-sub-op", dataset: { yttWsAction: "rename-subgroup" }, textContent: "重命名子组",
            onClick: () => { wsRenamingSub = true; wsPendingDeleteSub = false; renderWorkspaceHeader(true); const i = wsRootEl?.querySelector(".ytt-ws-sub-rename-input"); i?.focus(); i?.select(); },
          }),
          el("button", {
            type: "button",
            className: wsPendingDeleteSub ? "ytt-ws-sub-op ytt-ws-danger-confirm" : "ytt-ws-sub-op ytt-ws-danger",
            dataset: { yttWsAction: "delete-subgroup" },
            textContent: wsPendingDeleteSub ? "确认删除子组?" : "删除子组",
            onClick: async () => {
              if (!wsPendingDeleteSub) { wsPendingDeleteSub = true; renderWorkspaceHeader(true); return; }
              wsPendingDeleteSub = false;
              const parentId = group.id;
              await YTTGroups.deleteSubgroup(parentId, subgroup.id);
              invalidateDirectionCache(parentId);
              openWorkspace(parentId);
            },
          }),
        );
      }
    }

    headerWrap.replaceChildren(topRow, el("div", { className: "ytt-ws-subgroups" }, ...subItems));
  };

  const renderWorkspaceMemberList = () => {
    const listEl = wsRootEl?.querySelector(".ytt-ws-member-list");
    const found = activeWorkspaceId && YTTGroups.findTarget(state, activeWorkspaceId);
    if (!listEl || !found) return;
    const { group } = found;
    const allMembers = YTTGroups.getGroupChannels(state, activeWorkspaceId);
    const countEl = wsRootEl.querySelector(".ytt-ws-member-count");
    if (countEl) countEl.textContent = `(${allMembers.length})`;

    const q = wsMemberQuery.trim().toLowerCase();
    const filtered = q ? allMembers.filter((c) => c.name.toLowerCase().includes(q) || (c.handle || "").toLowerCase().includes(q) || c.key.toLowerCase().includes(q)) : allMembers;
    if (filtered.length === 0) {
      listEl.replaceChildren(el("div", { className: "ytt-ws-list-empty", textContent: allMembers.length === 0 ? "暂无频道，可从右侧批量添加已订阅频道" : "未找到匹配的组内频道" }));
      return;
    }

    const scopeSubIds = new Set(group.subgroups.map((s) => s.id));
    listEl.replaceChildren(
      ...filtered.map((ch) => {
        const curSub = ch.memberships.find((id) => scopeSubIds.has(id)) || group.id;
        const sel = el(
          "select",
          {
            className: "ytt-ws-subgroup-select",
            title: "切换所属子分组",
            onChange: async () => { await YTTGroups.moveChannelWithinGroup(ch.key, group.id, sel.value); invalidateDirectionCache(group.id); },
          },
          el("option", { value: group.id, textContent: `一级：${group.name}` }),
          ...group.subgroups.map((s) => el("option", { value: s.id, textContent: `子组：${s.name}` })),
        );
        sel.value = curSub;
        return el(
          "div",
          { className: "ytt-ws-member-row", dataset: { channelKey: ch.key } },
          el(
            "a",
            { className: "ytt-ws-ch-link", href: ch.handle || ch.key },
            avatarNode(ch.avatar, ch.name, "ytt-ws-ch-avatar"),
            el("span", { className: "ytt-ws-ch-text" }, el("span", { className: "ytt-ws-ch-name", textContent: ch.name }), ch.handle && ch.handle !== ch.name ? el("span", { className: "ytt-ws-ch-handle", textContent: ch.handle.slice(1) }) : null),
          ),
          sel,
          el("button", {
            type: "button", className: "ytt-ws-member-remove", title: "移出当前分组", textContent: "×",
            onClick: async () => { await YTTGroups.removeChannelFromScope(ch, activeWorkspaceId); invalidateDirectionCache(group.id); },
          }),
        );
      }),
    );
  };

  const renderWorkspaceBatchList = () => {
    const listEl = wsRootEl?.querySelector(".ytt-ws-batch-list");
    const addAllBtn = wsRootEl?.querySelector(".ytt-ws-batch-add-all");
    const found = activeWorkspaceId && YTTGroups.findTarget(state, activeWorkspaceId);
    if (!listEl || !found) return;

    const assignedKeys = YTTGroups.getFilterKeys(state, activeWorkspaceId);
    const q = wsSubQuery.trim().toLowerCase();
    const filtered = q ? wsSubscribedRoster.filter((c) => c.name.toLowerCase().includes(q) || (c.handle || "").toLowerCase().includes(q) || c.key.toLowerCase().includes(q)) : wsSubscribedRoster;
    const isAssigned = (ch) => assignedKeys.has(ch.key) || (ch.handle && assignedKeys.has(ch.handle)) || (ch.channelId && assignedKeys.has(ch.channelId));
    const unassigned = filtered.filter((ch) => !isAssigned(ch));

    if (addAllBtn) {
      addAllBtn.disabled = unassigned.length === 0;
      addAllBtn.textContent = unassigned.length > 0 ? `批量加入匹配 (${unassigned.length})` : "当前匹配已全部加入";
      addAllBtn.onclick = async () => {
        if (unassigned.length === 0) return;
        await YTTGroups.batchAddChannelsToTarget(unassigned, activeWorkspaceId);
        invalidateDirectionCache(found.group.id);
        setWsStatus(`已批量加入 ${unassigned.length} 个频道`);
      };
    }

    if (filtered.length === 0) {
      listEl.replaceChildren(el("div", { className: "ytt-ws-list-empty", textContent: wsRosterLoading ? "正在读取已订阅频道名册…" : "暂无可匹配的已订阅频道" }));
      return;
    }

    listEl.replaceChildren(
      ...filtered.map((ch) => {
        const cb = el("input", {
          type: "checkbox",
          checked: isAssigned(ch),
          onChange: async () => {
            if (cb.checked) await YTTGroups.setChannelMembership(ch, activeWorkspaceId, true);
            else await YTTGroups.removeChannelFromScope(ch, activeWorkspaceId);
            invalidateDirectionCache(found.group.id);
          },
        });
        return el(
          "label",
          { className: "ytt-ws-batch-item", dataset: { channelKey: ch.key } },
          cb,
          avatarNode(ch.avatar, ch.name, "ytt-ws-ch-avatar"),
          el("span", { className: "ytt-ws-ch-text" }, el("span", { className: "ytt-ws-ch-name", textContent: ch.name }), ch.handle ? el("span", { className: "ytt-ws-ch-handle", textContent: ch.handle.slice(1) }) : null),
        );
      }),
    );
  };

  const renderWorkspaceKeywords = () => {
    const bodyEl = wsRootEl?.querySelector(".ytt-ws-keywords-body");
    const found = activeWorkspaceId && YTTGroups.findTarget(state, activeWorkspaceId);
    if (!bodyEl || !found) return;

    const customKws = YTTGroups.getTargetKeywords(state, activeWorkspaceId);
    const matcher = YTTGroups.buildTopicMatcher(state, activeWorkspaceId);
    const queries = YTTGroups.buildDirectionQueries(state, activeWorkspaceId);
    const ownSet = new Set(customKws);

    const customChips = customKws.map((kw) =>
      el(
        "span",
        { className: "ytt-keyword-chip", dataset: { keyword: kw } },
        el("span", { className: "ytt-keyword-chip-text", textContent: kw }),
        el("button", {
          type: "button", className: "ytt-keyword-chip-remove", title: "删除方向词", textContent: "×",
          onClick: async () => { await YTTGroups.removeTargetKeyword(activeWorkspaceId, kw); invalidateDirectionCache(found.group.id); },
        }),
      ),
    );
    const autoTags = [
      ...matcher.customKeywords.filter((k) => !ownSet.has(k)).map((kw) => el("span", { className: "ytt-keyword-tag ytt-keyword-tag-inherited", textContent: kw })),
      ...matcher.autoTerms.slice(0, MAX_AUTO_TAGS).map((t) => el("span", { className: "ytt-keyword-tag", textContent: t })),
      matcher.autoTerms.length > MAX_AUTO_TAGS ? el("span", { className: "ytt-keyword-tag", textContent: `+${matcher.autoTerms.length - MAX_AUTO_TAGS}` }) : null,
    ].filter(Boolean);

    bodyEl.replaceChildren(
      ...[
        customChips.length > 0 ? el("div", { className: "ytt-ws-kw-chips" }, ...customChips) : null,
        el(
          "div",
          { className: "ytt-ws-kw-preview" },
          el("span", { className: "ytt-keyword-auto-label", textContent: "首页搜索词预览" }),
          ...(queries.length > 0 ? queries.map((q) => el("span", { className: "ytt-ws-query-pill", textContent: q })) : [el("span", { className: "ytt-ws-muted", textContent: "无" })]),
        ),
        el(
          "div",
          { className: "ytt-ws-kw-preview" },
          el("span", { className: "ytt-keyword-auto-label", textContent: "自动同义扩展" }),
          ...(autoTags.length > 0 ? autoTags : [el("span", { className: "ytt-ws-muted", textContent: "暂无内置扩展，可直接添加自定义词" })]),
        ),
      ].filter(Boolean),
    );
  };

  const renderWorkspaceGroupOps = () => {
    const opsEl = wsRootEl?.querySelector(".ytt-ws-group-ops");
    const found = activeWorkspaceId && YTTGroups.findTarget(state, activeWorkspaceId);
    if (!opsEl || !found) return;
    const { group } = found;
    const idx = state.groups.findIndex((g) => g.id === group.id);
    const newGroupInput = el("input", { type: "text", className: "ytt-ws-new-group-input", placeholder: "新建一级分组…", maxLength: 40 });
    stopTypingKeys(newGroupInput);

    opsEl.replaceChildren(
      el(
        "div",
        { className: "ytt-ws-ops-row" },
        el("span", { className: "ytt-ws-section-label", textContent: "分组排序与操作" }),
        el("button", { type: "button", className: "ytt-ws-btn ytt-ws-btn-sm", dataset: { yttWsAction: "move-group-prev" }, disabled: idx <= 0, textContent: "← 前移", onClick: () => YTTGroups.moveGroup(group.id, -1) }),
        el("button", { type: "button", className: "ytt-ws-btn ytt-ws-btn-sm", dataset: { yttWsAction: "move-group-next" }, disabled: idx === -1 || idx >= state.groups.length - 1, textContent: "后移 →", onClick: () => YTTGroups.moveGroup(group.id, 1) }),
        el(
          "form",
          {
            className: "ytt-ws-new-group-form",
            onSubmit: async (e) => {
              e.preventDefault();
              const name = newGroupInput.value.trim();
              if (!name) return;
              newGroupInput.value = "";
              const { group: created } = await YTTGroups.createGroup(name);
              if (created) setWsStatus(`已新建分组：${created.name}`);
            },
          },
          newGroupInput,
          el("button", { type: "submit", className: "ytt-ws-btn ytt-ws-btn-sm", textContent: "新建分组" }),
        ),
        el("button", {
          type: "button",
          className: wsPendingDeleteGroup ? "ytt-ws-btn ytt-ws-btn-sm ytt-ws-danger-confirm" : "ytt-ws-btn ytt-ws-btn-sm ytt-ws-danger",
          dataset: { yttWsAction: "delete-group" },
          textContent: wsPendingDeleteGroup ? "再次点击确认删除" : "删除当前分组",
          onClick: async () => {
            if (!wsPendingDeleteGroup) { wsPendingDeleteGroup = true; renderWorkspaceGroupOps(); return; }
            wsPendingDeleteGroup = false;
            const delId = group.id;
            await YTTGroups.deleteGroup(delId);
            invalidateDirectionCache(delId);
            closeWorkspace({ updateUrl: true });
          },
        }),
      ),
    );
  };

  const renderWorkspaceAdvHost = () => {
    const section = wsRootEl?.querySelector(".ytt-ws-adv-section");
    if (!section) return;
    const toggleBtn = section.querySelector(".ytt-ws-adv-toggle");
    const host = section.querySelector(".ytt-ws-adv-host");
    if (toggleBtn) {
      toggleBtn.textContent = wsAdvOpen ? "收起高级 ▴" : "高级 ▾";
      toggleBtn.classList.toggle("ytt-active", wsAdvOpen);
      toggleBtn.setAttribute("aria-expanded", String(wsAdvOpen));
    }
    if (!host) return;
    if (wsAdvOpen) {
      if (!host.querySelector(".ytt-adv-panel")) host.replaceChildren(FeedControls.createAdvancedPanel());
    } else if (host.children.length > 0) {
      host.replaceChildren();
    }
  };

  const renderWorkspacePanelShell = () => {
    const host = wsRootEl?.querySelector(".ytt-ws-panel-host");
    if (!host) return;
    if (!wsPanelOpen) { lastWsPanelSig = ""; if (host.children.length > 0) host.replaceChildren(); return; }

    const found = YTTGroups.findTarget(state, activeWorkspaceId);
    const panelSig = JSON.stringify({
      id: activeWorkspaceId, u: state.updatedAt, gOrder: state.groups.map((g) => g.id),
      subs: found?.group.subgroups.map((s) => `${s.id}:${s.name}`) || [],
      kw: YTTGroups.getTargetKeywords(state, activeWorkspaceId),
      ch: YTTGroups.getGroupChannels(state, activeWorkspaceId).map((c) => `${c.key}:${c.memberships.join(",")}`),
      delG: wsPendingDeleteGroup, rosterLen: wsSubscribedRoster.length,
    });
    if (host.querySelector(".ytt-ws-panel")) {
      const mInp = host.querySelector(".ytt-ws-member-search");
      if (mInp && document.activeElement !== mInp && mInp.value !== wsMemberQuery) mInp.value = wsMemberQuery;
      const sInp = host.querySelector(".ytt-ws-sub-search");
      if (sInp && document.activeElement !== sInp && sInp.value !== wsSubQuery) sInp.value = wsSubQuery;
      renderWorkspaceAdvHost();
      if (panelSig === lastWsPanelSig) return;
    }
    lastWsPanelSig = panelSig;

    if (!host.querySelector(".ytt-ws-panel")) {
      const memberSearch = el("input", { type: "text", className: "ytt-ws-search-input ytt-ws-member-search", placeholder: "筛选组内频道…", value: wsMemberQuery });
      stopTypingKeys(memberSearch);
      memberSearch.addEventListener("input", () => { wsMemberQuery = memberSearch.value; renderWorkspaceMemberList(); });

      const subSearch = el("input", { type: "text", className: "ytt-ws-search-input ytt-ws-sub-search", placeholder: "搜索已订阅频道或 @handle…", value: wsSubQuery });
      stopTypingKeys(subSearch);
      subSearch.addEventListener("input", () => { wsSubQuery = subSearch.value; renderWorkspaceBatchList(); });

      const kwInput = el("input", { type: "text", className: "ytt-ws-keyword-input", placeholder: "添加首页方向词或 /regex/i…", maxLength: 80 });
      stopTypingKeys(kwInput);
      const kwForm = el(
        "form",
        {
          className: "ytt-ws-keyword-form",
          onSubmit: async (e) => {
            e.preventDefault();
            const val = kwInput.value.trim();
            if (!val || !activeWorkspaceId) return;
            kwInput.value = "";
            const f = YTTGroups.findTarget(state, activeWorkspaceId);
            await YTTGroups.addTargetKeyword(activeWorkspaceId, val);
            if (f) invalidateDirectionCache(f.group.id);
          },
        },
        kwInput,
        el("button", { type: "submit", className: "ytt-ws-btn ytt-ws-btn-sm", textContent: "+ 添加方向词" }),
      );

      host.replaceChildren(
        el(
          "div",
          { className: "ytt-ws-panel" },
          el(
            "div",
            { className: "ytt-ws-channels-grid" },
            el(
              "div", { className: "ytt-ws-col ytt-ws-col-members" },
              el("div", { className: "ytt-ws-col-head" }, el("span", { className: "ytt-ws-section-label", textContent: "组内频道 " }, el("span", { className: "ytt-ws-member-count" })), memberSearch),
              el("div", { className: "ytt-ws-member-list" }),
            ),
            el(
              "div", { className: "ytt-ws-col ytt-ws-col-batch" },
              el("div", { className: "ytt-ws-col-head" }, el("span", { className: "ytt-ws-section-label", textContent: "+ 批量添加已订阅频道" }), subSearch),
              el("div", { className: "ytt-ws-batch-list" }),
              el("div", { className: "ytt-ws-batch-foot" }, el("button", { type: "button", className: "ytt-ws-btn ytt-ws-btn-sm ytt-ws-batch-add-all", textContent: "批量加入匹配" })),
            ),
          ),
          el(
            "div", { className: "ytt-ws-keywords-section" },
            el("div", { className: "ytt-ws-kw-head" }, el("span", { className: "ytt-ws-section-label", textContent: "首页方向词配置" }), kwForm),
            el("div", { className: "ytt-ws-keywords-body" }),
          ),
          el(
            "div", { className: "ytt-ws-adv-section" },
            el(
              "div",
              { className: "ytt-ws-adv-head" },
              el(
                "div",
                { className: "ytt-ws-adv-title-wrap" },
                el("span", { className: "ytt-ws-section-label", textContent: "推荐流高级设置" }),
                el("span", { className: "ytt-ws-muted", textContent: "所有分组共用" }),
              ),
              el("button", {
                type: "button",
                className: "ytt-ws-btn ytt-ws-btn-sm ytt-ws-adv-toggle",
                dataset: { yttAdvToggle: "workspace" },
                "aria-expanded": "false",
                textContent: "高级 ▾",
                onClick: () => {
                  wsAdvOpen = !wsAdvOpen;
                  renderWorkspaceAdvHost();
                },
              }),
            ),
            el("div", { className: "ytt-ws-adv-host" }),
          ),
          el("div", { className: "ytt-ws-group-ops" }),
        ),
      );
    }

    renderWorkspaceMemberList();
    renderWorkspaceBatchList();
    renderWorkspaceKeywords();
    renderWorkspaceAdvHost();
    renderWorkspaceGroupOps();
  };

  const renderWorkspaceChrome = () => { renderWorkspaceHeader(); renderWorkspacePanelShell(); };

  // ---- Workspace 100% pure member-channel video stream & channel backfill ---------------

  const runBoundedPool = async (items, limit, worker) => {
    const results = new Array(items.length);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
          const i = cursor++;
          results[i] = await worker(items[i], i).catch(() => null);
        }
      }),
    );
    return results;
  };

  const mergeDuplicateWorkspaceVideo = (session, raw, activeLists = []) => {
    const existing = session.itemsById.get(raw.videoId);
    if (!existing) return;
    if (!existing.feedbackToken && raw.feedbackToken) existing.feedbackToken = raw.feedbackToken;
    const incomingPct = Math.min(100, Math.max(0, Math.round(Number(raw.watchedPercent) || 0)));
    if (incomingPct <= (Number(existing.watchedPercent) || 0)) return;
    existing.watchedPercent = incomingPct;
    if (FeedControls.shouldHideByWatched(existing)) {
      session.itemsById.delete(raw.videoId);
      removeFromList(session.pendingRender, existing);
      for (const list of activeLists) removeFromList(list, existing);
      if (wsRootEl && activeWorkspaceId === session.targetId) {
        let removed = 0;
        for (const card of wsRootEl.querySelectorAll(".ytt-video-card")) {
          if (card.dataset.videoId === raw.videoId) { card.remove(); removed++; }
        }
        if (removed > 0) {
          wsVideoCount = Math.max(0, wsVideoCount - removed);
          updateWorkspaceStatsText();
        }
      }
    } else if (wsRootEl && activeWorkspaceId === session.targetId) {
      syncRenderedCardProgress(wsRootEl, raw.videoId, incomingPct);
    }
  };

  const filterPureMemberVideos = (videos, targetId, session, { allowTitleFallback = true, activeLists = [] } = {}) => {
    const { seenIds, coveredChannelKeys } = session;
    const allowedKeys = YTTGroups.getFilterKeys(state, targetId);
    const handlelessMap = YTTGroups.getHandlelessTitleMap(state, targetId);
    const learnedPairs = [];
    const matched = [];
    for (const raw of videos || []) {
      if (!raw?.videoId) continue;
      if (seenIds.has(raw.videoId)) {
        mergeDuplicateWorkspaceVideo(session, raw, activeLists);
        continue;
      }
      // Record watched-filtered IDs in seenIds so progress-less channel backfill duplicates cannot reappear.
      if (FeedControls.shouldHideByWatched(raw)) {
        seenIds.add(raw.videoId);
        continue;
      }
      if (isVideoBlocked(raw) || FeedControls.isVideoHidden(raw)) continue;
      const m = matchMemberChannel(raw, allowedKeys, handlelessMap, learnedPairs, { allowTitleFallback });
      if (!m.matched) continue;
      seenIds.add(raw.videoId);
      if (m.matchedChannelKey) coveredChannelKeys.add(m.matchedChannelKey);
      const storedCh = YTTGroups.findChannel(state, m.matchedChannelKey) || YTTGroups.findChannel(state, { key: raw.channelKey, handle: raw.channelHandle, channelId: raw.channelId });
      if (storedCh) coveredChannelKeys.add(storedCh.key);
      const item = { ...raw, isMember: true };
      session.itemsById.set(raw.videoId, item);
      matched.push(item);
    }
    if (learnedPairs.length > 0) YTTGroups.learnChannelHandles(learnedPairs);
    return matched;
  };

  // Unified channel backfill for both initial uncovered channels and per-channel continuations;
  // validates every returned video's author against the workspace's group members.
  const fetchChannelBackfillBatch = async (session, targetId, entries, activeLists = []) => {
    if (entries.length === 0) return [];
    const learnedPairs = [];
    const responses = await runBoundedPool(entries, 4, ({ ch, continuation }) =>
      innertube("getChannelVideos", {
        key: ch.key,
        channelId: ch.channelId,
        handle: ch.handle,
        continuation,
        fallbackName: ch.name,
        fallbackAvatar: ch.avatar,
      }),
    );
    const collected = [];
    responses.forEach((res, idx) => {
      const { ch } = entries[idx];
      if (!res) return;
      const meta = res.channelMeta;
      if (
        meta?.channelHandle?.startsWith("/@") &&
        !ch.handle &&
        (!meta.channelId || !ch.channelId || meta.channelId === ch.channelId) &&
        !YTTGroups.findChannel(state, meta.channelHandle)
      ) {
        learnedPairs.push({ key: ch.key, handle: meta.channelHandle, byTitle: false });
      }
      if (res.continuation) session.channelContinuations.push({ ch, continuation: res.continuation });
      collected.push(...filterPureMemberVideos(res.videos, targetId, session, { allowTitleFallback: false, activeLists: [...activeLists, collected] }));
    });
    if (learnedPairs.length > 0) YTTGroups.learnChannelHandles(learnedPairs);
    return collected;
  };

  const hasMoreWorkspaceData = (s) =>
    Boolean(s && (s.pendingRender.length > 0 || s.subsContinuation || s.uncoveredQueue.length > 0 || s.channelContinuations.length > 0));

  const loadMoreWorkspacePage = async (targetId) => {
    const session = wsFeedSession;
    if (!session || session.targetId !== targetId || session.loadingMore || !hasMoreWorkspaceData(session) || activeWorkspaceId !== targetId || !wsRootEl) return;
    session.loadingMore = true;
    const reqSeq = wsReqSeq;
    const footer = wsRootEl.querySelector(".ytt-ws-footer");
    if (footer) footer.textContent = "正在加载更多组内视频…";

    try {
      const newlyFetched = [];
      if (session.subsContinuation) {
        const cont = session.subsContinuation;
        session.subsContinuation = "";
        const more = await innertube("fetchMoreSubscriptions", { continuation: cont }).catch(() => ({ videos: [], continuation: "" }));
        if (reqSeq !== wsReqSeq || activeWorkspaceId !== targetId) return;
        session.subsContinuation = more.continuation || "";
        newlyFetched.push(...filterPureMemberVideos(more.videos, targetId, session, { allowTitleFallback: true, activeLists: [newlyFetched] }));
      }
      if (newlyFetched.length + session.pendingRender.length < WS_PAGE_SIZE && session.uncoveredQueue.length > 0) {
        const entries = session.uncoveredQueue.splice(0, 6).map((ch) => ({ ch }));
        const backfilled = await fetchChannelBackfillBatch(session, targetId, entries, [newlyFetched]);
        if (reqSeq !== wsReqSeq || activeWorkspaceId !== targetId) return;
        newlyFetched.push(...backfilled);
      }
      if (newlyFetched.length + session.pendingRender.length < WS_PAGE_SIZE && session.channelContinuations.length > 0) {
        const batchConts = session.channelContinuations.splice(0, 4);
        const moreCh = await fetchChannelBackfillBatch(session, targetId, batchConts, [newlyFetched]);
        if (reqSeq !== wsReqSeq || activeWorkspaceId !== targetId) return;
        newlyFetched.push(...moreCh);
      }
      session.pendingRender.push(...newlyFetched);
      const toAppend = session.pendingRender.splice(0, WS_PAGE_SIZE);
      if (toAppend.length > 0) {
        const frag = document.createDocumentFragment();
        for (const v of toAppend) frag.append(createVideoCard(v, { showMemberBadge: false }));
        wsRootEl.querySelector(".ytt-video-grid").append(frag);
        wsVideoCount += toAppend.length;
        updateWorkspaceStatsText();
      }
      if (footer) footer.textContent = hasMoreWorkspaceData(session) ? "" : "已展示全部组内频道视频";
    } finally {
      session.loadingMore = false;
    }
  };

  const attachWorkspaceSentinel = (targetId) => {
    if (wsSentinelObs) wsSentinelObs.disconnect();
    const sentinel = wsRootEl?.querySelector(".ytt-ws-sentinel");
    if (!sentinel) return;
    wsSentinelObs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && shouldTriggerSentinel()) loadMoreWorkspacePage(targetId);
    }, { rootMargin: "320px 0px" });
    wsSentinelObs.observe(sentinel);
  };

  const buildWorkspaceFeedKey = (targetId) =>
    `${targetId}|${YTTGroups.getGroupChannels(state, targetId).map((c) => c.key).join(",")}|${blockWordsSig}|${hideShortsSetting}|${hideListsSetting}|${FeedControls.getSettings().watchedRule}`;

  const loadWorkspaceFeed = async (targetId) => {
    if (!wsRootEl || activeWorkspaceId !== targetId) return;
    const reqSeq = ++wsReqSeq;
    // Clear active pagination session and sentinel while initial load is in flight to prevent scroll races.
    wsFeedSession = null;
    if (wsSentinelObs) { wsSentinelObs.disconnect(); wsSentinelObs = null; }
    wsFeedKey = buildWorkspaceFeedKey(targetId);
    await settingsReady;
    if (reqSeq !== wsReqSeq || !wsRootEl || activeWorkspaceId !== targetId) return;

    const grid = wsRootEl.querySelector(".ytt-video-grid");
    const footer = wsRootEl.querySelector(".ytt-ws-footer");
    const groupChannels = YTTGroups.getGroupChannels(state, targetId);
    wsFeedKey = buildWorkspaceFeedKey(targetId);

    if (groupChannels.length === 0) {
      wsVideoCount = 0;
      updateWorkspaceStatsText();
      grid.replaceChildren(el("div", { className: "ytt-empty-state", textContent: "该分组暂无频道，可点击上方「管理分组 ▾」批量添加已订阅频道。" }));
      footer.textContent = "";
      return;
    }

    renderSkeletonCards(grid, 8);
    footer.textContent = "";
    const session = {
      targetId, seenIds: new Set(), itemsById: new Map(), coveredChannelKeys: new Set(), subsContinuation: "",
      uncoveredQueue: [], channelContinuations: [], pendingRender: [], loadingMore: false,
    };

    try {
      // Strictly FEsubscriptions (60s cache) + on-demand group member channel browse. NEVER /search!
      const subsRes = await innertube("getSubscriptionsFeed", { pages: 2 }).catch(() => ({ videos: [], continuation: "" }));
      if (reqSeq !== wsReqSeq || activeWorkspaceId !== targetId) return;
      session.subsContinuation = subsRes?.continuation || "";
      const fromSubs = filterPureMemberVideos(subsRes?.videos || [], targetId, session, { allowTitleFallback: true });

      const uncovered = groupChannels.filter((ch) => !session.coveredChannelKeys.has(ch.key));
      session.uncoveredQueue = uncovered.slice(6);
      let backfilled = [];
      if (uncovered.length > 0) backfilled = await fetchChannelBackfillBatch(session, targetId, uncovered.slice(0, 6).map((ch) => ({ ch })), [fromSubs]);
      else if (fromSubs.length < 16) backfilled = await fetchChannelBackfillBatch(session, targetId, groupChannels.slice(0, 4).map((ch) => ({ ch })), [fromSubs]);
      if (reqSeq !== wsReqSeq || activeWorkspaceId !== targetId || !wsRootEl) return;

      const combined = [...fromSubs, ...backfilled];
      const firstBatch = combined.slice(0, Math.max(WS_PAGE_SIZE, 24));
      session.pendingRender = combined.slice(firstBatch.length);
      wsVideoCount = firstBatch.length;
      updateWorkspaceStatsText();

      if (firstBatch.length === 0) {
        grid.replaceChildren(el("div", { className: "ytt-empty-state", textContent: "该分组内的频道近期暂无可显示的视频。" }));
        footer.textContent = "";
      } else {
        grid.replaceChildren(...firstBatch.map((v) => createVideoCard(v, { showMemberBadge: false })));
        footer.textContent = hasMoreWorkspaceData(session) ? "" : "已展示全部组内频道视频";
      }
      // Publish session only after initial batch commits so scroll pagination cannot race replaceChildren.
      wsFeedSession = session;
      attachWorkspaceSentinel(targetId);
    } catch (err) {
      if (reqSeq !== wsReqSeq || activeWorkspaceId !== targetId || !wsRootEl) return;
      grid.replaceChildren(el("div", { className: "ytt-empty-state", textContent: `加载分组视频失败：${err?.message || err}` }));
    }
  };

  const ensureWorkspaceMounted = (homeBrowse) => {
    const richGrid = homeBrowse.querySelector("ytd-rich-grid-renderer");
    const nativeContents = richGrid?.querySelector(":scope > #contents");
    const nativeHeader = richGrid?.querySelector(":scope > #header") || homeBrowse.querySelector("ytd-feed-filter-chip-bar-renderer, chip-bar-view-model");
    hideNativeEl(nativeContents, "data-ytt-hidden-by-workspace");
    hideNativeEl(nativeHeader, "data-ytt-hidden-by-workspace");

    if (!wsRootEl) {
      wsRootEl = el(
        "section",
        { id: "ytt-group-workspace", className: "ytt-group-workspace" },
        el("div", { className: "ytt-ws-chrome" }, el("div", { className: "ytt-ws-header-wrap" }), el("div", { className: "ytt-ws-panel-host" })),
        el("div", { className: "ytt-ws-feed" }, el("div", { className: "ytt-video-grid" }), el("div", { className: "ytt-ws-footer" }), el("div", { className: "ytt-ws-sentinel", "aria-hidden": "true" })),
      );
    }
    // Re-parent existing in-memory workspace node if YouTube SPA rebuilt ytd-rich-grid-renderer.
    mountBeforeNativeContents(wsRootEl, homeBrowse);
    attachGridResize(wsRootEl.querySelector(".ytt-video-grid"));
    return wsRootEl;
  };

  const openWorkspace = (targetId, { pushHistory = true } = {}) => {
    if (!targetId) { closeWorkspace({ updateUrl: pushHistory }); return; }
    const found = YTTGroups.findTarget(state, targetId);
    if (stateLoaded && !found) return;

    if (location.pathname !== "/") {
      try { sessionStorage.setItem(PENDING_WS_KEY, targetId); } catch { /* ignore */ }
      const homeLink = document.querySelector('ytd-guide-renderer a[href="/"], ytd-masthead a#logo');
      if (homeLink) homeLink.click();
      else location.assign(`/${HASH_PREFIX}${encodeURIComponent(targetId)}`);
      return;
    }

    const homeBrowse = getHomeBrowse();
    if (!homeBrowse) return;
    if (activeDirectionGroupId) exitDirectionStage();

    const prevFound = activeWorkspaceId ? YTTGroups.findTarget(state, activeWorkspaceId) : null;
    if (!(prevFound && found && prevFound.group.id === found.group.id)) {
      wsMemberQuery = "";
      wsSubQuery = "";
      wsStatusText = "";
    }
    wsRenamingGroup = wsRenamingSub = wsCreatingSub = wsPendingDeleteGroup = wsPendingDeleteSub = false;
    wsVideoCount = 0;
    activeWorkspaceId = targetId;

    if (pushHistory && parseWorkspaceHash() !== targetId) {
      history.pushState({ yttWorkspace: targetId }, "", `/${HASH_PREFIX}${encodeURIComponent(targetId)}`);
    }
    ensureWorkspaceMounted(homeBrowse);
    renderWorkspaceChrome();
    if (wsPanelOpen) refreshSubscribedRoster();
    emitWorkspaceChange();
    loadWorkspaceFeed(targetId);
  };

  const consumePendingOrHashWorkspace = () => {
    if (location.pathname !== "/") { if (activeWorkspaceId) closeWorkspace({ updateUrl: false }); return; }
    let pending = "";
    try { pending = sessionStorage.getItem(PENDING_WS_KEY) || ""; if (pending) sessionStorage.removeItem(PENDING_WS_KEY); } catch { pending = ""; }
    if (pending && YTTGroups.findTarget(state, pending)) {
      history.replaceState({ yttWorkspace: pending }, "", `/${HASH_PREFIX}${encodeURIComponent(pending)}`);
      openWorkspace(pending, { pushHistory: false });
      return;
    }
    const fromHash = parseWorkspaceHash();
    if (fromHash && fromHash !== activeWorkspaceId && YTTGroups.findTarget(state, fromHash)) openWorkspace(fromHash, { pushHistory: false });
  };

  // ---- Reconciliation, global navigation, & state subscriptions -------------------------

  const reconcile = () => {
    reconcileQueued = false;
    if (!stateLoaded) return;
    if (location.pathname !== "/") {
      if (activeDirectionGroupId) exitDirectionStage();
      if (activeWorkspaceId) closeWorkspace({ updateUrl: false });
      return;
    }
    consumePendingOrHashWorkspace();
    if (activeWorkspaceId) {
      if (!YTTGroups.findTarget(state, activeWorkspaceId)) { closeWorkspace({ updateUrl: true }); return; }
      const homeBrowse = getHomeBrowse();
      if (homeBrowse) {
        const wasConnected = Boolean(wsRootEl?.isConnected);
        ensureWorkspaceMounted(homeBrowse);
        renderWorkspaceChrome();
        const nextFeedKey = buildWorkspaceFeedKey(activeWorkspaceId);
        const gridEmptyWithSession = Boolean(wsFeedSession && wsVideoCount > 0 && !wsRootEl?.querySelector(".ytt-video-card"));
        if (nextFeedKey !== wsFeedKey || gridEmptyWithSession) loadWorkspaceFeed(activeWorkspaceId);
        else if (!wasConnected && wsFeedSession) attachWorkspaceSentinel(activeWorkspaceId);
      }
      return;
    }
    mountHomeNativeChips();
    if (activeDirectionGroupId) {
      const homeBrowse = getHomeBrowse();
      if (homeBrowse) {
        const wasConnected = Boolean(directionStageEl?.isConnected);
        const stage = ensureDirectionStageMounted(homeBrowse);
        const cached = directionSessions.get(activeDirectionGroupId);
        if (cached?.rendered.length > 0 && !stage.querySelector(".ytt-video-card")) {
          stage.querySelector(".ytt-video-grid").replaceChildren(...cached.rendered.map((v) => createVideoCard(v, { showMemberBadge: true })));
        }
        if (!wasConnected) attachDirectionSentinel(activeDirectionGroupId);
      }
    }
  };

  const scheduleReconcile = () => {
    if (reconcileQueued) return;
    reconcileQueued = true;
    requestAnimationFrame(reconcile);
  };

  document.addEventListener("click", (e) => {
    if (!activeWorkspaceId) return;
    if (e.target.closest('ytd-guide-renderer a[href="/"], ytd-mini-guide-renderer a[href="/"], ytd-masthead a#logo')) {
      e.preventDefault();
      closeWorkspace({ updateUrl: true });
    }
  }, true);

  window.addEventListener("popstate", () => {
    if (location.pathname !== "/") { if (activeWorkspaceId) closeWorkspace({ updateUrl: false }); return; }
    const targetId = parseWorkspaceHash();
    if (targetId && YTTGroups.findTarget(state, targetId)) { if (activeWorkspaceId !== targetId) openWorkspace(targetId, { pushHistory: false }); }
    else if (activeWorkspaceId) closeWorkspace({ updateUrl: false });
  });

  window.addEventListener("yt-navigate-start", () => { if (activeDirectionGroupId) exitDirectionStage(); });
  for (const evt of ["yt-navigate-finish", "yt-page-data-updated"]) {
    window.addEventListener(evt, scheduleReconcile);
    document.addEventListener(evt, scheduleReconcile);
  }

  window.addEventListener("scroll", () => {
    if (window.scrollY + window.innerHeight < (document.documentElement.scrollHeight || 0) - 650) return;
    if (activeWorkspaceId) loadMoreWorkspacePage(activeWorkspaceId);
    else if (activeDirectionGroupId) loadMoreDirectionPage(activeDirectionGroupId);
  }, { passive: true });

  const isOwnNode = (node) => {
    const elNode = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(elNode?.closest?.("#ytt-direction-stage, #ytt-group-workspace, .ytt-native-chip, .ytt-chipbar-adv-slot, .ytt-group-menu, .ytt-card-menu, .ytt-feed-toast, #ytt-guide-groups"));
  };

  const pruneHiddenVideosInPlace = (videoIds) => {
    const idSet = new Set(videoIds);
    if (idSet.size === 0) return;
    for (const session of directionSessions.values()) {
      session.rendered = session.rendered.filter((v) => !idSet.has(v.videoId));
      session.memberQueue = session.memberQueue.filter((v) => !idSet.has(v.videoId));
      session.streamAQueue = session.streamAQueue.filter((v) => !idSet.has(v.videoId));
      session.streamBQueue = session.streamBQueue.filter((v) => !idSet.has(v.videoId));
    }
    if (directionStageEl) {
      for (const card of directionStageEl.querySelectorAll(".ytt-video-card")) {
        if (idSet.has(card.dataset.videoId)) card.remove();
      }
    }
    if (wsFeedSession) {
      wsFeedSession.pendingRender = wsFeedSession.pendingRender.filter((v) => !idSet.has(v.videoId));
    }
    if (wsRootEl) {
      let removed = 0;
      for (const card of wsRootEl.querySelectorAll(".ytt-video-card")) {
        if (idSet.has(card.dataset.videoId)) {
          card.remove();
          removed++;
        }
      }
      if (removed > 0) {
        wsVideoCount = Math.max(0, wsVideoCount - removed);
        updateWorkspaceStatsText();
      }
    }
  };

  const pruneBlockedChannelsInPlace = (channels) => {
    const keySet = new Set();
    for (const ch of channels || []) {
      for (const k of [ch?.key, ch?.handle, ch?.channelId]) if (k) keySet.add(k);
    }
    if (keySet.size === 0) return;
    const matchesChannel = (v) =>
      !v.isMember && Boolean((v.channelKey && keySet.has(v.channelKey)) || (v.channelHandle && keySet.has(v.channelHandle)) || (v.channelId && keySet.has(v.channelId)));

    for (const session of directionSessions.values()) {
      session.rendered = session.rendered.filter((v) => !matchesChannel(v));
      session.streamAQueue = session.streamAQueue.filter((v) => !matchesChannel(v));
      session.streamBQueue = session.streamBQueue.filter((v) => !matchesChannel(v));
    }
    if (directionStageEl) {
      for (const card of directionStageEl.querySelectorAll(".ytt-video-card")) {
        if (card.dataset.member === "true") continue;
        if (
          (card.dataset.channelKey && keySet.has(card.dataset.channelKey)) ||
          (card.dataset.channelHandle && keySet.has(card.dataset.channelHandle)) ||
          (card.dataset.channelId && keySet.has(card.dataset.channelId))
        ) {
          card.remove();
        }
      }
    }
  };

  FeedControls.subscribe(({ settingsChanged, feedbackDiff }) => {
    let reloadDir = false;
    let reloadWs = false;

    if (settingsChanged) {
      invalidateDirectionCache();
      if (activeDirectionGroupId) reloadDir = true;
      if (activeWorkspaceId && buildWorkspaceFeedKey(activeWorkspaceId) !== wsFeedKey) reloadWs = true;
    }

    if (feedbackDiff) {
      if (feedbackDiff.removedHidden.length > 0) {
        invalidateDirectionCache();
        if (activeDirectionGroupId) reloadDir = true;
        if (activeWorkspaceId) reloadWs = true;
      } else if (feedbackDiff.removedBlocked.length > 0) {
        invalidateDirectionCache();
        if (activeDirectionGroupId) reloadDir = true;
      } else {
        if (feedbackDiff.addedHidden.length > 0) pruneHiddenVideosInPlace(feedbackDiff.addedHidden);
        if (feedbackDiff.addedBlocked.length > 0) pruneBlockedChannelsInPlace(feedbackDiff.addedBlocked);
      }
    }

    if (reloadDir) reloadActiveDirectionStage();
    if (reloadWs && activeWorkspaceId) loadWorkspaceFeed(activeWorkspaceId);
  });

  const domObserver = new MutationObserver((records) => {
    for (const r of records) {
      if (isOwnNode(r.target)) continue;
      if (r.type === "attributes" && r.attributeName === "hidden" && r.target?.hidden === true && (r.target.hasAttribute("data-ytt-hidden-by-workspace") || r.target.hasAttribute("data-ytt-hidden-by-direction"))) continue;
      scheduleReconcile();
      return;
    }
  });

  const htmlObserver = new MutationObserver(() => {
    if (directionStageEl) syncGridColumns(directionStageEl.querySelector(".ytt-video-grid"));
    if (wsRootEl) syncGridColumns(wsRootEl.querySelector(".ytt-video-grid"));
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let relevant = false;
    if ("blockWords" in changes) {
      const next = changes.blockWords.newValue || [];
      blockWordTests = compileBlockWords(next);
      blockWordsSig = JSON.stringify(next);
      relevant = true;
    }
    if ("hideShorts" in changes) {
      hideShortsSetting = Boolean(changes.hideShorts.newValue);
      relevant = true;
    }
    if ("hideLists" in changes) {
      hideListsSetting = Boolean(changes.hideLists.newValue);
      relevant = true;
    }
    if (!relevant) return;
    invalidateDirectionCache();
    if (activeDirectionGroupId) { reloadActiveDirectionStage(); return; }
    scheduleReconcile();
  });

  YTTGroups.subscribe((next) => {
    state = next;
    stateLoaded = true;
    const activeDirectionChanged = invalidateChangedDirectionSessions();
    if (activeDirectionChanged) { reloadActiveDirectionStage(); return; }
    scheduleReconcile();
  });

  globalThis.YTTGroupsView = {
    openWorkspace,
    closeWorkspace,
    getActiveWorkspaceId: () => activeWorkspaceId,
    getActiveDirectionGroupId: () => activeDirectionGroupId,
    invalidateDirectionCache,
  };

  const boot = () => {
    if (document.body) domObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    htmlObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-ytt-card-width", "data-ytt-max-columns"] });
    YTTGroups.load().then((loaded) => { state = loaded; stateLoaded = true; invalidateChangedDirectionSessions(); reconcile(); });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
