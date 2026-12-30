// Shared storage and sync layer for two-level YouTube channel groups.
// Runs in both the extension content script (isolated world) and the popup.
// Primary copy lives in chrome.storage.local; mirrored to chrome.storage.sync in compact
// UTF-8-bounded shards, with optional two-way sync to a user-bound local JSON file.
(() => {
  const LOCAL_KEY = "yttGroups";
  const SYNC_ERROR_KEY = "yttSyncError";
  const SYNC_META_KEY = "ytt_g_meta";
  const SYNC_CHUNK_PREFIX = "ytt_g_";
  const CHUNK_KEY_RE = /^ytt_g_\d+$/;
  const MAX_ITEM_BYTES = 7500; // strictly under Chrome's 8192 QUOTA_BYTES_PER_ITEM
  const AVATAR_STRIP_BYTES = 72000; // leave headroom under 102,400 total sync quota
  const MAX_TOMBSTONES = 300;
  const IDB_NAME = "ytt-sync-db";
  const IDB_STORE = "handles";
  const IDB_KEY = "groupsFile";
  const TABS_RE = /(?:\/(?:videos|shorts|streams|playlists|community|featured|about|releases|podcasts))+$/i;
  const ALLOWED_IMPORT_KEYS = new Set(["version", "updatedAt", "groups", "channels", "tombstones"]);
  const ALLOWED_GROUP_KEYS = new Set(["id", "name", "order", "collapsed", "updatedAt", "subgroups", "keywords"]);
  const ALLOWED_SUBGROUP_KEYS = new Set(["id", "name", "order", "updatedAt", "keywords"]);
  const ALLOWED_CHANNEL_KEYS = new Set(["key", "name", "avatar", "handle", "channelId", "memberships", "updatedAt"]);

  const ASCII_ALNUM_RE = /^[A-Za-z0-9]+$/;
  const TOPIC_TOKEN_RE = /[A-Za-z0-9]+|[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]+|[\p{L}\p{N}]+/gu;
  const SHORT_EN_STOPWORDS = new Set([
    "it", "is", "in", "on", "at", "to", "or", "an", "as", "be", "by", "do", "go", "if",
    "me", "my", "no", "of", "so", "up", "us", "we", "all", "and", "are", "but", "can",
    "for", "get", "has", "how", "its", "new", "not", "now", "one", "our", "out", "see",
    "the", "too", "try", "two", "use", "was", "way", "who", "why", "you",
  ]);
  const GROUP_NAME_STOPWORDS = new Set(["with", "from", "that", "this", "about", "into", "over"]);
  const CHANNEL_NOISE_WORDS = new Set([
    "official", "channel", "channels", "ch", "tv", "games", "game", "gaming",
    "studio", "studios", "live", "music", "video", "videos", "clip", "clips",
    "vlog", "vlogs", "media", "network", "world", "daily", "club", "hub",
    "lab", "labs", "show", "plus", "pro", "hd", "hq", "with", "from", "your",
    "best", "top", "real", "true", "公式", "チャンネル", "サブ", "切り抜き",
    "官方", "频道", "官方频道", "视频", "工作室", "直播",
  ]);
  const TOPIC_DOMAIN_RULES = [
    {
      re: /(?<![A-Za-z0-9])(?:gal|galchan|galclub|vn|galgame)(?![A-Za-z0-9])/i,
      terms: ["galgame", "美少女ゲーム", "ノベルゲーム", "ビジュアルノベル", "エロゲ", "visual novel", "adv"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:vtubers?|vup)(?![A-Za-z0-9])/i,
      terms: ["vtuber", "バーチャル", "切り抜き", "歌枠", "配信", "hololive", "nijisanji", "ぶいすぽ"],
    },
    {
      re: /(?<![A-Za-z0-9])mmd(?![A-Za-z0-9])/i,
      terms: ["mmd", "mikumikudance", "3dcg"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:it|dev|code)(?![A-Za-z0-9])/i,
      terms: ["programming", "coding", "developer", "software", "llm", "rust", "typescript", "linux", "编程", "开发", "架构"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:crypto|web3)(?![A-Za-z0-9])/i,
      terms: ["crypto", "web3", "defi", "bitcoin", "btc", "ethereum", "eth", "solana", "区块链", "加密"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:econom(?:y|i[a-z]*)|finance|financial)(?![A-Za-z0-9])/i,
      terms: ["财经", "经济", "宏观", "美股", "日股", "汇率", "投资", "economy", "finance", "market"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:immigration|immigrat[a-z]*)(?![A-Za-z0-9])/i,
      terms: ["移民", "签证", "永住", "高度人才", "海外生活", "visa", "immigration"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:jp[-_\s]?live|japan)(?![A-Za-z0-9])/i,
      terms: ["日本", "東京", "秋葉原", "akihabara", "在日", "日本生活"],
    },
    {
      re: /(?<![A-Za-z0-9])languages?(?![A-Za-z0-9])/i,
      terms: ["日语", "英语", "日本語", "english", "pronunciation", "语法", "听力"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:govtalk|information|talk)(?![A-Za-z0-9])/i,
      terms: ["时政", "新闻", "深度", "评论", "解读"],
    },
    {
      re: /(?<![A-Za-z0-9])(?:skills?|tutorials?|craft|diy)(?![A-Za-z0-9])/i,
      terms: ["教程", "技巧", "入门", "实战", "技能", "攻略", "tutorial", "guide", "workflow"],
    },
  ];
  const MAX_CHANNEL_AUX_TERMS = 60;

  const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const normalizeKeywords = (raw) => {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  };

  const encoder = new TextEncoder();
  const utf8Bytes = (str) => encoder.encode(str).length;

  const uid = (prefix) => {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  };

  const writerId = uid("w");

  const safeDecode = (str) => {
    try {
      return decodeURIComponent(str);
    } catch {
      return str;
    }
  };

  const nextTs = (prev = 0) => Math.max(Date.now(), (Number(prev) || 0) + 1);

  const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // 32-bit FNV-1a checksum to detect torn multi-shard reads across sync revisions.
  const payloadHash = (str) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  };

  const RAW_UC_ID_RE = /^UC[A-Za-z0-9_-]{20,}$/;

  const normalizeChannelKey = (input) => {
    if (typeof input !== "string") return "";
    const raw = input.trim();
    if (!raw) return "";

    if (RAW_UC_ID_RE.test(raw)) return `/channel/${raw}`;

    let pathname = raw;
    if (raw.startsWith("@")) {
      pathname = `/${raw}`;
    } else if (/^https?:\/\//i.test(raw) || raw.startsWith("//")) {
      try {
        pathname = new URL(raw.startsWith("//") ? `https:${raw}` : raw).pathname;
      } catch {
        return "";
      }
    }

    pathname = pathname.split(/[?#]/, 1)[0];
    if (!pathname.startsWith("/")) pathname = `/${pathname}`;
    pathname = pathname.replace(/\/+/g, "/").replace(/\/+$/, "");
    pathname = pathname.replace(TABS_RE, "").replace(/\/+$/, "");

    const handleMatch = /^\/@([^/]+)$/.exec(pathname);
    if (handleMatch) {
      const handle = safeDecode(handleMatch[1]).trim().toLowerCase();
      return handle ? `/@${handle}` : "";
    }

    const channelMatch = /^\/channel\/([A-Za-z0-9_-]+)$/.exec(pathname);
    if (channelMatch) return `/channel/${channelMatch[1]}`;

    const customMatch = /^\/(c|user)\/([^/]+)$/i.exec(pathname);
    if (customMatch) {
      const kind = customMatch[1].toLowerCase();
      const slug = safeDecode(customMatch[2]).trim().toLowerCase();
      return slug ? `/${kind}/${slug}` : "";
    }

    return "";
  };

  const normalizeChannelTitle = (name) => {
    if (typeof name !== "string") return "";
    const cleaned = name.normalize("NFC").replace(/\s+/g, " ").trim();
    if (!cleaned || RAW_UC_ID_RE.test(cleaned)) return "";
    return cleaned.toLowerCase();
  };

  const isHandlelessNamedChannel = (ch) => {
    if (!ch || ch.handle || ch.key.startsWith("/@")) return false;
    if (ch.key.startsWith("/channel/") && ch.name === ch.key.slice(9)) return false;
    return Boolean(normalizeChannelTitle(ch.name));
  };

  const emptyState = () => ({
    version: 1,
    updatedAt: 0,
    groups: [],
    channels: {},
    tombstones: {},
  });

  // Prioritize group & subgroup tombstones (non-path IDs) so large channel unassignments cannot evict them.
  const isStructuralTombstone = (k) => !k.startsWith("/");

  const pruneTombstones = (raw) => {
    const valid = Object.entries(raw || {}).filter(([k, v]) => typeof k === "string" && k.length > 0 && Number.isFinite(v) && v > 0);
    const byRecency = (a, b) => b[1] - a[1] || cmpStr(a[0], b[0]);
    const structural = valid.filter(([k]) => isStructuralTombstone(k)).sort(byRecency);
    const rest = valid.filter(([k]) => !isStructuralTombstone(k)).sort(byRecency);
    const out = {};
    for (const [k, v] of [...structural, ...rest].slice(0, MAX_TOMBSTONES)) out[k] = v;
    return out;
  };

  const cleanChannelRecord = (rawKey, ch, defaultTs, validIds) => {
    if (!ch || typeof ch !== "object") return null;
    const key = normalizeChannelKey(ch.key || rawKey);
    if (!key) return null;

    let handle = normalizeChannelKey(ch.handle || "");
    if (!handle.startsWith("/@")) handle = "";
    let channelId = normalizeChannelKey(ch.channelId || "");
    if (!channelId.startsWith("/channel/")) channelId = "";
    if (key.startsWith("/@") && !handle) handle = key;
    if (key.startsWith("/channel/") && !channelId) channelId = key;

    const rawMemberships = Array.isArray(ch.memberships) ? ch.memberships : [];
    const seen = new Set();
    const memberships = [];
    for (const id of rawMemberships) {
      if (typeof id === "string" && validIds.has(id) && !seen.has(id)) {
        seen.add(id);
        memberships.push(id);
      }
    }
    if (memberships.length === 0) return null;

    const name = typeof ch.name === "string" && ch.name.trim() ? ch.name.trim() : key.replace(/^\/(?:channel\/|c\/|user\/)?/, "");
    const avatar = typeof ch.avatar === "string" && ch.avatar.trim() ? ch.avatar.trim() : "";
    const updatedAt = Number.isFinite(ch.updatedAt) && ch.updatedAt > 0 ? ch.updatedAt : defaultTs;

    const rec = { key, name, memberships, updatedAt };
    if (avatar) rec.avatar = avatar;
    if (handle) rec.handle = handle;
    if (channelId) rec.channelId = channelId;
    return rec;
  };

  const normalizeState = (raw, fallbackTs = 0) => {
    if (!raw || typeof raw !== "object") return emptyState();
    const defaultTs = Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : fallbackTs;
    const tombstones = pruneTombstones(raw.tombstones);

    const groupMap = new Map();
    const rawGroups = Array.isArray(raw.groups) ? raw.groups : [];
    for (let i = 0; i < rawGroups.length; i++) {
      const g = rawGroups[i];
      if (!g || typeof g !== "object") continue;
      const name = typeof g.name === "string" ? g.name.trim() : "";
      if (!name) continue;
      const id = typeof g.id === "string" && g.id.trim() ? g.id.trim() : uid("g");
      const updatedAt = Number.isFinite(g.updatedAt) && g.updatedAt > 0 ? g.updatedAt : defaultTs;
      const order = Number.isFinite(g.order) ? g.order : i;
      const collapsed = Boolean(g.collapsed);

      const subMap = new Map();
      const rawSubs = Array.isArray(g.subgroups) ? g.subgroups : [];
      for (let j = 0; j < rawSubs.length; j++) {
        const s = rawSubs[j];
        if (!s || typeof s !== "object") continue;
        const sName = typeof s.name === "string" ? s.name.trim() : "";
        if (!sName) continue;
        const sId = typeof s.id === "string" && s.id.trim() ? s.id.trim() : uid("s");
        const sUpdatedAt = Number.isFinite(s.updatedAt) && s.updatedAt > 0 ? s.updatedAt : updatedAt;
        const sOrder = Number.isFinite(s.order) ? s.order : j;
        const sKeywords = normalizeKeywords(s.keywords);
        const prevSub = subMap.get(sId);
        if (!prevSub || sUpdatedAt >= prevSub.updatedAt) {
          const subObj = { id: sId, name: sName, order: sOrder, updatedAt: sUpdatedAt };
          if (sKeywords.length > 0) subObj.keywords = sKeywords;
          subMap.set(sId, subObj);
        }
      }
      const subgroups = [...subMap.values()].sort((a, b) => a.order - b.order || cmpStr(a.id, b.id));
      const gKeywords = normalizeKeywords(g.keywords);

      const prevGroup = groupMap.get(id);
      if (!prevGroup || updatedAt >= prevGroup.updatedAt) {
        const groupObj = { id, name, order, collapsed, updatedAt, subgroups };
        if (gKeywords.length > 0) groupObj.keywords = gKeywords;
        groupMap.set(id, groupObj);
      }
    }

    const groups = [...groupMap.values()].sort((a, b) => a.order - b.order || cmpStr(a.id, b.id));

    const validIds = new Set();
    for (const g of groups) {
      validIds.add(g.id);
      for (const s of g.subgroups) validIds.add(s.id);
    }

    const channels = {};
    const rawChannels = raw.channels && typeof raw.channels === "object" && !Array.isArray(raw.channels) ? raw.channels : {};
    for (const [rawKey, ch] of Object.entries(rawChannels)) {
      const rec = cleanChannelRecord(rawKey, ch, defaultTs, validIds);
      if (!rec) continue;
      const existing = channels[rec.key];
      if (!existing || rec.updatedAt >= existing.updatedAt) {
        if (existing) {
          if (!rec.avatar && existing.avatar) rec.avatar = existing.avatar;
          if (!rec.handle && existing.handle) rec.handle = existing.handle;
          if (!rec.channelId && existing.channelId) rec.channelId = existing.channelId;
        }
        channels[rec.key] = rec;
      }
    }

    let maxTs = defaultTs;
    for (const g of groups) {
      if (g.updatedAt > maxTs) maxTs = g.updatedAt;
      for (const s of g.subgroups) if (s.updatedAt > maxTs) maxTs = s.updatedAt;
    }
    for (const ch of Object.values(channels)) if (ch.updatedAt > maxTs) maxTs = ch.updatedAt;
    for (const t of Object.values(tombstones)) if (t > maxTs) maxTs = t;

    return { version: 1, updatedAt: maxTs, groups, channels, tombstones };
  };

  const pickNewer = (a, b, tieKey) => {
    if (!a) return b;
    if (!b) return a;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
    return tieKey(a) >= tieKey(b) ? a : b;
  };

  const mergeStates = (rawA, rawB) => {
    const a = normalizeState(rawA);
    const b = normalizeState(rawB);

    const allTombstones = {};
    for (const [k, v] of Object.entries(a.tombstones)) allTombstones[k] = v;
    for (const [k, v] of Object.entries(b.tombstones)) {
      allTombstones[k] = Math.max(allTombstones[k] || 0, v);
    }

    const aGroups = new Map(a.groups.map((g) => [g.id, g]));
    const bGroups = new Map(b.groups.map((g) => [g.id, g]));
    const groupIds = new Set([...aGroups.keys(), ...bGroups.keys()]);

    const groups = [];
    for (const gid of groupIds) {
      const ga = aGroups.get(gid);
      const gb = bGroups.get(gid);
      const win = pickNewer(ga, gb, (g) => JSON.stringify([g.name, g.order, g.collapsed ? 1 : 0, g.keywords || []]));
      if ((allTombstones[gid] || 0) >= win.updatedAt) continue;

      const aSubs = new Map((ga?.subgroups || []).map((s) => [s.id, s]));
      const bSubs = new Map((gb?.subgroups || []).map((s) => [s.id, s]));
      const subIds = new Set([...aSubs.keys(), ...bSubs.keys()]);
      const subgroups = [];
      for (const sid of subIds) {
        const sWin = pickNewer(aSubs.get(sid), bSubs.get(sid), (s) => JSON.stringify([s.name, s.order, s.keywords || []]));
        if ((allTombstones[sid] || 0) >= sWin.updatedAt) continue;
        const subObj = { id: sWin.id, name: sWin.name, order: sWin.order, updatedAt: sWin.updatedAt };
        if (sWin.keywords?.length > 0) subObj.keywords = [...sWin.keywords];
        subgroups.push(subObj);
      }
      subgroups.sort((x, y) => x.order - y.order || cmpStr(x.id, y.id));
      const groupObj = {
        id: win.id,
        name: win.name,
        order: win.order,
        collapsed: win.collapsed,
        updatedAt: win.updatedAt,
        subgroups,
      };
      if (win.keywords?.length > 0) groupObj.keywords = [...win.keywords];
      groups.push(groupObj);
    }
    groups.sort((x, y) => x.order - y.order || cmpStr(x.id, y.id));

    const liveIds = new Set();
    for (const g of groups) {
      liveIds.add(g.id);
      for (const s of g.subgroups) liveIds.add(s.id);
    }

    // Cluster channel entries across A and B that share key, handle, or channelId.
    const allRecs = [...Object.values(a.channels), ...Object.values(b.channels)];
    const clusters = [];
    const keyToCluster = new Map();
    for (const rec of allRecs) {
      const keys = [rec.key, rec.handle, rec.channelId].filter(Boolean);
      const hitIndices = new Set();
      for (const k of keys) if (keyToCluster.has(k)) hitIndices.add(keyToCluster.get(k));
      let targetIdx;
      if (hitIndices.size === 0) {
        targetIdx = clusters.length;
        clusters.push([rec]);
      } else {
        const sortedHits = [...hitIndices].sort((x, y) => x - y);
        targetIdx = sortedHits[0];
        clusters[targetIdx].push(rec);
        for (let i = 1; i < sortedHits.length; i++) {
          const mergeIdx = sortedHits[i];
          for (const moved of clusters[mergeIdx]) {
            clusters[targetIdx].push(moved);
            for (const mk of [moved.key, moved.handle, moved.channelId].filter(Boolean)) keyToCluster.set(mk, targetIdx);
          }
          clusters[mergeIdx] = [];
        }
      }
      for (const k of keys) keyToCluster.set(k, targetIdx);
    }

    const channels = {};
    for (const cluster of clusters) {
      if (cluster.length === 0) continue;
      // Full deterministic tie-break across all fields so mergeStates(a, b) === mergeStates(b, a).
      cluster.sort(
        (x, y) =>
          y.updatedAt - x.updatedAt ||
          cmpStr(x.key, y.key) ||
          cmpStr(y.memberships.join(","), x.memberships.join(",")) ||
          cmpStr(y.name, x.name) ||
          cmpStr(y.handle || "", x.handle || "") ||
          cmpStr(y.channelId || "", x.channelId || "") ||
          cmpStr(y.avatar || "", x.avatar || ""),
      );
      const win = cluster[0];
      let avatar = win.avatar || "";
      let handle = win.handle || "";
      let channelId = win.channelId || "";
      const allKeys = new Set([win.key, handle, channelId].filter(Boolean));
      for (let i = 1; i < cluster.length; i++) {
        const r = cluster[i];
        if (!avatar && r.avatar) avatar = r.avatar;
        if (!handle && r.handle) handle = r.handle;
        if (!channelId && r.channelId) channelId = r.channelId;
        if (r.key) allKeys.add(r.key);
        if (r.handle) allKeys.add(r.handle);
        if (r.channelId) allKeys.add(r.channelId);
      }

      let deletedAt = 0;
      for (const k of allKeys) if ((allTombstones[k] || 0) > deletedAt) deletedAt = allTombstones[k];
      if (deletedAt >= win.updatedAt) continue;

      const memberships = [...new Set(win.memberships.filter((id) => liveIds.has(id)))];
      if (memberships.length === 0) continue;

      const merged = { key: win.key, name: win.name, memberships, updatedAt: win.updatedAt };
      if (avatar) merged.avatar = avatar;
      if (handle) merged.handle = handle;
      if (channelId) merged.channelId = channelId;
      channels[merged.key] = merged;
    }

    const tombstones = pruneTombstones(allTombstones);
    let maxTs = Math.max(a.updatedAt, b.updatedAt);
    for (const g of groups) {
      if (g.updatedAt > maxTs) maxTs = g.updatedAt;
      for (const s of g.subgroups) if (s.updatedAt > maxTs) maxTs = s.updatedAt;
    }
    for (const ch of Object.values(channels)) if (ch.updatedAt > maxTs) maxTs = ch.updatedAt;
    for (const t of Object.values(tombstones)) if (t > maxTs) maxTs = t;

    return { version: 1, updatedAt: maxTs, groups, channels, tombstones };
  };

  const canonicalJson = (state, { ignoreAvatars = false } = {}) => {
    const s = normalizeState(state);
    const sortedChannels = {};
    for (const k of Object.keys(s.channels).sort()) {
      const ch = s.channels[k];
      if (ignoreAvatars && ch.avatar) {
        const copy = { ...ch };
        delete copy.avatar;
        sortedChannels[k] = copy;
      } else {
        sortedChannels[k] = ch;
      }
    }
    const sortedTombstones = {};
    for (const k of Object.keys(s.tombstones).sort()) sortedTombstones[k] = s.tombstones[k];
    return JSON.stringify({
      version: s.version,
      updatedAt: s.updatedAt,
      groups: s.groups,
      channels: sortedChannels,
      tombstones: sortedTombstones,
    });
  };

  const statesEqual = (a, b, opts) => canonicalJson(a, opts) === canonicalJson(b, opts);

  // Compact v2 sync wire format: tuple arrays + base timestamp delta + integer group indices
  // so 800+ channels (with UC ID, handle, and CJK names) fit cleanly inside Chrome's 102,400B quota.
  const packKey = (k) => {
    if (k.startsWith("/channel/")) return `c:${k.slice(9)}`;
    if (k.startsWith("/@")) return `@${k.slice(2)}`;
    return k;
  };

  const unpackKey = (k) => {
    if (typeof k !== "string") return "";
    if (k.startsWith("c:")) return `/channel/${k.slice(2)}`;
    if (k.startsWith("@")) return `/@${k.slice(1)}`;
    return k;
  };

  const encodeWireV2 = (state, stripAvatars) => {
    const s = normalizeState(state);
    let t0 = Infinity;
    const consider = (ts) => {
      if (Number.isFinite(ts) && ts > 0 && ts < t0) t0 = ts;
    };
    consider(s.updatedAt);
    for (const g of s.groups) {
      consider(g.updatedAt);
      for (const sg of g.subgroups) consider(sg.updatedAt);
    }
    for (const ch of Object.values(s.channels)) consider(ch.updatedAt);
    for (const ts of Object.values(s.tombstones)) consider(ts);
    if (!Number.isFinite(t0)) t0 = 0;

    const idToIdx = new Map();
    let idx = 0;
    const gOut = [];
    for (const g of s.groups) {
      idToIdx.set(g.id, idx++);
      const subs = [];
      for (const sg of g.subgroups) {
        idToIdx.set(sg.id, idx++);
        const sRow = [sg.id, sg.name, sg.order, sg.updatedAt - t0];
        if (sg.keywords?.length > 0) sRow.push(sg.keywords);
        subs.push(sRow);
      }
      const row = [g.id, g.name, g.order, g.collapsed ? 1 : 0, g.updatedAt - t0];
      if (g.keywords?.length > 0) row.push(subs, g.keywords);
      else if (subs.length > 0) row.push(subs);
      gOut.push(row);
    }

    const cOut = [];
    for (const key of Object.keys(s.channels).sort()) {
      const ch = s.channels[key];
      const mIds = ch.memberships.map((id) => idToIdx.get(id)).filter((n) => n !== undefined);
      if (mIds.length === 0) continue;
      const mVal = mIds.length === 1 ? mIds[0] : mIds;
      const alts = [];
      if (ch.handle && ch.handle !== key) alts.push(packKey(ch.handle));
      if (ch.channelId && ch.channelId !== key) alts.push(packKey(ch.channelId));
      const alt = alts.length === 0 ? "" : alts.length === 1 ? alts[0] : alts;
      const av = !stripAvatars && ch.avatar ? ch.avatar : "";
      const row = [packKey(key), ch.name, mVal, ch.updatedAt - t0];
      if (av) row.push(alt, av);
      else if (alt) row.push(alt);
      cOut.push(row);
    }

    const dOut = Object.keys(s.tombstones)
      .sort()
      .map((k) => [packKey(k), s.tombstones[k] - t0]);

    const wire = { v: 2, t0, u: Math.max(0, s.updatedAt - t0), g: gOut, c: cOut };
    if (dOut.length > 0) wire.d = dOut;
    return JSON.stringify(wire);
  };

  const decodeWire = (parsed) => {
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.version === 1) return normalizeState(parsed);
    if (parsed.v !== 2 || !Array.isArray(parsed.g) || !Array.isArray(parsed.c)) return null;

    const t0 = Number.isFinite(parsed.t0) ? parsed.t0 : 0;
    const ids = [];
    const groups = [];
    for (let i = 0; i < parsed.g.length; i++) {
      const row = parsed.g[i];
      if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string") continue;
      ids.push(row[0]);
      const subgroups = [];
      if (Array.isArray(row[5])) {
        for (let j = 0; j < row[5].length; j++) {
          const sr = row[5][j];
          if (!Array.isArray(sr) || typeof sr[0] !== "string" || typeof sr[1] !== "string") continue;
          ids.push(sr[0]);
          const subObj = { id: sr[0], name: sr[1], order: Number.isFinite(sr[2]) ? sr[2] : j, updatedAt: t0 + (Number(sr[3]) || 0) };
          if (Array.isArray(sr[4]) && sr[4].length > 0) subObj.keywords = sr[4];
          subgroups.push(subObj);
        }
      }
      const groupObj = {
        id: row[0],
        name: row[1],
        order: Number.isFinite(row[2]) ? row[2] : i,
        collapsed: Boolean(row[3]),
        updatedAt: t0 + (Number(row[4]) || 0),
        subgroups,
      };
      if (Array.isArray(row[6]) && row[6].length > 0) groupObj.keywords = row[6];
      groups.push(groupObj);
    }

    const channels = {};
    for (const row of parsed.c) {
      if (!Array.isArray(row) || typeof row[0] !== "string") continue;
      const key = unpackKey(row[0]);
      const rawM = Array.isArray(row[2]) ? row[2] : [row[2]];
      const memberships = rawM.map((n) => ids[n]).filter(Boolean);
      if (!key || memberships.length === 0) continue;
      const rec = { key, name: typeof row[1] === "string" ? row[1] : "", memberships, updatedAt: t0 + (Number(row[3]) || 0) };
      const rawAlts = Array.isArray(row[4]) ? row[4] : typeof row[4] === "string" && row[4] ? [row[4]] : [];
      for (const rawAlt of rawAlts) {
        if (typeof rawAlt !== "string" || !rawAlt) continue;
        const alt = unpackKey(rawAlt);
        if (alt.startsWith("/@")) rec.handle = alt;
        else if (alt.startsWith("/channel/")) rec.channelId = alt;
      }
      if (typeof row[5] === "string" && row[5]) rec.avatar = row[5];
      channels[key] = rec;
    }

    const tombstones = {};
    if (Array.isArray(parsed.d)) {
      for (const row of parsed.d) {
        if (!Array.isArray(row) || typeof row[0] !== "string") continue;
        const k = unpackKey(row[0]);
        const ts = t0 + (Number(row[1]) || 0);
        if (k && ts > 0) tombstones[k] = ts;
      }
    }

    return normalizeState({ version: 1, updatedAt: t0 + (Number(parsed.u) || 0), groups, channels, tombstones });
  };

  const shardString = (str) => {
    const chunks = [];
    if (str.length === 0) return [[`${SYNC_CHUNK_PREFIX}0`, ""]];
    let start = 0;
    let idx = 0;
    while (start < str.length) {
      const key = `${SYNC_CHUNK_PREFIX}${idx}`;
      let lo = start + 1;
      let hi = Math.min(str.length, start + MAX_ITEM_BYTES);
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (utf8Bytes(key + JSON.stringify(str.slice(start, mid))) <= MAX_ITEM_BYTES) lo = mid;
        else hi = mid - 1;
      }
      let end = lo;
      // Never split a UTF-16 surrogate pair across shards.
      if (end < str.length && end > start + 1) {
        const code = str.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end--;
      }
      chunks.push([key, str.slice(start, end)]);
      start = end;
      idx++;
    }
    return chunks;
  };

  const encodeSyncShards = (state) => {
    const build = (stripAvatars) => {
      const payload = encodeWireV2(state, stripAvatars);
      const chunks = shardString(payload);
      const meta = { v: 2, n: chunks.length, rev: state.updatedAt || 0, h: payloadHash(payload), w: writerId };
      let totalBytes = utf8Bytes(SYNC_META_KEY + JSON.stringify(meta));
      for (const [k, v] of chunks) totalBytes += utf8Bytes(k + JSON.stringify(v));
      return { meta, chunks, totalBytes, strippedAvatars: stripAvatars };
    };
    const full = build(false);
    return full.totalBytes > AVATAR_STRIP_BYTES ? build(true) : full;
  };

  // Discriminated sync read so incomplete multi-shard delivery or read errors never trigger
  // overwriting remote sync with an older local copy.
  const readSync = async () => {
    if (!chrome.storage?.sync) return { status: "empty", existingChunks: [] };
    try {
      const all = await chrome.storage.sync.get(null);
      const meta = all[SYNC_META_KEY];
      const existingChunks = Object.keys(all).filter((k) => CHUNK_KEY_RE.test(k));
      if (!meta) {
        return existingChunks.length === 0 ? { status: "empty", existingChunks } : { status: "incomplete", meta: null, existingChunks };
      }
      if ((meta.v !== 1 && meta.v !== 2) || !Number.isInteger(meta.n) || meta.n <= 0) {
        return { status: "incomplete", meta, existingChunks };
      }
      let joined = "";
      for (let i = 0; i < meta.n; i++) {
        const val = all[`${SYNC_CHUNK_PREFIX}${i}`];
        if (typeof val !== "string") return { status: "incomplete", meta, existingChunks };
        joined += val;
      }
      if (meta.h && payloadHash(joined) !== meta.h) return { status: "incomplete", meta, existingChunks };
      const state = decodeWire(JSON.parse(joined));
      if (!state) return { status: "incomplete", meta, existingChunks };
      return { status: "ok", state, meta, existingChunks };
    } catch (err) {
      if (err instanceof SyntaxError) return { status: "incomplete", meta: null, existingChunks: [] };
      return { status: "error", error: String(err?.message || err), existingChunks: [] };
    }
  };

  // Persist sync error status in chrome.storage.local (ignored by settings.js) so the popup
  // immediately reports quota or sync failures even when they happen on a YouTube tab.
  let storedSyncError;

  const setSyncError = async (err) => {
    const msg = err ? String(err?.message || err) : null;
    if (storedSyncError === msg) return;
    storedSyncError = msg;
    try {
      if (msg) await chrome.storage.local.set({ [SYNC_ERROR_KEY]: msg });
      else await chrome.storage.local.remove(SYNC_ERROR_KEY);
    } catch {
      // ignore local status write failures
    }
  };

  const getSyncError = async () => {
    try {
      const res = await chrome.storage.local.get(SYNC_ERROR_KEY);
      const val = typeof res[SYNC_ERROR_KEY] === "string" && res[SYNC_ERROR_KEY] ? res[SYNC_ERROR_KEY] : null;
      storedSyncError = val;
      return val;
    } catch {
      return storedSyncError || null;
    }
  };

  // Coalesce concurrent sync writes so rapid mutations never race or drop the latest snapshot.
  let syncLoop = null;
  let pendingSyncState = null;

  const writeSyncOnce = async (state) => {
    if (!chrome.storage?.sync) return;
    const [latestLocal, remoteRes] = await Promise.all([readLocal(), readSync()]);
    if (remoteRes.status === "error") {
      await setSyncError(remoteRes.error);
      return;
    }
    if (remoteRes.status === "incomplete") return;

    let toWrite = mergeStates(latestLocal, state);
    if (remoteRes.status === "ok") {
      toWrite = mergeStates(toWrite, remoteRes.state);
      if (!statesEqual(latestLocal, toWrite)) {
        toWrite = await commitLocalMerge(toWrite, { isOwn: false, pushSync: false });
      }
      if (statesEqual(remoteRes.state, toWrite, { ignoreAvatars: true })) {
        await setSyncError(null);
        return;
      }
    }

    const { meta, chunks } = encodeSyncShards(toWrite);
    const batch = { [SYNC_META_KEY]: meta };
    for (const [k, v] of chunks) batch[k] = v;
    await chrome.storage.sync.set(batch);
    const toRemove = (remoteRes.existingChunks || []).filter((k) => Number(k.slice(SYNC_CHUNK_PREFIX.length)) >= chunks.length);
    if (toRemove.length > 0) await chrome.storage.sync.remove(toRemove);
    await setSyncError(null);
  };

  const scheduleSyncWrite = (state) => {
    pendingSyncState = state;
    if (!syncLoop) {
      syncLoop = (async () => {
        while (pendingSyncState) {
          const next = pendingSyncState;
          pendingSyncState = null;
          try {
            await writeSyncOnce(next);
          } catch (err) {
            await setSyncError(err);
          }
        }
        syncLoop = null;
      })();
    }
    return syncLoop;
  };

  const listeners = new Set();
  let cachedState = emptyState();
  let lastNotified = "";
  let ownState = null;
  let ownStateAt = 0;
  let mutationQueue = Promise.resolve();
  let syncPullTimer = 0;

  const withOriginLock = (fn) => {
    if (typeof navigator !== "undefined" && navigator.locks?.request) {
      return navigator.locks.request("ytt-groups-local-lock", fn);
    }
    return fn();
  };

  const notify = (state) => {
    cachedState = state;
    const sig = canonicalJson(state);
    if (sig === lastNotified) return;
    lastNotified = sig;
    for (const fn of listeners) {
      try {
        fn(state);
      } catch {
        // isolate subscriber errors
      }
    }
  };

  const readLocal = async () => {
    const res = await chrome.storage.local.get(LOCAL_KEY);
    return normalizeState(res[LOCAL_KEY]);
  };

  // Merge-and-verify commit to chrome.storage.local so concurrent writes across multiple
  // tabs or extension pages converge without dropping mutations. Keep scheduleSyncWrite outside
  // the Web Lock callback because same-name Web Locks are non-reentrant.
  const commitLocalMergeUnlocked = async (candidate, { isOwn = true } = {}) => {
    let target = normalizeState(candidate);
    if (isOwn) {
      ownState = ownState ? mergeStates(ownState, target) : target;
      ownStateAt = Date.now();
    }
    let finalState = target;
    for (let attempt = 0; attempt < 8; attempt++) {
      const latest = await readLocal();
      const merged = mergeStates(latest, target);
      if (isOwn) {
        ownState = mergeStates(ownState, merged);
        ownStateAt = Date.now();
      }
      await chrome.storage.local.set({ [LOCAL_KEY]: merged });
      const after = await readLocal();
      const verified = mergeStates(after, merged);
      finalState = after;
      if (statesEqual(after, verified)) break;
      target = verified;
      if (attempt === 7) {
        await chrome.storage.local.set({ [LOCAL_KEY]: verified });
        finalState = verified;
      }
    }
    notify(finalState);
    return finalState;
  };

  const commitLocalMerge = async (candidate, { isOwn = true, pushSync = true } = {}) => {
    const saved = await withOriginLock(() => commitLocalMergeUnlocked(candidate, { isOwn }));
    if (pushSync) await scheduleSyncWrite(saved);
    return saved;
  };

  const enqueue = (fn) => {
    const job = mutationQueue.then(fn);
    mutationQueue = job.catch(() => {});
    return job;
  };

  const hasData = (s) => s.groups.length > 0 || Object.keys(s.channels).length > 0 || Object.keys(s.tombstones).length > 0;

  const reconcileWithSync = async () => {
    const [local, remoteRes] = await Promise.all([readLocal(), readSync()]);
    if (remoteRes.status === "empty") {
      notify(local);
      if (hasData(local)) scheduleSyncWrite(local);
      return local;
    }
    if (remoteRes.status === "incomplete" || remoteRes.status === "error") {
      if (remoteRes.status === "error") await setSyncError(remoteRes.error);
      notify(local);
      return local;
    }
    const merged = mergeStates(local, remoteRes.state);
    const localChanged = !statesEqual(local, merged);
    // Ignore local-only avatars when deciding whether storage.sync needs an update,
    // preventing cross-tab write loops after avatar stripping.
    const remoteChanged = !statesEqual(remoteRes.state, merged, { ignoreAvatars: true });
    let result = merged;
    if (localChanged) {
      result = await commitLocalMerge(merged, { isOwn: false, pushSync: false });
    } else {
      notify(merged);
    }
    if (remoteChanged) scheduleSyncWrite(result);
    return result;
  };

  const load = () => enqueue(() => reconcileWithSync());

  const mutate = (updater) =>
    enqueue(async () => {
      const { saved, extra } = await withOriginLock(async () => {
        const current = await readLocal();
        const draft = structuredClone(current);
        const ts = nextTs(draft.updatedAt);
        const extra = updater(draft, ts);
        draft.updatedAt = Math.max(draft.updatedAt || 0, ts);
        const saved = await commitLocalMergeUnlocked(draft, { isOwn: true });
        return { saved, extra };
      });
      await scheduleSyncWrite(saved);
      return extra !== undefined ? { state: saved, result: extra } : saved;
    });

  // Channel & group query helpers.
  const findChannel = (state, infoOrKey) => {
    const keys = [];
    if (typeof infoOrKey === "string") {
      const k = normalizeChannelKey(infoOrKey);
      if (k) keys.push(k);
    } else if (infoOrKey && typeof infoOrKey === "object") {
      for (const raw of [infoOrKey.key, infoOrKey.handle, infoOrKey.channelId]) {
        const k = normalizeChannelKey(raw);
        if (k && !keys.includes(k)) keys.push(k);
      }
    }
    if (keys.length === 0) return null;
    for (const k of keys) if (state.channels[k]) return state.channels[k];
    for (const ch of Object.values(state.channels)) {
      if (keys.includes(ch.key) || (ch.handle && keys.includes(ch.handle)) || (ch.channelId && keys.includes(ch.channelId))) {
        return ch;
      }
    }
    return null;
  };

  const findTarget = (state, targetId) => {
    if (!targetId) return null;
    for (const g of state.groups) {
      if (g.id === targetId) return { kind: "group", group: g, subgroup: null };
      for (const s of g.subgroups) {
        if (s.id === targetId) return { kind: "subgroup", group: g, subgroup: s };
      }
    }
    return null;
  };

  const getTargetMemberIds = (state, targetId) => {
    const found = findTarget(state, targetId);
    if (!found) return new Set();
    if (found.kind === "subgroup") return new Set([found.subgroup.id]);
    const ids = new Set([found.group.id]);
    for (const s of found.group.subgroups) ids.add(s.id);
    return ids;
  };

  const getGroupChannels = (state, targetId) => {
    const ids = getTargetMemberIds(state, targetId);
    if (ids.size === 0) return [];
    return Object.values(state.channels)
      .filter((ch) => ch.memberships.some((m) => ids.has(m)))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  const getFilterKeys = (state, targetId) => {
    const set = new Set();
    for (const ch of getGroupChannels(state, targetId)) {
      if (ch.key) set.add(ch.key);
      if (ch.handle) set.add(ch.handle);
      if (ch.channelId) set.add(ch.channelId);
    }
    return set;
  };

  const getHandlelessTitleMap = (state, targetId) => {
    const map = new Map();
    for (const ch of getGroupChannels(state, targetId)) {
      if (!isHandlelessNamedChannel(ch)) continue;
      const norm = normalizeChannelTitle(ch.name);
      const bucket = map.get(norm);
      if (bucket) bucket.push(ch);
      else map.set(norm, [ch]);
    }
    return map;
  };

  const getChannelLabel = (state, infoOrKey) => {
    const ch = findChannel(state, infoOrKey);
    if (!ch || ch.memberships.length === 0) return "分组";
    const labels = [];
    for (const id of ch.memberships) {
      const hit = findTarget(state, id);
      if (!hit) continue;
      labels.push(hit.kind === "subgroup" ? `${hit.group.name} / ${hit.subgroup.name}` : hit.group.name);
    }
    if (labels.length === 0) return "分组";
    if (labels.length === 1) return labels[0];
    const firstHit = findTarget(state, ch.memberships[0]);
    const firstShort = firstHit ? firstHit.group.name : labels[0];
    return `${firstShort} +${labels.length - 1}`;
  };

  // Topic keyword helpers and matcher for Home/feed same-topic expansion.
  const getTargetKeywords = (state, targetId) => {
    const found = findTarget(state, targetId);
    if (!found) return [];
    const list = found.kind === "subgroup" ? found.subgroup.keywords : found.group.keywords;
    return Array.isArray(list) ? [...list] : [];
  };

  const compileTopicTerm = (raw) => {
    const term = String(raw || "").trim();
    if (!term) return null;
    const reMatch = /^\/(.+)\/([a-z]*)$/.exec(term);
    if (reMatch) {
      try {
        const re = new RegExp(reMatch[1], reMatch[2].replace(/[gy]/g, ""));
        return (text) => re.test(text);
      } catch {
        return null;
      }
    }
    const lower = term.toLowerCase();
    // Short common English stopwords (e.g. "it", "is", "in") require ALL-CAPS match as plain
    // terms so "IT" matches "IT Engineer" / "日本IT業界" without matching "How it works".
    if (SHORT_EN_STOPWORDS.has(lower)) {
      const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term.toUpperCase())}(?![A-Za-z0-9'])`);
      return (text) => re.test(text);
    }
    if (ASCII_ALNUM_RE.test(term) && term.length <= 4) {
      const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term)}(?![A-Za-z0-9])`, "i");
      return (text) => re.test(text);
    }
    return (text) => text.toLowerCase().includes(lower);
  };

  const buildTopicMatcher = (state, targetId) => {
    const found = findTarget(state, targetId);
    if (!found) return { customKeywords: [], autoTerms: [], matches: () => false };

    const scopedNodes = found.kind === "subgroup" ? [found.subgroup] : [found.group, ...found.group.subgroups];

    const customKeywords = [];
    const seenCustom = new Set();
    const seenAutoKeys = new Set();
    for (const node of scopedNodes) {
      for (const kw of node.keywords || []) {
        const trimmed = String(kw || "").trim();
        if (!trimmed || seenCustom.has(trimmed)) continue;
        seenCustom.add(trimmed);
        customKeywords.push(trimmed);
        if (!/^\/(.+)\/([a-z]*)$/.test(trimmed)) seenAutoKeys.add(trimmed.toLowerCase());
      }
    }

    const autoTerms = [];
    const addAuto = (raw) => {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return false;
      const lower = trimmed.toLowerCase();
      const canonical = SHORT_EN_STOPWORDS.has(lower) ? trimmed.toUpperCase() : trimmed;
      const key = canonical.toLowerCase();
      if (seenAutoKeys.has(key)) return false;
      seenAutoKeys.add(key);
      autoTerms.push(canonical);
      return true;
    };

    for (const node of scopedNodes) {
      const name = node.name || "";
      for (const rule of TOPIC_DOMAIN_RULES) {
        if (rule.re.test(name)) {
          for (const expanded of rule.terms) addAuto(expanded);
        }
      }
      // Strip compound "jp-live" before splitting tokens so bare "live" does not leak as a generic term.
      const cleanedName = name.replace(/(?<![A-Za-z0-9])jp[-_\s]?live(?![A-Za-z0-9])/gi, " ");
      const tokens = cleanedName.match(TOPIC_TOKEN_RE) || [];
      for (const tok of tokens) {
        if (/^\d+$/.test(tok) || tok.length < 2) continue;
        const low = tok.toLowerCase();
        if (SHORT_EN_STOPWORDS.has(low)) {
          if (low === "it" || (tok === tok.toUpperCase() && /[A-Z]/.test(tok))) {
            addAuto(tok.toUpperCase());
          }
          continue;
        }
        if (GROUP_NAME_STOPWORDS.has(low)) continue;
        addAuto(tok);
      }
    }

    let auxAdded = 0;
    for (const ch of getGroupChannels(state, targetId)) {
      if (auxAdded >= MAX_CHANNEL_AUX_TERMS) break;
      if (!ch.name || RAW_UC_ID_RE.test(ch.name)) continue;
      const tokens = ch.name.match(TOPIC_TOKEN_RE) || [];
      for (const tok of tokens) {
        if (auxAdded >= MAX_CHANNEL_AUX_TERMS) break;
        if (/^\d+$/.test(tok) || tok.length < 3) continue;
        const low = tok.toLowerCase();
        if (CHANNEL_NOISE_WORDS.has(low) || SHORT_EN_STOPWORDS.has(low)) continue;
        if (addAuto(tok)) auxAdded++;
      }
    }

    const compiled = [];
    for (const kw of customKeywords) {
      const fn = compileTopicTerm(kw);
      if (fn) compiled.push(fn);
    }
    for (const term of autoTerms) {
      const fn = compileTopicTerm(term);
      if (fn) compiled.push(fn);
    }

    const matches = (text) => {
      if (typeof text !== "string" || !text || compiled.length === 0) return false;
      for (let i = 0; i < compiled.length; i++) {
        if (compiled[i](text)) return true;
      }
      return false;
    };

    return { customKeywords, autoTerms, matches };
  };

  const extractRegexSearchHint = (raw) => {
    const m = /^\/(.+)\/([a-z]*)$/.exec(String(raw || "").trim());
    if (!m) return "";
    const cleaned = m[1]
      .replace(/\\s[+*?]?/g, " ")
      .replace(/\\[bBdDwW]/g, " ")
      .replace(/\\([.*+?^${}()|[\]\\/-])/g, "$1")
      .replace(/\(\?:|\(\?<=|\(\?<!|\(\?=|\(\?!/g, " ")
      .replace(/[()[\]{}^$*+?]/g, " ")
      .replace(/\|/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return cleaned.length >= 2 ? cleaned : "";
  };

  // Build 1-2 concise InnerTube /youtubei/v1/search queries for a group/subgroup direction.
  const buildDirectionQueries = (state, targetId) => {
    const found = findTarget(state, targetId);
    if (!found) return [];

    const scopedNodes = found.kind === "subgroup" ? [found.subgroup] : [found.group, ...found.group.subgroups];
    const seen = new Set();
    const customTerms = [];
    const domainTerms = [];
    const nameTokens = [];

    const pushUnique = (arr, raw) => {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      arr.push(trimmed);
    };

    for (const node of scopedNodes) {
      for (const kw of node.keywords || []) {
        const trimmed = String(kw || "").trim();
        if (!trimmed) continue;
        if (/^\/(.+)\/([a-z]*)$/.test(trimmed)) {
          const hint = extractRegexSearchHint(trimmed);
          if (hint) pushUnique(customTerms, hint);
        } else {
          pushUnique(customTerms, trimmed);
        }
      }
    }

    for (const node of scopedNodes) {
      const name = node.name || "";
      for (const rule of TOPIC_DOMAIN_RULES) {
        if (rule.re.test(name)) {
          for (const expanded of rule.terms) pushUnique(domainTerms, expanded);
        }
      }
      const cleanedName = name.replace(/(?<![A-Za-z0-9])jp[-_\s]?live(?![A-Za-z0-9])/gi, " ");
      for (const tok of cleanedName.match(TOPIC_TOKEN_RE) || []) {
        if (/^\d+$/.test(tok) || tok.length < 2) continue;
        const low = tok.toLowerCase();
        if (SHORT_EN_STOPWORDS.has(low)) {
          if (low === "it" || (tok === tok.toUpperCase() && /[A-Z]/.test(tok))) pushUnique(nameTokens, tok.toUpperCase());
          continue;
        }
        if (GROUP_NAME_STOPWORDS.has(low)) continue;
        pushUnique(nameTokens, tok);
      }
    }

    const queries = [];
    const addQuery = (q) => {
      const text = String(q || "").replace(/\s+/g, " ").trim();
      if (text && !queries.includes(text)) queries.push(text);
    };

    if (customTerms.length > 0) {
      if (customTerms.length <= 3) {
        addQuery(customTerms.join(" "));
        const base = domainTerms.length > 0 ? domainTerms : nameTokens;
        if (base.length > 0) addQuery(base.slice(0, 2).join(" "));
      } else {
        // Split across two queries so both initial and recently added custom terms are searched.
        const mid = Math.ceil(customTerms.length / 2);
        addQuery(customTerms.slice(0, Math.min(3, mid)).join(" "));
        addQuery(customTerms.slice(Math.max(mid, customTerms.length - 3)).join(" "));
      }
    } else if (domainTerms.length >= 2) {
      addQuery(domainTerms.slice(0, 2).join(" "));
      const second = domainTerms.slice(2, 4).join(" ");
      if (second) addQuery(second);
    } else if (domainTerms.length === 1) {
      addQuery(domainTerms[0]);
      if (nameTokens.length > 0) addQuery(nameTokens.slice(0, 2).join(" "));
    } else {
      const primaryName = found.kind === "subgroup" ? `${found.group.name} ${found.subgroup.name}` : found.group.name;
      addQuery(primaryName);
      if (found.kind === "group" && found.group.subgroups.length > 0) {
        const subHint = found.group.subgroups
          .slice(0, 2)
          .map((s) => s.name)
          .join(" ");
        if (subHint) addQuery(`${found.group.name} ${subHint}`);
      }
    }

    return queries.slice(0, 2);
  };

  // CRUD mutations.
  const createGroup = (name) => {
    const trimmed = String(name || "").trim();
    if (!trimmed) return Promise.resolve({ state: cachedState, group: null });
    return mutate((draft, ts) => {
      const maxOrder = draft.groups.reduce((m, g) => Math.max(m, g.order), -1);
      const group = { id: uid("g"), name: trimmed, order: maxOrder + 1, collapsed: false, updatedAt: ts, subgroups: [] };
      draft.groups.push(group);
      return group;
    }).then(({ state, result }) => ({ state, group: result }));
  };

  const renameGroup = (groupId, name) => {
    const trimmed = String(name || "").trim();
    if (!trimmed) return Promise.resolve(cachedState);
    return mutate((draft, ts) => {
      const g = draft.groups.find((x) => x.id === groupId);
      if (!g) return;
      g.name = trimmed;
      g.updatedAt = ts;
    });
  };

  const tombstoneChannel = (draft, ch, ts) => {
    delete draft.channels[ch.key];
    draft.tombstones[ch.key] = ts;
    if (ch.handle) draft.tombstones[ch.handle] = ts;
    if (ch.channelId) draft.tombstones[ch.channelId] = ts;
  };

  // Tombstone channels that lose their last membership when a group/subgroup is deleted so
  // older snapshots cannot resurrect a migrated-then-deleted channel into an earlier group;
  // structural tombstones (!k.startsWith("/")) remain prioritized in pruneTombstones.
  const stripDeadMemberships = (draft, deadIds, ts) => {
    for (const ch of Object.values(draft.channels)) {
      const next = ch.memberships.filter((id) => !deadIds.has(id));
      if (next.length === ch.memberships.length) continue;
      if (next.length === 0) tombstoneChannel(draft, ch, ts);
      else {
        ch.memberships = next;
        ch.updatedAt = ts;
      }
    }
  };

  const reorderList = (items, id, delta, ts) => {
    const idx = items.findIndex((x) => x.id === id);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= items.length) return;
    const [item] = items.splice(idx, 1);
    items.splice(nextIdx, 0, item);
    items.forEach((x, i) => {
      if (x.order !== i) {
        x.order = i;
        x.updatedAt = ts;
      }
    });
  };

  const deleteGroup = (groupId) =>
    mutate((draft, ts) => {
      const idx = draft.groups.findIndex((x) => x.id === groupId);
      if (idx === -1) return;
      const [removed] = draft.groups.splice(idx, 1);
      const deadIds = new Set([removed.id]);
      draft.tombstones[removed.id] = ts;
      for (const s of removed.subgroups) {
        deadIds.add(s.id);
        draft.tombstones[s.id] = ts;
      }
      stripDeadMemberships(draft, deadIds, ts);
    });

  const moveGroup = (groupId, delta) =>
    mutate((draft, ts) => {
      reorderList(draft.groups, groupId, delta, ts);
    });

  const toggleGroupCollapsed = (groupId, collapsed) =>
    mutate((draft, ts) => {
      const g = draft.groups.find((x) => x.id === groupId);
      if (!g) return;
      g.collapsed = typeof collapsed === "boolean" ? collapsed : !g.collapsed;
      g.updatedAt = ts;
    });

  const createSubgroup = (groupId, name) => {
    const trimmed = String(name || "").trim();
    if (!trimmed) return Promise.resolve({ state: cachedState, subgroup: null });
    return mutate((draft, ts) => {
      const g = draft.groups.find((x) => x.id === groupId);
      if (!g) return null;
      const maxOrder = g.subgroups.reduce((m, s) => Math.max(m, s.order), -1);
      const subgroup = { id: uid("s"), name: trimmed, order: maxOrder + 1, updatedAt: ts };
      g.subgroups.push(subgroup);
      if (g.collapsed) {
        g.collapsed = false;
        g.updatedAt = ts;
      }
      return subgroup;
    }).then(({ state, result }) => ({ state, subgroup: result }));
  };

  const renameSubgroup = (groupId, subgroupId, name) => {
    const trimmed = String(name || "").trim();
    if (!trimmed) return Promise.resolve(cachedState);
    return mutate((draft, ts) => {
      const s = draft.groups.find((x) => x.id === groupId)?.subgroups.find((x) => x.id === subgroupId);
      if (!s) return;
      s.name = trimmed;
      s.updatedAt = ts;
    });
  };

  const deleteSubgroup = (groupId, subgroupId) =>
    mutate((draft, ts) => {
      const g = draft.groups.find((x) => x.id === groupId);
      if (!g) return;
      const idx = g.subgroups.findIndex((x) => x.id === subgroupId);
      if (idx === -1) return;
      g.subgroups.splice(idx, 1);
      draft.tombstones[subgroupId] = ts;
      stripDeadMemberships(draft, new Set([subgroupId]), ts);
    });

  const moveSubgroup = (groupId, subgroupId, delta) =>
    mutate((draft, ts) => {
      const g = draft.groups.find((x) => x.id === groupId);
      if (g) reorderList(g.subgroups, subgroupId, delta, ts);
    });

  const setTargetKeywords = (targetId, keywords) =>
    mutate((draft, ts) => {
      const found = findTarget(draft, targetId);
      if (!found) return;
      const obj = found.kind === "subgroup" ? found.subgroup : found.group;
      const next = normalizeKeywords(keywords);
      if (next.length > 0) obj.keywords = next;
      else delete obj.keywords;
      obj.updatedAt = ts;
    });

  const addTargetKeyword = (targetId, keyword) => {
    const trimmed = String(keyword || "").trim();
    if (!trimmed) return Promise.resolve(cachedState);
    return mutate((draft, ts) => {
      const found = findTarget(draft, targetId);
      if (!found) return;
      const obj = found.kind === "subgroup" ? found.subgroup : found.group;
      const prev = obj.keywords || [];
      const next = normalizeKeywords([...prev, trimmed]);
      if (next.length === prev.length && next.every((v, i) => v === prev[i])) return;
      obj.keywords = next;
      obj.updatedAt = ts;
    });
  };

  const removeTargetKeyword = (targetId, keyword) => {
    const trimmed = String(keyword || "").trim();
    if (!trimmed) return Promise.resolve(cachedState);
    return mutate((draft, ts) => {
      const found = findTarget(draft, targetId);
      if (!found) return;
      const obj = found.kind === "subgroup" ? found.subgroup : found.group;
      const prev = obj.keywords || [];
      const next = prev.filter((k) => k !== trimmed);
      if (next.length === prev.length) return;
      if (next.length > 0) obj.keywords = next;
      else delete obj.keywords;
      obj.updatedAt = ts;
    });
  };

  const setChannelMembership = (channelInfo, targetId, assigned) =>
    mutate((draft, ts) => {
      if (!findTarget(draft, targetId)) return;
      const normKey = normalizeChannelKey(channelInfo?.key || channelInfo?.handle || channelInfo?.channelId || "");
      const normHandle = normalizeChannelKey(channelInfo?.handle || "");
      const normCid = normalizeChannelKey(channelInfo?.channelId || "");
      const primaryKey = normKey || normHandle || normCid;
      if (!primaryKey) return;

      const existing = findChannel(draft, { key: primaryKey, handle: normHandle, channelId: normCid });
      if (!existing) {
        if (!assigned) return;
        const name = (channelInfo?.name || "").trim() || primaryKey.replace(/^\/(?:channel\/|c\/|user\/)?/, "");
        const rec = { key: primaryKey, name, memberships: [targetId], updatedAt: ts };
        if (channelInfo?.avatar) rec.avatar = channelInfo.avatar;
        if (normHandle.startsWith("/@")) rec.handle = normHandle;
        else if (primaryKey.startsWith("/@")) rec.handle = primaryKey;
        if (normCid.startsWith("/channel/")) rec.channelId = normCid;
        else if (primaryKey.startsWith("/channel/")) rec.channelId = primaryKey;
        draft.channels[primaryKey] = rec;
        return;
      }

      if (channelInfo?.name && channelInfo.name.trim()) existing.name = channelInfo.name.trim();
      if (channelInfo?.avatar) existing.avatar = channelInfo.avatar;
      if (normHandle.startsWith("/@")) existing.handle = normHandle;
      if (normCid.startsWith("/channel/")) existing.channelId = normCid;

      const set = new Set(existing.memberships);
      if (assigned) set.add(targetId);
      else set.delete(targetId);

      if (set.size === 0) tombstoneChannel(draft, existing, ts);
      else {
        existing.memberships = [...set];
        existing.updatedAt = ts;
      }
    });

  // Remove a channel from a group (including any of its subgroups) or a specific subgroup.
  const removeChannelFromScope = (channelKey, targetId) =>
    mutate((draft, ts) => {
      const ch = findChannel(draft, channelKey);
      if (!ch) return;
      const scopeIds = getTargetMemberIds(draft, targetId);
      const next = ch.memberships.filter((id) => !scopeIds.has(id));
      if (next.length === ch.memberships.length) return;
      if (next.length === 0) tombstoneChannel(draft, ch, ts);
      else {
        ch.memberships = next;
        ch.updatedAt = ts;
      }
    });

  // Move a channel between a top-level group and any of its subgroups without affecting other groups.
  const moveChannelWithinGroup = (channelKey, groupId, nextTargetId) =>
    mutate((draft, ts) => {
      const ch = findChannel(draft, channelKey);
      if (!ch) return;
      const scopeIds = getTargetMemberIds(draft, groupId);
      if (!scopeIds.has(nextTargetId)) return;
      const kept = ch.memberships.filter((id) => !scopeIds.has(id));
      kept.push(nextTargetId);
      const same = kept.length === ch.memberships.length && kept.every((id) => ch.memberships.includes(id));
      if (same) return;
      ch.memberships = kept;
      ch.updatedAt = ts;
    });

  // Atomically add multiple channels to a group or subgroup in a single storage/sync mutation.
  const batchAddChannelsToTarget = (channelInfos, targetId) => {
    if (!Array.isArray(channelInfos) || channelInfos.length === 0) return Promise.resolve(cachedState);
    return mutate((draft, ts) => {
      if (!findTarget(draft, targetId)) return;
      for (const info of channelInfos) {
        const normKey = normalizeChannelKey(info?.key || info?.handle || info?.channelId || "");
        const normHandle = normalizeChannelKey(info?.handle || "");
        const normCid = normalizeChannelKey(info?.channelId || "");
        const primaryKey = normKey || normHandle || normCid;
        if (!primaryKey) continue;

        const existing = findChannel(draft, { key: primaryKey, handle: normHandle, channelId: normCid });
        if (!existing) {
          const name = (info?.name || "").trim() || primaryKey.replace(/^\/(?:channel\/|c\/|user\/)?/, "");
          const rec = { key: primaryKey, name, memberships: [targetId], updatedAt: ts };
          if (info?.avatar) rec.avatar = info.avatar;
          if (normHandle.startsWith("/@")) rec.handle = normHandle;
          else if (primaryKey.startsWith("/@")) rec.handle = primaryKey;
          if (normCid.startsWith("/channel/")) rec.channelId = normCid;
          else if (primaryKey.startsWith("/channel/")) rec.channelId = primaryKey;
          draft.channels[primaryKey] = rec;
          continue;
        }

        let changed = false;
        if (info?.name && info.name.trim() && existing.name !== info.name.trim()) {
          existing.name = info.name.trim();
          changed = true;
        }
        if (info?.avatar && !existing.avatar) {
          existing.avatar = info.avatar;
          changed = true;
        }
        if (normHandle.startsWith("/@") && !existing.handle) {
          existing.handle = normHandle;
          changed = true;
        }
        if (normCid.startsWith("/channel/") && !existing.channelId) {
          existing.channelId = normCid;
          changed = true;
        }
        if (!existing.memberships.includes(targetId)) {
          existing.memberships = [...existing.memberships, targetId];
          changed = true;
        }
        if (changed) existing.updatedAt = ts;
      }
    });
  };

  // Debounced lazy handle backfill for imported /channel/UC... records once YouTube exposes /@handle.
  // Preserves each channel's existing updatedAt so passive handle learning never overrides a newer
  // remote membership edit or resurrects a tombstoned channel during LWW merge.
  const pendingHandlePairs = new Map();
  let handleLearnTimer = 0;

  const flushLearnedHandles = () => {
    clearTimeout(handleLearnTimer);
    handleLearnTimer = 0;
    const batch = [...pendingHandlePairs.values()]
      .filter((item) => !item.conflict)
      .sort((a, b) => Number(a.byTitle) - Number(b.byTitle));
    pendingHandlePairs.clear();
    if (batch.length === 0) return Promise.resolve(cachedState);
    return enqueue(async () => {
      let changed = false;
      const saved = await withOriginLock(async () => {
        const current = await readLocal();
        const draft = structuredClone(current);

        const titleCounts = new Map();
        for (const ch of Object.values(draft.channels)) {
          if (!isHandlelessNamedChannel(ch)) continue;
          const nt = normalizeChannelTitle(ch.name);
          titleCounts.set(nt, (titleCounts.get(nt) || 0) + 1);
        }

        const byTitleHandleClaims = new Map();
        for (const item of batch) {
          if (!item.byTitle) continue;
          const h = normalizeChannelKey(item.handle);
          if (h.startsWith("/@")) byTitleHandleClaims.set(h, (byTitleHandleClaims.get(h) || 0) + 1);
        }

        for (const item of batch) {
          const ch = draft.channels[item.key] || findChannel(draft, item.key);
          if (!ch || ch.handle) continue;
          const handle = normalizeChannelKey(item.handle);
          if (!handle.startsWith("/@")) continue;
          const existingOwner = findChannel(draft, handle);
          if (existingOwner && existingOwner !== ch) continue;
          if (item.byTitle) {
            if ((byTitleHandleClaims.get(handle) || 0) > 1) continue;
            const nt = normalizeChannelTitle(ch.name);
            if (!nt || (titleCounts.get(nt) || 0) !== 1) continue;
          }
          ch.handle = handle;
          changed = true;
        }

        if (!changed) return current;
        return commitLocalMergeUnlocked(draft, { isOwn: true });
      });
      if (changed) await scheduleSyncWrite(saved);
      return saved;
    });
  };

  const learnChannelHandles = (pairs) => {
    if (!Array.isArray(pairs) || pairs.length === 0) return;
    for (const raw of pairs) {
      const key = normalizeChannelKey(raw?.key || raw?.channelId || "");
      const handle = normalizeChannelKey(raw?.handle || "");
      if (!key || !handle.startsWith("/@")) continue;
      if (cachedState.channels[key]?.handle === handle) continue;
      const byTitle = Boolean(raw?.byTitle);
      const prev = pendingHandlePairs.get(key);
      if (!prev) {
        pendingHandlePairs.set(key, { key, handle, byTitle, conflict: false });
      } else if (!byTitle) {
        pendingHandlePairs.set(key, { key, handle, byTitle: false, conflict: false });
      } else if (prev.byTitle && prev.handle !== handle) {
        prev.conflict = true;
      }
    }
    if (pendingHandlePairs.size === 0) return;
    if (!handleLearnTimer) {
      handleLearnTimer = setTimeout(flushLearnedHandles, 120);
    }
  };

  // JSON export & strict validated import (merge via LWW).
  const exportJson = async (state) => {
    const s = normalizeState(state || (await readLocal()));
    return `${JSON.stringify(
      {
        version: 1,
        updatedAt: s.updatedAt,
        groups: s.groups,
        channels: s.channels,
        tombstones: s.tombstones,
      },
      null,
      2,
    )}\n`;
  };

  const isPlainObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

  const parseJsonObj = (val) => {
    if (isPlainObj(val)) return val;
    if (typeof val === "string") {
      try {
        const parsed = JSON.parse(val);
        if (isPlainObj(parsed)) return parsed;
      } catch {
        // ignore invalid embedded JSON strings
      }
    }
    return null;
  };

  const makePtId = (prefix, rawKey) => {
    if (/^[A-Za-z0-9_]+$/.test(rawKey)) return `${prefix}_${rawKey}`;
    const slug = rawKey.trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    return slug ? `${prefix}_${slug}-${payloadHash(rawKey)}` : `${prefix}-${payloadHash(rawKey)}`;
  };

  const collectPtChildKeys = (node, parentKey, out) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === "string" && item.trim() && item !== parentKey && !out.includes(item)) {
          out.push(item);
        }
      }
      return;
    }
    if (!isPlainObj(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (!k.trim() || k === parentKey) continue;
      if (!out.includes(k)) out.push(k);
      if (isPlainObj(v) || Array.isArray(v)) collectPtChildKeys(v, parentKey, out);
    }
  };

  // Pure translator from PocketTube backup JSON (youtube_subscription_manager_*.json) to v1 state.
  // Drops OAuth tokens, health/topic caches, and unrelated extension preferences.
  const convertPocketTubeJson = (obj, fallbackTs) => {
    const ts = Number.isFinite(fallbackTs) && fallbackTs > 0 ? fallbackTs : Date.now();
    const rawCols = typeof obj.ysc_collection === "string" ? parseJsonObj(obj.ysc_collection) : obj.ysc_collection;
    if (!isPlainObj(rawCols) && !Array.isArray(rawCols)) {
      throw new Error("无效的 PocketTube 备份：ysc_collection 格式错误");
    }

    const colMap = new Map();
    if (Array.isArray(rawCols)) {
      for (const item of rawCols) {
        if (typeof item === "string" && item.trim() && !colMap.has(item)) colMap.set(item, item.trim());
      }
    } else {
      for (const [k, v] of Object.entries(rawCols)) {
        const label = typeof v === "string" && v.trim() ? v.trim() : k.trim();
        if (label) colMap.set(k, label);
      }
    }

    const settings = parseJsonObj(obj.ysc_settings);
    const subTree = (settings && !Array.isArray(settings.sub_groups) && parseJsonObj(settings.sub_groups)) || {};

    const childrenByParent = new Map();
    const candidateChildren = new Set();
    for (const [pKey, rawChildren] of Object.entries(subTree)) {
      if (!pKey.trim()) continue;
      const kids = [];
      collectPtChildKeys(rawChildren, pKey, kids);
      const validKids = kids.filter((cKey) => colMap.has(cKey) || Array.isArray(obj[cKey]));
      childrenByParent.set(pKey, validKids);
      for (const cKey of validKids) candidateChildren.add(cKey);
    }

    const topKeys = [];
    const addTop = (k) => {
      if (k.trim() && !topKeys.includes(k)) topKeys.push(k);
    };
    for (const pKey of Object.keys(subTree)) {
      if (candidateChildren.has(pKey)) continue;
      if (colMap.has(pKey) || (childrenByParent.get(pKey)?.length || 0) > 0 || Array.isArray(obj[pKey])) {
        addTop(pKey);
      }
    }
    for (const colKey of colMap.keys()) {
      if (!candidateChildren.has(colKey)) addTop(colKey);
    }

    const targetIdByColKey = new Map();
    const placedCols = new Set();
    const groups = [];

    const buildGroup = (gKey) => {
      if (placedCols.has(gKey)) return;
      const gName = colMap.get(gKey) || gKey.trim();
      if (!gName) return;
      placedCols.add(gKey);
      const gid = makePtId("g_pt", gKey);
      targetIdByColKey.set(gKey, gid);

      const subgroups = [];
      for (const sKey of childrenByParent.get(gKey) || []) {
        if (placedCols.has(sKey)) continue;
        const sName = colMap.get(sKey) || sKey.trim();
        if (!sName) continue;
        placedCols.add(sKey);
        const sid = makePtId("s_pt", sKey);
        targetIdByColKey.set(sKey, sid);
        subgroups.push({ id: sid, name: sName, order: subgroups.length, updatedAt: ts });
      }
      groups.push({ id: gid, name: gName, order: groups.length, collapsed: false, updatedAt: ts, subgroups });
    };

    for (const gKey of topKeys) buildGroup(gKey);
    for (const colKey of colMap.keys()) {
      if (!placedCols.has(colKey)) buildGroup(colKey);
    }

    const metaByKey = new Map();
    const rawMeta = parseJsonObj(obj.ysc_channel_metadata);
    if (rawMeta) {
      for (const [rawCid, m] of Object.entries(rawMeta)) {
        if (!isPlainObj(m)) continue;
        const key = normalizeChannelKey(rawCid);
        if (!key) continue;
        const title = typeof m.title === "string" && m.title.trim() ? m.title.trim() : "";
        let img = typeof m.img === "string" && m.img.trim() ? m.img.trim() : "";
        if (img.startsWith("//")) img = `https:${img}`;
        metaByKey.set(key, { title, img });
      }
    }

    const titleByKey = new Map();
    const rawTitleId = parseJsonObj(obj.ysc_title_id);
    if (rawTitleId) {
      for (const [k, v] of Object.entries(rawTitleId)) {
        const valKey = typeof v === "string" ? normalizeChannelKey(v) : "";
        if (valKey.startsWith("/channel/") && k.trim() && !titleByKey.has(valKey)) {
          titleByKey.set(valKey, k.trim());
          continue;
        }
        const keyAsCid = normalizeChannelKey(k);
        if (keyAsCid.startsWith("/channel/") && typeof v === "string" && v.trim() && !titleByKey.has(keyAsCid)) {
          titleByKey.set(keyAsCid, v.trim());
        }
      }
    }

    const membershipsByKey = new Map();
    for (const [colKey, targetId] of targetIdByColKey.entries()) {
      const list = obj[colKey];
      if (!Array.isArray(list)) continue;
      for (const rawCid of list) {
        if (typeof rawCid !== "string") continue;
        const key = normalizeChannelKey(rawCid);
        if (!key) continue;
        let mems = membershipsByKey.get(key);
        if (!mems) {
          mems = [];
          membershipsByKey.set(key, mems);
        }
        if (!mems.includes(targetId)) mems.push(targetId);
      }
    }

    const channels = {};
    for (const [key, memberships] of membershipsByKey.entries()) {
      const meta = metaByKey.get(key);
      const fallbackName = key.replace(/^\/(?:channel\/|c\/|user\/)?/, "");
      const name = meta?.title || titleByKey.get(key) || fallbackName;
      const rec = { key, name, memberships, updatedAt: ts };
      if (key.startsWith("/channel/")) rec.channelId = key;
      else if (key.startsWith("/@")) rec.handle = key;
      if (meta?.img) rec.avatar = meta.img;
      channels[key] = rec;
    }

    return normalizeState({ version: 1, updatedAt: ts, groups, channels, tombstones: {} }, ts);
  };

  const parseIncomingJson = (input, fallbackTs) => {
    const obj = typeof input === "string" ? JSON.parse(input) : input;
    if (!isPlainObj(obj)) throw new Error("无效的分组 JSON 格式");
    if ("ysc_collection" in obj && typeof obj.version !== "number") {
      return convertPocketTubeJson(obj, fallbackTs);
    }
    for (const k of Object.keys(obj)) {
      if (!ALLOWED_IMPORT_KEYS.has(k)) throw new Error(`包含未识别的字段：${k}`);
    }
    if ("version" in obj && obj.version !== 1) {
      throw new Error(`不支持的分组文件版本：${obj.version}`);
    }
    if (!("groups" in obj) && !("channels" in obj)) {
      throw new Error("缺少 groups 或 channels 字段");
    }
    if ("updatedAt" in obj && (!Number.isFinite(obj.updatedAt) || obj.updatedAt < 0)) {
      throw new Error("无效的 updatedAt 时间戳");
    }
    if ("groups" in obj) {
      if (!Array.isArray(obj.groups)) throw new Error("groups 必须为数组");
      for (const g of obj.groups) {
        if (!isPlainObj(g) || typeof g.name !== "string" || !g.name.trim()) {
          throw new Error("存在无效的分组条目（缺少 name）");
        }
        for (const gk of Object.keys(g)) {
          if (!ALLOWED_GROUP_KEYS.has(gk)) throw new Error(`分组包含未识别的字段：${gk}`);
        }
        if ("keywords" in g) {
          if (!Array.isArray(g.keywords) || !g.keywords.every((k) => typeof k === "string")) {
            throw new Error("分组 keywords 必须为字符串数组");
          }
        }
        if ("subgroups" in g) {
          if (!Array.isArray(g.subgroups)) throw new Error("subgroups 必须为数组");
          for (const s of g.subgroups) {
            if (!isPlainObj(s) || typeof s.name !== "string" || !s.name.trim()) {
              throw new Error("存在无效的子分组条目（缺少 name）");
            }
            for (const sk of Object.keys(s)) {
              if (!ALLOWED_SUBGROUP_KEYS.has(sk)) throw new Error(`子分组包含未识别的字段：${sk}`);
            }
            if ("keywords" in s) {
              if (!Array.isArray(s.keywords) || !s.keywords.every((k) => typeof k === "string")) {
                throw new Error("子分组 keywords 必须为字符串数组");
              }
            }
          }
        }
      }
    }
    if ("channels" in obj) {
      if (!isPlainObj(obj.channels)) throw new Error("channels 必须为对象");
      for (const [k, ch] of Object.entries(obj.channels)) {
        if (!isPlainObj(ch) || !Array.isArray(ch.memberships) || !normalizeChannelKey(ch.key || k)) {
          throw new Error("存在无效的频道条目");
        }
        for (const ck of Object.keys(ch)) {
          if (!ALLOWED_CHANNEL_KEYS.has(ck)) throw new Error(`频道包含未识别的字段：${ck}`);
        }
      }
    }
    if ("tombstones" in obj) {
      if (!isPlainObj(obj.tombstones)) throw new Error("tombstones 必须为对象");
      for (const v of Object.values(obj.tombstones)) {
        if (!Number.isFinite(v) || v <= 0) throw new Error("存在无效的墓碑时间戳");
      }
    }
    return normalizeState(obj, fallbackTs);
  };

  const importJson = (input) =>
    enqueue(() => {
      const incoming = parseIncomingJson(input, Date.now());
      return commitLocalMerge(incoming, { isOwn: true, pushSync: true });
    });

  // Second-layer local file sync via IndexedDB + File System Access API.
  const openDb = () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

  const idbPut = async (handle) => {
    const storable = globalThis.__yttFilePicker?.serialize ? globalThis.__yttFilePicker.serialize(handle) : handle;
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(storable, IDB_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  };

  const idbGet = async () => {
    try {
      const db = await openDb();
      try {
        const raw = await new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
          req.onsuccess = () => resolve(req.result ?? null);
          req.onerror = () => reject(req.error);
        });
        if (!raw) return null;
        return globalThis.__yttFilePicker?.deserialize ? globalThis.__yttFilePicker.deserialize(raw) : raw;
      } finally {
        db.close();
      }
    } catch {
      return null;
    }
  };

  const idbDelete = async () => {
    try {
      const db = await openDb();
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).delete(IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    } catch {
      // ignore if IndexedDB is unavailable
    }
  };

  const getPicker = (kind) => {
    if (globalThis.__yttFilePicker?.[kind]) return globalThis.__yttFilePicker[kind];
    if (typeof window === "undefined") return null;
    const fn = kind === "open" ? window.showOpenFilePicker : window.showSaveFilePicker;
    return typeof fn === "function" ? fn.bind(window) : null;
  };

  const supportsFileSync = () => Boolean(getPicker("open") && getPicker("save"));

  const getBoundFileInfo = async () => {
    const handle = await idbGet();
    return handle ? { name: handle.name || "yt-tweaks-groups.json", handle } : null;
  };

  const writeHandle = async (handle, state) => {
    const writable = await handle.createWritable();
    await writable.write(await exportJson(state));
    await writable.close();
  };

  const ensureReadPermission = async (handle, interactive) => {
    let perm = handle.queryPermission ? await handle.queryPermission({ mode: "read" }) : "granted";
    if (perm === "granted") return true;
    if (!interactive || !handle.requestPermission) return false;
    perm = await handle.requestPermission({ mode: "readwrite" });
    if (perm === "granted") return true;
    perm = await handle.requestPermission({ mode: "read" });
    return perm === "granted";
  };

  const syncHandle = async (handle, { interactive = false, preloadedText, preloadedMtime } = {}) => {
    const name = handle.name || "yt-tweaks-groups.json";
    if (preloadedText === undefined) {
      if (!(await ensureReadPermission(handle, interactive))) {
        return { synced: false, reason: "permission", name };
      }
    }

    let text = preloadedText;
    let mtime = preloadedMtime;
    if (text === undefined) {
      const file = await handle.getFile();
      text = (await file.text()).trim();
      mtime = file.lastModified || Date.now();
    }

    const incoming = text ? parseIncomingJson(text, mtime || Date.now()) : null;
    const local = await load();
    const merged = incoming ? mergeStates(local, incoming) : local;

    const pulled = !statesEqual(local, merged);
    const saved = pulled ? await enqueue(() => commitLocalMerge(merged, { isOwn: true, pushSync: true })) : local;

    let wrote = false;
    let pendingWrite = false;
    const needsWrite = !incoming || !statesEqual(incoming, saved);
    if (needsWrite) {
      let writePerm = handle.queryPermission ? await handle.queryPermission({ mode: "readwrite" }) : "granted";
      if (writePerm !== "granted" && interactive && handle.requestPermission) {
        writePerm = await handle.requestPermission({ mode: "readwrite" });
      }
      if (writePerm === "granted") {
        await writeHandle(handle, saved);
        wrote = true;
      } else {
        pendingWrite = true;
      }
    }

    return {
      synced: !pendingWrite,
      reason: pendingWrite ? "write-permission" : undefined,
      name,
      state: saved,
      pulled,
      wrote,
      pendingWrite,
    };
  };

  const syncWithBoundFile = async ({ interactive = false } = {}) => {
    const handle = await idbGet();
    if (!handle) return { synced: false, reason: "unbound" };
    return syncHandle(handle, { interactive });
  };

  const bindExistingFile = async () => {
    const open = getPicker("open");
    if (!open) throw new Error("当前浏览器不支持本地文件绑定");
    const [handle] = await open({
      multiple: false,
      types: [{ description: "JSON", accept: { "application/json": [".json"] } }],
    });
    if (!handle) return null;

    // Validate the file before persisting the binding or writing anything back.
    if (!(await ensureReadPermission(handle, true))) {
      throw new Error("未获得文件读取权限");
    }
    const file = await handle.getFile();
    const text = (await file.text()).trim();
    const mtime = file.lastModified || Date.now();
    if (text) parseIncomingJson(text, mtime);

    await idbPut(handle);
    return syncHandle(handle, { interactive: true, preloadedText: text, preloadedMtime: mtime });
  };

  const bindNewFile = async () => {
    const save = getPicker("save");
    if (!save) throw new Error("当前浏览器不支持本地文件绑定");
    const handle = await save({
      suggestedName: "yt-tweaks-groups.json",
      types: [{ description: "JSON", accept: { "application/json": [".json"] } }],
    });
    if (!handle) return null;
    const state = await load();
    await writeHandle(handle, state);
    await idbPut(handle);
    return { synced: true, name: handle.name || "yt-tweaks-groups.json", state, pulled: false, wrote: true, pendingWrite: false };
  };

  const unbindFile = () => idbDelete();

  // Live updates across tabs and browser sync.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") {
      if (SYNC_ERROR_KEY in changes) {
        storedSyncError = typeof changes[SYNC_ERROR_KEY].newValue === "string" ? changes[SYNC_ERROR_KEY].newValue : null;
      }
      if (LOCAL_KEY in changes) {
        const rawNew = changes[LOCAL_KEY].newValue;
        if (rawNew === undefined) {
          ownState = null;
          ownStateAt = 0;
          clearTimeout(handleLearnTimer);
          handleLearnTimer = 0;
          pendingHandlePairs.clear();
          notify(emptyState());
          return;
        }
        const incoming = normalizeState(rawNew);
        if (ownState && Date.now() - ownStateAt < 15000) {
          const reconciled = mergeStates(incoming, ownState);
          if (!statesEqual(incoming, reconciled)) {
            enqueue(() => commitLocalMerge(reconciled, { isOwn: true, pushSync: true }));
            return;
          }
          ownState = reconciled;
        }
        notify(incoming);
      }
      return;
    }
    if (area === "sync") {
      const keys = Object.keys(changes);
      const relevant = keys.some((k) => k === SYNC_META_KEY || CHUNK_KEY_RE.test(k));
      if (!relevant) return;
      if (changes[SYNC_META_KEY]?.newValue?.w === writerId && keys.every((k) => k === SYNC_META_KEY || CHUNK_KEY_RE.test(k))) {
        return;
      }
      // Ignore pure stale-chunk removals (no meta change, all changed chunks deleted).
      if (!(SYNC_META_KEY in changes) && keys.every((k) => CHUNK_KEY_RE.test(k) && changes[k].newValue === undefined)) {
        return;
      }
      clearTimeout(syncPullTimer);
      syncPullTimer = setTimeout(() => {
        load();
      }, 60);
    }
  });

  const subscribe = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  const flushSync = async () => {
    if (handleLearnTimer || pendingHandlePairs.size > 0) await flushLearnedHandles();
    await mutationQueue;
    if (syncLoop) await syncLoop;
  };

  globalThis.YTTGroups = {
    LOCAL_KEY,
    SYNC_ERROR_KEY,
    SYNC_META_KEY,
    SYNC_CHUNK_PREFIX,
    normalizeChannelKey,
    normalizeChannelTitle,
    emptyState,
    normalizeState,
    mergeStates,
    convertPocketTubeJson,
    encodeSyncShards,
    readSync,
    load,
    getLocal: readLocal,
    getCached: () => cachedState,
    getSyncError,
    flushSync,
    subscribe,
    findChannel,
    findTarget,
    getGroupChannels,
    getFilterKeys,
    getHandlelessTitleMap,
    getChannelLabel,
    getTargetKeywords,
    buildTopicMatcher,
    buildDirectionQueries,
    createGroup,
    renameGroup,
    deleteGroup,
    moveGroup,
    toggleGroupCollapsed,
    createSubgroup,
    renameSubgroup,
    deleteSubgroup,
    moveSubgroup,
    setTargetKeywords,
    addTargetKeyword,
    removeTargetKeyword,
    setChannelMembership,
    removeChannelFromScope,
    moveChannelWithinGroup,
    batchAddChannelsToTarget,
    learnChannelHandles,
    exportJson,
    importJson,
    supportsFileSync,
    getBoundFileInfo,
    bindExistingFile,
    bindNewFile,
    unbindFile,
    syncWithBoundFile,
  };
})();
