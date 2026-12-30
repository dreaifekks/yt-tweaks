// Cohesive Isolated-World module for Home group feed controls, watched-video filtering,
// card feedback actions, and shared Advanced panel UI (exposes globalThis.YTTFeedControls).
// Persists strictly in chrome.storage.local under "yttFeedSettings" and "yttFeedFeedback"
// (never touches YTT_DEFAULTS).
(() => {
  if (globalThis.YTTFeedControls) return;

  const SETTINGS_KEY = "yttFeedSettings";
  const FEEDBACK_KEY = "yttFeedFeedback";
  const MAX_HIDDEN_VIDEOS = 2000;

  // Live-verified YouTube /search sp parameter table (Dec 2026).
  const SEARCH_SP = Object.freeze({
    relevance: Object.freeze({ all: "", week: "EgIIAw==", month: "EgIIBA==", year: "EgIIBQ==" }),
    views: Object.freeze({ all: "CAM=", week: "CAMSAggD", month: "CAMSAggE", year: "CAMSAggF" }),
  });

  const SORT_OPTIONS = [
    { value: "relevance", label: "相关性" },
    { value: "views", label: "按播放量" },
  ];

  const TIME_OPTIONS = [
    { value: "all", label: "不限时间" },
    { value: "week", label: "本周" },
    { value: "month", label: "本月" },
    { value: "year", label: "今年" },
  ];

  const WATCHED_OPTIONS = [
    { value: "hide_85", label: "仅隐藏看完 (≥85%)" },
    { value: "hide_any", label: "隐藏所有看过 (>0%)" },
    { value: "show_all", label: "全部显示" },
  ];

  const DEFAULT_SETTINGS = Object.freeze({
    streamA: Object.freeze({ sort: "relevance", time: "month" }),
    streamB: Object.freeze({ sort: "views", time: "month" }),
    ratioA: 50,
    altViews: true,
    minViews: 0,
    maxViews: 0,
    watchedRule: "hide_85",
  });

  const VALID_SORTS = new Set(["relevance", "views"]);
  const VALID_TIMES = new Set(["all", "week", "month", "year"]);
  const VALID_WATCHED = new Set(["hide_85", "hide_any", "show_all"]);

  const { el, stopTypingKeys } = globalThis.YTTUi;

  // ---- Parsing, sanitization & predicates -----------------------------------------------

  // Parse YouTube stat strings like "367次观看", "8.1万次观看", "1.2K views", "100,279 views".
  const parseViewCount = (text) => {
    const m = /(\d+(?:\.\d+)?)(万|萬|億|亿|[KkMmBb])?/.exec(String(text || "").replace(/[,，\s]/g, ""));
    if (!m) return 0;
    const mult = { 万: 1e4, 萬: 1e4, 億: 1e8, 亿: 1e8, k: 1e3, m: 1e6, b: 1e9 }[(m[2] || "").toLowerCase()] || 1;
    return Number(m[1]) * mult;
  };

  // Parse user-entered view bounds: "", "0", "1000", "5万", "5w", "1.5k", "2m".
  // Returns integer >= 0, or null if input is invalid non-empty text.
  const parseViewInput = (raw) => {
    const clean = String(raw ?? "").trim().replace(/[,，\s]/g, "");
    if (!clean || clean === "0" || clean === "不限") return 0;
    const m = /^(\d+(?:\.\d+)?)(万|萬|w|W|億|亿|k|K|m|M|b|B)?$/.exec(clean);
    if (!m) return null;
    const mult = { 万: 1e4, 萬: 1e4, w: 1e4, 億: 1e8, 亿: 1e8, k: 1e3, m: 1e6, b: 1e9 }[(m[2] || "").toLowerCase()] || 1;
    const val = Math.round(Number(m[1]) * mult);
    return Number.isFinite(val) && val >= 0 ? val : null;
  };

  const formatViewBound = (num) => {
    const n = Math.max(0, Math.round(Number(num) || 0));
    if (n <= 0) return "";
    if (n >= 1e4 && n % 1e3 === 0) {
      const wan = n / 1e4;
      return `${Number.isInteger(wan) ? wan : wan.toFixed(1).replace(/\.0$/, "")}万`;
    }
    return String(n);
  };

  const sanitizeStream = (raw, fallback) => ({
    sort: VALID_SORTS.has(raw?.sort) ? raw.sort : fallback.sort,
    time: VALID_TIMES.has(raw?.time) ? raw.time : fallback.time,
  });

  const sanitizeSettings = (raw) => {
    const src = raw && typeof raw === "object" ? raw : {};
    const ratioNum = Number(src.ratioA);
    const ratioA = Number.isFinite(ratioNum) ? Math.max(0, Math.min(100, Math.round(ratioNum))) : DEFAULT_SETTINGS.ratioA;
    const minNum = Number(src.minViews);
    const maxNum = Number(src.maxViews);
    return {
      streamA: sanitizeStream(src.streamA, DEFAULT_SETTINGS.streamA),
      streamB: sanitizeStream(src.streamB, DEFAULT_SETTINGS.streamB),
      ratioA,
      altViews: typeof src.altViews === "boolean" ? src.altViews : DEFAULT_SETTINGS.altViews,
      minViews: Number.isFinite(minNum) && minNum > 0 ? Math.round(minNum) : 0,
      maxViews: Number.isFinite(maxNum) && maxNum > 0 ? Math.round(maxNum) : 0,
      watchedRule: VALID_WATCHED.has(src.watchedRule) ? src.watchedRule : DEFAULT_SETTINGS.watchedRule,
    };
  };

  const cloneSettings = (s) => ({
    streamA: { ...s.streamA },
    streamB: { ...s.streamB },
    ratioA: s.ratioA,
    altViews: s.altViews,
    minViews: s.minViews,
    maxViews: s.maxViews,
    watchedRule: s.watchedRule,
  });

  const normalizeChannelKeySafe = (raw) => {
    if (typeof globalThis.YTTGroups?.normalizeChannelKey === "function") {
      return globalThis.YTTGroups.normalizeChannelKey(raw || "");
    }
    return typeof raw === "string" ? raw.trim() : "";
  };

  const normalizeBlockedChannel = (raw) => {
    if (!raw || typeof raw !== "object") return null;
    const handle = normalizeChannelKeySafe(raw.handle || raw.channelHandle || "");
    const channelId = normalizeChannelKeySafe(raw.channelId || "");
    const rawKey = normalizeChannelKeySafe(raw.key || raw.channelKey || "");
    const key =
      (handle.startsWith("/@") ? handle : "") ||
      (channelId.startsWith("/channel/") ? channelId : "") ||
      rawKey;
    if (!key) return null;
    const name = String(raw.name || raw.channelName || "").replace(/\s+/g, " ").trim() || key.replace(/^\/(?:channel\/|c\/|user\/)?/, "");
    return {
      key,
      handle: handle.startsWith("/@") ? handle : key.startsWith("/@") ? key : "",
      channelId: channelId.startsWith("/channel/") ? channelId : key.startsWith("/channel/") ? key : "",
      name,
    };
  };

  const channelAliases = (ch) => {
    const keys = [];
    for (const k of [ch?.key, ch?.handle, ch?.channelHandle, ch?.channelId]) {
      if (k && !keys.includes(k)) keys.push(k);
    }
    return keys;
  };

  const sanitizeFeedback = (raw) => {
    const src = raw && typeof raw === "object" ? raw : {};
    const hiddenSeen = new Set();
    const hiddenVideos = [];
    for (const id of Array.isArray(src.hiddenVideos) ? src.hiddenVideos : []) {
      const clean = typeof id === "string" ? id.trim() : "";
      if (!clean || hiddenSeen.has(clean)) continue;
      hiddenSeen.add(clean);
      hiddenVideos.push(clean);
    }
    const cappedHidden = hiddenVideos.length > MAX_HIDDEN_VIDEOS ? hiddenVideos.slice(-MAX_HIDDEN_VIDEOS) : hiddenVideos;

    const blockedChannels = [];
    const aliasIndex = new Map();
    for (const entry of Array.isArray(src.blockedChannels) ? src.blockedChannels : []) {
      const norm = normalizeBlockedChannel(entry);
      if (!norm) continue;
      let existing = null;
      for (const k of channelAliases(norm)) {
        if (aliasIndex.has(k)) { existing = aliasIndex.get(k); break; }
      }
      if (!existing) {
        blockedChannels.push(norm);
        existing = norm;
      } else {
        if (!existing.handle && norm.handle) existing.handle = norm.handle;
        if (!existing.channelId && norm.channelId) existing.channelId = norm.channelId;
        if (!existing.name && norm.name) existing.name = norm.name;
      }
      for (const k of channelAliases(existing)) aliasIndex.set(k, existing);
    }
    return { hiddenVideos: cappedHidden, blockedChannels };
  };

  const cloneFeedback = (fb) => ({
    hiddenVideos: [...fb.hiddenVideos],
    blockedChannels: fb.blockedChannels.map((c) => ({ ...c })),
  });

  const buildBlockedKeySet = (fb) => {
    const set = new Set();
    for (const ch of fb.blockedChannels) {
      for (const k of channelAliases(ch)) set.add(k);
    }
    return set;
  };

  const getSearchParams = (sort, time) => {
    const table = SEARCH_SP[VALID_SORTS.has(sort) ? sort : "relevance"];
    return table[VALID_TIMES.has(time) ? time : "month"];
  };

  // ---- State & persistence --------------------------------------------------------------

  let settings = sanitizeSettings(null);
  let settingsSig = JSON.stringify(settings);
  let feedback = sanitizeFeedback(null);
  let hiddenVideoSet = new Set();
  let blockedKeySet = new Set();
  let writeQueue = Promise.resolve();

  const listeners = new Set();
  const mountedPanels = new Set();

  const rebuildFeedbackIndexes = () => {
    hiddenVideoSet = new Set(feedback.hiddenVideos);
    blockedKeySet = buildBlockedKeySet(feedback);
  };

  const diffFeedback = (prev, next) => {
    const prevHidden = new Set(prev.hiddenVideos);
    const nextHidden = new Set(next.hiddenVideos);
    const addedHidden = next.hiddenVideos.filter((id) => !prevHidden.has(id));
    let removedHidden = prev.hiddenVideos.filter((id) => !nextHidden.has(id));
    // Dropping oldest prefix IDs when already at MAX_HIDDEN_VIDEOS is FIFO eviction, not a user unhide/clear.
    if (
      prev.hiddenVideos.length >= MAX_HIDDEN_VIDEOS &&
      next.hiddenVideos.length >= MAX_HIDDEN_VIDEOS &&
      addedHidden.length > 0 &&
      removedHidden.length > 0 &&
      removedHidden.length <= addedHidden.length
    ) {
      const evictedPrefix = new Set(prev.hiddenVideos.slice(0, addedHidden.length));
      if (removedHidden.every((id) => evictedPrefix.has(id))) removedHidden = [];
    }

    const prevBlockedSet = buildBlockedKeySet(prev);
    const nextBlockedSet = buildBlockedKeySet(next);
    const addedBlocked = next.blockedChannels.filter((ch) => !channelAliases(ch).some((k) => prevBlockedSet.has(k)));
    const removedBlocked = prev.blockedChannels.filter((ch) => !channelAliases(ch).some((k) => nextBlockedSet.has(k)));

    return { addedHidden, removedHidden, addedBlocked, removedBlocked };
  };

  const hasFeedbackDiff = (d) =>
    d.addedHidden.length > 0 || d.removedHidden.length > 0 || d.addedBlocked.length > 0 || d.removedBlocked.length > 0;

  const syncAllMountedPanels = () => {
    for (const panel of [...mountedPanels]) {
      if (!panel.root.isConnected) {
        mountedPanels.delete(panel);
        continue;
      }
      panel.sync();
    }
  };

  const applyStateUpdate = (nextSettingsRaw, nextFeedbackRaw, { emit = true } = {}) => {
    const nextSettings = nextSettingsRaw !== undefined ? sanitizeSettings(nextSettingsRaw) : settings;
    const nextSig = JSON.stringify(nextSettings);
    const settingsChanged = nextSig !== settingsSig;

    const prevFeedback = feedback;
    const nextFeedback = nextFeedbackRaw !== undefined ? sanitizeFeedback(nextFeedbackRaw) : feedback;
    const fbDiff = diffFeedback(prevFeedback, nextFeedback);
    const feedbackChanged = hasFeedbackDiff(fbDiff);

    if (!settingsChanged && !feedbackChanged) return { settingsChanged: false, feedbackChanged: false };
    if (settingsChanged) {
      settings = nextSettings;
      settingsSig = nextSig;
    }
    if (feedbackChanged) {
      feedback = nextFeedback;
      rebuildFeedbackIndexes();
    }

    syncAllMountedPanels();
    if (!emit) return { settingsChanged, feedbackChanged };
    const payload = {
      settingsChanged,
      settings: cloneSettings(settings),
      feedbackDiff: feedbackChanged ? fbDiff : null,
      feedback: cloneFeedback(feedback),
    };
    for (const fn of listeners) {
      try { fn(payload); } catch { /* ignore listener errors */ }
    }
    return { settingsChanged, feedbackChanged };
  };

  const pendingEchoes = { [SETTINGS_KEY]: [], [FEEDBACK_KEY]: [] };

  const trackEcho = (key, sig) => {
    const entry = { sig, timer: 0 };
    pendingEchoes[key].push(entry);
    return entry;
  };

  const consumeEcho = (key, sig) => {
    const list = pendingEchoes[key];
    const idx = list.findIndex((e) => e.sig === sig);
    if (idx === -1) return false;
    for (const dropped of list.splice(0, idx + 1)) clearTimeout(dropped.timer);
    return true;
  };

  const releaseEcho = (key, entry, immediate = false) => {
    const drop = () => {
      const idx = pendingEchoes[key].indexOf(entry);
      if (idx !== -1) pendingEchoes[key].splice(idx, 1);
    };
    if (immediate) {
      clearTimeout(entry.timer);
      drop();
    } else {
      entry.timer = setTimeout(drop, 2000);
    }
  };

  const persistState = {
    [SETTINGS_KEY]: { dirty: false, running: false, snapshot: () => cloneSettings(settings) },
    [FEEDBACK_KEY]: { dirty: false, running: false, snapshot: () => cloneFeedback(feedback) },
  };

  const flushKey = (key) => {
    const st = persistState[key];
    st.dirty = true;
    if (st.running) return writeQueue;
    st.running = true;
    writeQueue = writeQueue.then(async () => {
      try {
        while (st.dirty) {
          st.dirty = false;
          const snap = st.snapshot();
          const echo = trackEcho(key, JSON.stringify(snap));
          try {
            await chrome.storage.local.set({ [key]: snap });
            releaseEcho(key, echo, false);
          } catch {
            releaseEcho(key, echo, true);
          }
        }
      } finally {
        st.running = false;
      }
    });
    return writeQueue;
  };

  const ready = chrome.storage.local.get([SETTINGS_KEY, FEEDBACK_KEY]).then((data) => {
    applyStateUpdate(data?.[SETTINGS_KEY] ?? null, data?.[FEEDBACK_KEY] ?? null, { emit: false });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let nextS;
    let nextF;
    if (SETTINGS_KEY in changes) {
      const sanitized = sanitizeSettings(changes[SETTINGS_KEY].newValue ?? null);
      if (!consumeEcho(SETTINGS_KEY, JSON.stringify(sanitized))) nextS = sanitized;
    }
    if (FEEDBACK_KEY in changes) {
      const sanitized = sanitizeFeedback(changes[FEEDBACK_KEY].newValue ?? null);
      if (!consumeEcho(FEEDBACK_KEY, JSON.stringify(sanitized))) nextF = sanitized;
    }
    if (nextS !== undefined || nextF !== undefined) {
      applyStateUpdate(nextS, nextF, { emit: true });
    }
  });

  const updateSettings = (patch) => {
    const next = sanitizeSettings({
      ...settings,
      ...patch,
      streamA: patch?.streamA ? { ...settings.streamA, ...patch.streamA } : settings.streamA,
      streamB: patch?.streamB ? { ...settings.streamB, ...patch.streamB } : settings.streamB,
    });
    const { settingsChanged } = applyStateUpdate(next, undefined, { emit: true });
    return settingsChanged ? flushKey(SETTINGS_KEY) : Promise.resolve();
  };

  const resetSettings = () => {
    const next = sanitizeSettings(DEFAULT_SETTINGS);
    const { settingsChanged } = applyStateUpdate(next, undefined, { emit: true });
    return settingsChanged ? flushKey(SETTINGS_KEY) : Promise.resolve();
  };

  const hideVideo = (videoId) => {
    const id = String(videoId || "").trim();
    if (!id || hiddenVideoSet.has(id)) return Promise.resolve();
    const nextFb = sanitizeFeedback({ ...feedback, hiddenVideos: [...feedback.hiddenVideos, id] });
    const { feedbackChanged } = applyStateUpdate(undefined, nextFb, { emit: true });
    return feedbackChanged ? flushKey(FEEDBACK_KEY) : Promise.resolve();
  };

  const clearHiddenVideos = () => {
    if (feedback.hiddenVideos.length === 0) return Promise.resolve();
    const nextFb = sanitizeFeedback({ ...feedback, hiddenVideos: [] });
    const { feedbackChanged } = applyStateUpdate(undefined, nextFb, { emit: true });
    return feedbackChanged ? flushKey(FEEDBACK_KEY) : Promise.resolve();
  };

  const blockChannel = (channelInfo) => {
    const norm = normalizeBlockedChannel(channelInfo);
    if (!norm) return Promise.resolve();
    const nextFb = sanitizeFeedback({ ...feedback, blockedChannels: [...feedback.blockedChannels, norm] });
    const { feedbackChanged } = applyStateUpdate(undefined, nextFb, { emit: true });
    return feedbackChanged ? flushKey(FEEDBACK_KEY) : Promise.resolve();
  };

  const unblockChannel = (channelKey) => {
    const normKey = normalizeChannelKeySafe(channelKey);
    if (!normKey) return Promise.resolve();
    const nextBlocked = feedback.blockedChannels.filter((ch) => !channelAliases(ch).includes(normKey));
    const nextFb = sanitizeFeedback({ ...feedback, blockedChannels: nextBlocked });
    const { feedbackChanged } = applyStateUpdate(undefined, nextFb, { emit: true });
    return feedbackChanged ? flushKey(FEEDBACK_KEY) : Promise.resolve();
  };

  // ---- Filtering predicates -------------------------------------------------------------

  const shouldHideByWatched = (video, s = settings) => {
    const pct = Number(video?.watchedPercent) || 0;
    if (pct <= 0) return false;
    if (s.watchedRule === "hide_85") return pct >= 85;
    if (s.watchedRule === "hide_any") return pct > 0;
    return false;
  };

  const isVideoHidden = (videoOrId, fb = feedback) => {
    const id = typeof videoOrId === "string" ? videoOrId : videoOrId?.videoId;
    if (!id) return false;
    if (fb === feedback) return hiddenVideoSet.has(id);
    return fb.hiddenVideos.includes(id);
  };

  const isChannelBlocked = (video, fb = feedback) => {
    // Strictly applies to non-member explore videos (!isMember).
    if (!video || video.isMember) return false;
    const set = fb === feedback ? blockedKeySet : buildBlockedKeySet(fb);
    if (set.size === 0) return false;
    for (const k of [video.channelKey, video.channelHandle, video.channelId]) {
      if (k && set.has(k)) return true;
    }
    return false;
  };

  const passesViewBounds = (video, s = settings) => {
    // Strictly applies to non-member explore videos (!isMember).
    if (!video || video.isMember) return true;
    if (!s.minViews && !s.maxViews) return true;
    const vc = typeof video.viewCount === "number" ? video.viewCount : parseViewCount(video.viewsText);
    if (s.minViews > 0 && vc < s.minViews) return false;
    if (s.maxViews > 0 && vc > s.maxViews) return false;
    return true;
  };

  // ---- Non-blocking toast ---------------------------------------------------------------

  let toastEl = null;
  let toastTimer = 0;

  const showToast = (message) => {
    const text = String(message || "").trim();
    if (!text) return;
    if (!toastEl || !toastEl.isConnected) {
      toastEl = el("div", { className: "ytt-feed-toast", role: "status", "aria-live": "polite" });
      (document.querySelector("ytd-app") || document.body).append(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add("ytt-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl?.classList.remove("ytt-show");
    }, 2600);
  };

  // ---- Shared Advanced Panel UI ---------------------------------------------------------

  const makeSelect = (settingAttr, options, onChange) =>
    el(
      "select",
      { className: "ytt-adv-select", dataset: { yttSetting: settingAttr }, onChange },
      ...options.map((o) => el("option", { value: o.value, textContent: o.label })),
    );

  const createAdvancedPanel = () => {
    const sortA = makeSelect("streamA.sort", SORT_OPTIONS, () => updateSettings({ streamA: { sort: sortA.value } }));
    const timeA = makeSelect("streamA.time", TIME_OPTIONS, () => updateSettings({ streamA: { time: timeA.value } }));
    const sortB = makeSelect("streamB.sort", SORT_OPTIONS, () => updateSettings({ streamB: { sort: sortB.value } }));
    const timeB = makeSelect("streamB.time", TIME_OPTIONS, () => updateSettings({ streamB: { time: timeB.value } }));

    const ratioLabel = el("span", { className: "ytt-adv-ratio-label" });
    const updateRatioLabel = (val) => {
      const a = Math.max(0, Math.min(100, Number(val) || 0));
      ratioLabel.textContent = `A ${a}% / B ${100 - a}%`;
    };
    const ratioInput = el("input", {
      type: "range",
      className: "ytt-adv-range",
      min: "0",
      max: "100",
      step: "10",
      dataset: { yttSetting: "ratioA" },
      "aria-label": "A/B 两路比例",
      onInput: () => updateRatioLabel(ratioInput.value),
      onChange: () => updateSettings({ ratioA: Number(ratioInput.value) }),
    });
    stopTypingKeys(ratioInput);

    const altViewsInput = el("input", {
      type: "checkbox",
      dataset: { yttSetting: "altViews" },
      onChange: () => updateSettings({ altViews: altViewsInput.checked }),
    });

    const makeViewInput = (field, placeholder, ariaLabel) => {
      const inp = el("input", {
        type: "text",
        className: "ytt-adv-input",
        placeholder,
        "aria-label": ariaLabel,
        dataset: { yttSetting: field },
      });
      stopTypingKeys(inp);
      const commit = () => {
        const parsed = parseViewInput(inp.value);
        if (parsed === null) {
          inp.value = formatViewBound(settings[field]);
          return;
        }
        inp.value = formatViewBound(parsed);
        if (parsed !== settings[field]) updateSettings({ [field]: parsed });
      };
      inp.addEventListener("change", commit);
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          inp.blur();
        }
      });
      return inp;
    };

    const minViewsInput = makeViewInput("minViews", "最低 (如 1000 / 5万)", "探索流最低播放量");
    const maxViewsInput = makeViewInput("maxViews", "最高 (不限)", "探索流最高播放量");

    const watchedSelect = makeSelect("watchedRule", WATCHED_OPTIONS, () => updateSettings({ watchedRule: watchedSelect.value }));

    const resetBtn = el("button", {
      type: "button",
      className: "ytt-adv-btn",
      dataset: { yttAdvAction: "reset-defaults" },
      textContent: "恢复默认",
      onClick: () => {
        resetSettings();
        showToast("已恢复默认推荐流参数");
      },
    });

    const feedbackRow = el("div", { className: "ytt-adv-feedback-row" });

    const root = el(
      "div",
      { className: "ytt-adv-panel" },
      el(
        "div",
        { className: "ytt-adv-row" },
        el(
          "div",
          { className: "ytt-adv-field" },
          el("span", { className: "ytt-adv-label", textContent: "A 路" }),
          sortA,
          timeA,
        ),
        el(
          "div",
          { className: "ytt-adv-field" },
          el("span", { className: "ytt-adv-label", textContent: "B 路" }),
          sortB,
          timeB,
        ),
        el(
          "div",
          { className: "ytt-adv-field ytt-adv-field-ratio" },
          el("span", { className: "ytt-adv-label", textContent: "比例" }),
          ratioInput,
          ratioLabel,
        ),
      ),
      el(
        "div",
        { className: "ytt-adv-row" },
        el("label", { className: "ytt-adv-check" }, altViewsInput, el("span", { textContent: "高低播放交替" })),
        el(
          "div",
          { className: "ytt-adv-field" },
          el("span", { className: "ytt-adv-label", textContent: "探索播放量" }),
          minViewsInput,
          el("span", { className: "ytt-adv-sep", textContent: "–" }),
          maxViewsInput,
        ),
        el(
          "div",
          { className: "ytt-adv-field" },
          el("span", { className: "ytt-adv-label", textContent: "已看过滤" }),
          watchedSelect,
        ),
        resetBtn,
      ),
      feedbackRow,
    );

    const sync = () => {
      sortA.value = settings.streamA.sort;
      timeA.value = settings.streamA.time;
      sortB.value = settings.streamB.sort;
      timeB.value = settings.streamB.time;
      if (document.activeElement !== ratioInput) {
        ratioInput.value = String(settings.ratioA);
        updateRatioLabel(settings.ratioA);
      }
      altViewsInput.checked = settings.altViews;
      if (document.activeElement !== minViewsInput) minViewsInput.value = formatViewBound(settings.minViews);
      if (document.activeElement !== maxViewsInput) maxViewsInput.value = formatViewBound(settings.maxViews);
      watchedSelect.value = settings.watchedRule;

      const hasBlocked = feedback.blockedChannels.length > 0;
      const hasHidden = feedback.hiddenVideos.length > 0;
      feedbackRow.hidden = !hasBlocked && !hasHidden;
      if (!hasBlocked && !hasHidden) {
        feedbackRow.replaceChildren();
        return;
      }

      const nodes = [];
      if (hasBlocked) {
        nodes.push(
          el(
            "div",
            { className: "ytt-blocked-ch-list" },
            el("span", { className: "ytt-adv-label", textContent: "已屏蔽探索频道" }),
            ...feedback.blockedChannels.map((ch) =>
              el(
                "span",
                { className: "ytt-blocked-ch-pill", dataset: { channelKey: ch.key } },
                el("span", { className: "ytt-blocked-ch-name", textContent: ch.name }),
                el("button", {
                  type: "button",
                  className: "ytt-blocked-ch-remove",
                  title: "取消屏蔽此频道",
                  "aria-label": `取消屏蔽 ${ch.name}`,
                  textContent: "×",
                  onClick: () => {
                    unblockChannel(ch.key);
                    showToast(`已取消屏蔽：${ch.name}`);
                  },
                }),
              ),
            ),
          ),
        );
      }
      if (hasHidden) {
        nodes.push(
          el("button", {
            type: "button",
            className: "ytt-adv-btn ytt-adv-clear-hidden",
            dataset: { yttAdvAction: "clear-hidden" },
            textContent: `清空已隐藏视频 (${feedback.hiddenVideos.length})`,
            onClick: () => {
              clearHiddenVideos();
              showToast("已清空隐藏视频记录");
            },
          }),
        );
      }
      feedbackRow.replaceChildren(...nodes);
    };

    sync();
    mountedPanels.add({ root, sync });
    return root;
  };

  // ---- Singleton Card ⋮ Feedback Menu ---------------------------------------------------

  let openMenuState = null; // { anchorBtn, menuEl }

  const closeCardMenu = () => {
    if (!openMenuState) return;
    openMenuState.anchorBtn?.setAttribute("aria-expanded", "false");
    openMenuState.menuEl?.remove();
    openMenuState = null;
  };

  const positionCardMenu = (menuEl, anchorBtn) => {
    const rect = anchorBtn.getBoundingClientRect();
    const mw = menuEl.offsetWidth || 184;
    const mh = menuEl.offsetHeight || 120;
    let left = rect.right - mw;
    if (left < 8) left = Math.min(rect.left, window.innerWidth - mw - 8);
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    let top = rect.bottom + 4;
    if (top + mh > window.innerHeight - 8 && rect.top - mh - 4 >= 8) top = rect.top - mh - 4;
    else if (top + mh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mh - 8);
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  };

  const openCardMenu = (anchorBtn, video, handlers = {}) => {
    if (openMenuState?.anchorBtn === anchorBtn) {
      closeCardMenu();
      return;
    }
    closeCardMenu();

    const items = [
      el("button", {
        type: "button",
        role: "menuitem",
        className: "ytt-card-menu-item",
        dataset: { yttCardAction: "watch-later" },
        textContent: "保存到「稍后观看」",
        onClick: (e) => {
          e.stopPropagation();
          closeCardMenu();
          handlers.onWatchLater?.(video);
        },
      }),
      el("button", {
        type: "button",
        role: "menuitem",
        className: "ytt-card-menu-item",
        dataset: { yttCardAction: "not-interested" },
        textContent: "不感兴趣",
        onClick: (e) => {
          e.stopPropagation();
          closeCardMenu();
          handlers.onNotInterested?.(video);
        },
      }),
    ];

    const hasChannelIdentity = Boolean(video.channelKey || video.channelHandle || video.channelId);
    if (!video.isMember && hasChannelIdentity) {
      items.push(
        el("button", {
          type: "button",
          role: "menuitem",
          className: "ytt-card-menu-item",
          dataset: { yttCardAction: "block-channel" },
          textContent: "不推荐此频道",
          onClick: (e) => {
            e.stopPropagation();
            closeCardMenu();
            handlers.onBlockChannel?.(video);
          },
        }),
      );
    }

    const menuEl = el("div", { className: "ytt-card-menu", role: "menu", dataset: { videoId: video.videoId } }, ...items);
    menuEl.addEventListener("click", (e) => e.stopPropagation());
    (document.querySelector("ytd-app") || document.body).append(menuEl);
    anchorBtn.setAttribute("aria-expanded", "true");
    openMenuState = { anchorBtn, menuEl };
    positionCardMenu(menuEl, anchorBtn);
  };

  const createCardMenuButton = (video, handlers) => {
    const btn = el("button", {
      type: "button",
      className: "ytt-card-menu-btn",
      title: "更多操作",
      "aria-label": "更多操作",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      textContent: "⋮",
      onClick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        openCardMenu(btn, video, handlers);
      },
    });
    return btn;
  };

  document.addEventListener("click", (e) => {
    if (!openMenuState) return;
    if (openMenuState.menuEl.contains(e.target) || openMenuState.anchorBtn.contains(e.target)) return;
    closeCardMenu();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !openMenuState) return;
    e.stopPropagation();
    const anchor = openMenuState.anchorBtn;
    closeCardMenu();
    if (anchor?.isConnected) anchor.focus();
  });

  window.addEventListener("resize", () => {
    if (!openMenuState) return;
    if (!openMenuState.anchorBtn?.isConnected) { closeCardMenu(); return; }
    positionCardMenu(openMenuState.menuEl, openMenuState.anchorBtn);
  });

  window.addEventListener("yt-navigate-start", closeCardMenu);

  // ---- Public API -----------------------------------------------------------------------

  globalThis.YTTFeedControls = {
    ready,
    getSettings: () => cloneSettings(settings),
    getSettingsSig: () => settingsSig,
    getSearchParams,
    parseViewCount,
    shouldHideByWatched,
    isVideoHidden,
    isChannelBlocked,
    passesViewBounds,
    hideVideo,
    blockChannel,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    createAdvancedPanel,
    createCardMenuButton,
    closeCardMenu,
    showToast,
  };
})();
