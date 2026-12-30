// Native-feeling two-level channel grouping UI on youtube.com:
//   - assign pill button & compact dropdown on Watch, Channel, and /feed/channels pages
//   - two-level group tree with inline management in the left sidebar (ytd-guide-renderer)
//   - unified persistent top group tab bar, topic-expanded Home filtering, and bounded auto-pagination
(() => {
  const SESSION_FILTER_KEY = "ytt-active-group-filter";
  const CHANNEL_LINK_SEL = 'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]';
  const NON_AUTHOR_ANCESTOR_SEL = "h3, #video-title, #video-title-link, .yt-lockup-metadata-view-model__title, #description-text";
  const TITLE_SEL = "#video-title, .yt-lockup-metadata-view-model__title, h3";
  const FALLBACK_AUTHOR_SEL = "ytd-channel-name #text, ytd-channel-name, .yt-content-metadata-view-model__metadata-text";
  const FEED_ITEM_SEL = "ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-video-renderer";
  const TARGET_VISIBLE_COUNT = 16;
  const MAX_PUMP_BATCHES = 6;
  const PUMP_INTERVAL_MS = 450;
  const MAX_STALL_TICKS = 2;
  const MAX_AUTO_TAGS_DISPLAY = 24;
  const SVG_NS = "http://www.w3.org/2000/svg";

  let state = YTTGroups.emptyState();
  let stateLoaded = false;
  let activeFilterId = "";
  try {
    activeFilterId = sessionStorage.getItem(SESSION_FILTER_KEY) || "";
  } catch {
    activeFilterId = "";
  }

  // UI state kept across DOM re-renders.
  let openMenu = null; // { anchorBtn, channelInfo, addingSubgroupFor }
  let menuEl = null;
  let manageMode = false;
  let addingGroup = false;
  let addingSubgroupFor = null;
  let renaming = null; // { id, parentId }
  let pendingDeleteId = null;
  let channelsDrawerOpen = false;
  let keywordsDrawerOpen = false;
  const feedModeOverrides = { home: null, subscriptions: null };
  let lastSidebarSig = "";
  let lastFilterBarSig = "";
  let lastFilterBarActiveId = "";
  let lastFilterMetaText = "";
  let lastVisibleCount = 0;
  let lastChannelCount = 0;
  let cachedMatcherState = null;
  let cachedMatcherTargetId = "";
  let cachedMatcher = null;
  let hasAppliedFilter = false;
  let rafQueued = false;

  // Bounded auto-continuation pump state.
  let pumpTimer = 0;
  let pumpSeq = 0;
  let isPumping = false;
  let pumpBatches = 0;
  let pumpStallTicks = 0;
  let pumpLastTotalCards = 0;
  let pumpLastTriggerAt = 0;
  let pumpBudgetExhausted = false;
  let lastPumpKey = "";

  const setActiveFilter = (id) => {
    const next = id || "";
    if (next !== activeFilterId) {
      channelsDrawerOpen = false;
      keywordsDrawerOpen = false;
    }
    activeFilterId = next;
    try {
      if (activeFilterId) sessionStorage.setItem(SESSION_FILTER_KEY, activeFilterId);
      else sessionStorage.removeItem(SESSION_FILTER_KEY);
    } catch {
      // ignore storage errors in restricted frames
    }
  };

  const stopTypingKeys = (input) => {
    for (const evt of ["keydown", "keyup", "keypress"]) {
      input.addEventListener(evt, (e) => {
        if (e.key !== "Escape") e.stopPropagation();
      });
    }
  };

  const el = (tag, props, ...children) => {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "className") node.className = v;
        else if (k === "textContent") node.textContent = v;
        else if (k === "dataset") Object.assign(node.dataset, v);
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) node.setAttribute(k, "");
        else node.setAttribute(k, String(v));
      }
    }
    for (const child of children) {
      if (child !== undefined && child !== null && child !== false) node.append(child);
    }
    return node;
  };

  const folderIcon = () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "ytt-icon");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", "M1.75 3A1.75 1.75 0 0 0 0 4.75v6.5C0 12.216.784 13 1.75 13h12.5A1.75 1.75 0 0 0 16 11.25v-5A1.75 1.75 0 0 0 14.25 4.5H8.31l-1.15-1.15A1.25 1.25 0 0 0 6.276 3H1.75Zm0 1.25h4.42l1.25 1.25c.234.234.552.366.884.366h5.946c.276 0 .5.224.5.5v4.884a.5.5 0 0 1-.5.5H1.75a.5.5 0 0 1-.5-.5V4.75a.5.5 0 0 1 .5-.5Z");
    svg.append(path);
    return svg;
  };

  const buildChannelInfo = ({ key, handle, channelId, name, avatar }) => {
    const normKey = YTTGroups.normalizeChannelKey(key || handle || channelId || "");
    const normHandle = YTTGroups.normalizeChannelKey(handle || "");
    const normCid = YTTGroups.normalizeChannelKey(channelId || "");
    const primary = normKey || normHandle || normCid;
    if (!primary) return null;
    const cleanName = (name || "").replace(/\s+/g, " ").trim() || primary.replace(/^\/(?:channel\/|c\/|user\/)?/, "");
    return {
      key: primary,
      handle: normHandle.startsWith("/@") ? normHandle : primary.startsWith("/@") ? primary : "",
      channelId: normCid.startsWith("/channel/") ? normCid : primary.startsWith("/channel/") ? primary : "",
      name: cleanName,
      avatar: avatar || "",
    };
  };

  // ---- Assign pill button & popover dropdown --------------------------------------------

  const updateAssignButton = (btn, info) => {
    btn._yttChannel = info;
    const ch = YTTGroups.findChannel(state, info);
    const assigned = Boolean(ch && ch.memberships.length > 0);
    const label = YTTGroups.getChannelLabel(state, info);
    if (btn.dataset.yttChannelKey !== info.key) btn.dataset.yttChannelKey = info.key;
    btn.toggleAttribute("data-ytt-assigned", assigned);
    btn.setAttribute("aria-expanded", openMenu?.anchorBtn === btn ? "true" : "false");
    const span = btn.querySelector(".ytt-group-btn-label");
    if (span && span.textContent !== label) span.textContent = label;
    btn.title = assigned ? `频道分组：${label}` : "将频道加入分组";
  };

  const createAssignButton = (info, compact = false) => {
    const btn = el(
      "button",
      {
        type: "button",
        className: compact ? "ytt-group-btn ytt-group-btn-compact" : "ytt-group-btn",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        onClick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (openMenu?.anchorBtn === btn) {
            closeMenu();
          } else {
            openPopover(btn, btn._yttChannel);
          }
        },
      },
      folderIcon(),
      el("span", { className: "ytt-group-btn-label" }),
    );
    updateAssignButton(btn, info);
    return btn;
  };

  const closeMenu = () => {
    if (openMenu?.anchorBtn) openMenu.anchorBtn.setAttribute("aria-expanded", "false");
    openMenu = null;
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
  };

  const positionMenu = (menu, anchorBtn) => {
    const rect = anchorBtn.getBoundingClientRect();
    const mw = menu.offsetWidth || 260;
    const mh = menu.offsetHeight || 220;
    let left = rect.left;
    if (left + mw > window.innerWidth - 8) left = window.innerWidth - mw - 8;
    if (left < 8) left = 8;
    let top = rect.bottom + 6;
    if (top + mh > window.innerHeight - 8 && rect.top - mh - 6 >= 8) {
      top = rect.top - mh - 6;
    } else if (top + mh > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - mh - 8);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };

  const renderMenuContents = () => {
    if (!openMenu || !menuEl) return;
    const { anchorBtn, channelInfo } = openMenu;
    const ch = YTTGroups.findChannel(state, channelInfo);
    const memberships = new Set(ch ? ch.memberships : []);

    menuEl.replaceChildren();
    menuEl.append(
      el("div", { className: "ytt-menu-header" }, el("span", { className: "ytt-menu-title", textContent: channelInfo.name })),
    );

    const list = el("div", { className: "ytt-menu-list" });
    if (state.groups.length === 0) {
      list.append(el("div", { className: "ytt-menu-empty", textContent: "还没有分组，在下方新建" }));
    } else {
      for (const g of state.groups) {
        const cb = el("input", {
          type: "checkbox",
          checked: memberships.has(g.id),
          dataset: { targetId: g.id },
          onChange: async () => {
            await YTTGroups.setChannelMembership(channelInfo, g.id, cb.checked);
          },
        });
        const row = el(
          "div",
          { className: "ytt-menu-row", dataset: { groupId: g.id } },
          el("label", { className: "ytt-menu-check" }, cb, el("span", { className: "ytt-menu-name", textContent: g.name })),
          el("button", {
            type: "button",
            className: "ytt-menu-sub-add",
            title: "添加子分组",
            textContent: "+",
            onClick: (e) => {
              e.stopPropagation();
              openMenu.addingSubgroupFor = openMenu.addingSubgroupFor === g.id ? null : g.id;
              renderMenuContents();
              menuEl?.querySelector(".ytt-menu-inline-input")?.focus();
            },
          }),
        );
        list.append(row);

        if (openMenu.addingSubgroupFor === g.id) {
          const subInput = el("input", {
            type: "text",
            className: "ytt-menu-inline-input",
            placeholder: "新建子分组…",
            maxLength: 40,
          });
          stopTypingKeys(subInput);
          const submitSub = async (e) => {
            e.preventDefault();
            const name = subInput.value.trim();
            if (!name) return;
            subInput.value = "";
            openMenu.addingSubgroupFor = null;
            const { subgroup } = await YTTGroups.createSubgroup(g.id, name);
            if (subgroup) await YTTGroups.setChannelMembership(channelInfo, subgroup.id, true);
            renderMenuContents();
          };
          list.append(
            el(
              "form",
              { className: "ytt-menu-sub-form", onSubmit: submitSub },
              subInput,
              el("button", { type: "submit", className: "ytt-menu-submit", textContent: "+" }),
            ),
          );
        }

        for (const s of g.subgroups) {
          const scb = el("input", {
            type: "checkbox",
            checked: memberships.has(s.id),
            dataset: { targetId: s.id },
            onChange: async () => {
              await YTTGroups.setChannelMembership(channelInfo, s.id, scb.checked);
            },
          });
          list.append(
            el(
              "div",
              { className: "ytt-menu-row ytt-menu-sub", dataset: { subgroupId: s.id } },
              el("label", { className: "ytt-menu-check" }, scb, el("span", { className: "ytt-menu-name", textContent: s.name })),
            ),
          );
        }
      }
    }
    menuEl.append(list);

    const newInput = el("input", {
      type: "text",
      className: "ytt-menu-create-input",
      placeholder: "新建分组…",
      maxLength: 40,
    });
    stopTypingKeys(newInput);
    const createForm = el(
      "form",
      {
        className: "ytt-menu-create",
        onSubmit: async (e) => {
          e.preventDefault();
          const name = newInput.value.trim();
          if (!name) return;
          newInput.value = "";
          const { group } = await YTTGroups.createGroup(name);
          if (group) await YTTGroups.setChannelMembership(channelInfo, group.id, true);
          renderMenuContents();
        },
      },
      newInput,
      el("button", { type: "submit", className: "ytt-menu-submit", textContent: "+" }),
    );
    menuEl.append(createForm);

    positionMenu(menuEl, anchorBtn);
  };

  const openPopover = (anchorBtn, channelInfo) => {
    closeMenu();
    if (!channelInfo) return;
    openMenu = { anchorBtn, channelInfo, addingSubgroupFor: null };
    anchorBtn.setAttribute("aria-expanded", "true");
    menuEl = el("div", { className: "ytt-group-menu", role: "menu" });
    menuEl.addEventListener("click", (e) => e.stopPropagation());
    // Append inside ytd-app so YouTube's --yt-spec-* theme variables resolve properly.
    (document.querySelector("ytd-app") || document.body).append(menuEl);
    renderMenuContents();
  };

  // ---- Mount assign buttons on Watch, Channel, and /feed/channels -----------------------

  const maybeLearnDirectHandle = (info) => {
    if (!info?.channelId || !info?.handle) return;
    const known = YTTGroups.findChannel(state, info.channelId);
    if (known && !known.handle && !YTTGroups.findChannel(state, info.handle)) {
      YTTGroups.learnChannelHandles([{ key: known.key, handle: info.handle }]);
    }
  };

  const mountWatchButton = () => {
    const owner = document.querySelector("ytd-watch-metadata #owner");
    if (!owner || owner.closest("[hidden]")) return;
    const link = owner.querySelector(`ytd-channel-name a[href], #channel-name a[href], ${CHANNEL_LINK_SEL}`);
    const key = YTTGroups.normalizeChannelKey(link?.getAttribute("href") || "");
    const existing = owner.querySelector(":scope > .ytt-group-btn");
    if (!key) {
      if (existing) existing.remove();
      return;
    }
    let handle = "";
    let channelId = "";
    for (const a of owner.querySelectorAll(CHANNEL_LINK_SEL)) {
      const k = YTTGroups.normalizeChannelKey(a.getAttribute("href") || "");
      if (!handle && k.startsWith("/@")) handle = k;
      else if (!channelId && k.startsWith("/channel/")) channelId = k;
    }
    const name = owner.querySelector("ytd-channel-name a, #channel-name a")?.textContent?.trim() || link?.textContent?.trim() || "";
    const avatar = owner.querySelector("yt-img-shadow img, #avatar img")?.getAttribute("src") || "";
    const info = buildChannelInfo({ key, handle, channelId, name, avatar });
    if (!info) return;
    maybeLearnDirectHandle(info);

    if (existing) {
      updateAssignButton(existing, info);
      if (openMenu?.anchorBtn === existing) {
        if (openMenu.channelInfo.key !== info.key) closeMenu();
        else openMenu.channelInfo = info;
      }
      return;
    }
    const btn = createAssignButton(info);
    const sub = owner.querySelector("#subscribe-button");
    if (sub && sub.parentElement === owner) sub.insertAdjacentElement("afterend", btn);
    else owner.append(btn);
  };

  const extractChannelPageInfo = (browse) => {
    const pathKey = YTTGroups.normalizeChannelKey(location.pathname);
    let handleText = "";
    const meta = browse.querySelector("yt-content-metadata-view-model, #channel-handle");
    if (meta) {
      const m = /(?:^|[\s•·|])(@[^\s•·|/]+)/.exec(meta.textContent || "");
      if (m) handleText = m[1];
    }
    const headerRoot = browse.querySelector("yt-page-header-view-model, ytd-c4-tabbed-header-renderer, #channel-header");
    const headerLink = headerRoot ? headerRoot.querySelector(CHANNEL_LINK_SEL) : null;
    const linkKey = YTTGroups.normalizeChannelKey(headerLink?.getAttribute("href") || "");
    const key = pathKey || YTTGroups.normalizeChannelKey(handleText) || linkKey;
    if (!key) return null;

    const name =
      browse.querySelector("yt-page-header-view-model h1, ytd-c4-tabbed-header-renderer #channel-name, #channel-header #channel-name")?.textContent?.replace(/\s+/g, " ").trim() || "";
    const avatar =
      browse.querySelector("yt-page-header-view-model img, ytd-c4-tabbed-header-renderer #avatar img, #channel-header #avatar img")?.getAttribute("src") || "";
    return buildChannelInfo({
      key,
      handle: pathKey.startsWith("/@") ? pathKey : handleText,
      channelId: pathKey.startsWith("/channel/") ? pathKey : linkKey.startsWith("/channel/") ? linkKey : "",
      name,
      avatar,
    });
  };

  const mountChannelButton = () => {
    const browse = document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden])');
    if (!browse) return;
    const info = extractChannelPageInfo(browse);
    if (!info) return;
    maybeLearnDirectHandle(info);

    const modern = browse.querySelector("yt-page-header-view-model yt-flexible-actions-view-model");
    const container =
      modern?.querySelector(".ytFlexibleActionsViewModelActionRow") ||
      modern ||
      browse.querySelector("ytd-c4-tabbed-header-renderer #buttons, #channel-header #buttons");
    if (!container) return;

    const existing = container.querySelector(":scope > .ytt-group-btn");
    if (existing) {
      updateAssignButton(existing, info);
      if (openMenu?.anchorBtn === existing && openMenu.channelInfo.key !== info.key) closeMenu();
      return;
    }
    container.append(createAssignButton(info));
  };

  const mountChannelsListButtons = () => {
    if (!location.pathname.startsWith("/feed/channels")) return;
    for (const row of document.querySelectorAll("ytd-channel-renderer")) {
      if (row.closest("[hidden]")) continue;
      const link = row.querySelector(`a#main-link[href], ${CHANNEL_LINK_SEL}`);
      const key = YTTGroups.normalizeChannelKey(link?.getAttribute("href") || "");
      if (!key) continue;
      const name = row.querySelector("ytd-channel-name #text, ytd-channel-name, #channel-title, #text")?.textContent?.trim() || "";
      const avatar = row.querySelector("#avatar img, yt-img-shadow img, img")?.getAttribute("src") || "";
      const info = buildChannelInfo({ key, name, avatar });
      if (!info) continue;

      const buttons = row.querySelector("#buttons") || row.querySelector("#subscribe-button")?.parentElement;
      if (!buttons) continue;
      const existing = buttons.querySelector(":scope > .ytt-group-btn");
      if (existing) {
        updateAssignButton(existing, info);
        continue;
      }
      const btn = createAssignButton(info, true);
      const sub = buttons.querySelector("#subscribe-button");
      if (sub && sub.parentElement === buttons) sub.insertAdjacentElement("afterend", btn);
      else buttons.append(btn);
    }
  };

  // ---- Left sidebar group tree (#ytt-guide-groups) --------------------------------------

  const getActiveFeedInfo = () => {
    if (location.pathname.startsWith("/feed/subscriptions")) {
      const browse = document.querySelector('ytd-browse[page-subtype="subscriptions"]:not([hidden])');
      return browse ? { browse, feedType: "subscriptions" } : null;
    }
    if (location.pathname === "/") {
      const browse = document.querySelector('ytd-browse[page-subtype="home"]:not([hidden])');
      return browse ? { browse, feedType: "home" } : null;
    }
    return null;
  };

  const getActiveFeedBrowse = () => getActiveFeedInfo()?.browse || null;

  const getFeedMode = (feedType) => feedModeOverrides[feedType] || (feedType === "home" ? "topic" : "channels");

  const getCachedTopicMatcher = (targetId) => {
    if (cachedMatcherState !== state || cachedMatcherTargetId !== targetId || !cachedMatcher) {
      cachedMatcherState = state;
      cachedMatcherTargetId = targetId;
      cachedMatcher = YTTGroups.buildTopicMatcher(state, targetId);
    }
    return cachedMatcher;
  };

  const selectSidebarFilter = (targetId) => {
    if (activeFilterId === targetId) {
      setActiveFilter("");
      reconcileFeedAndSidebar();
      return;
    }
    setActiveFilter(targetId);
    if (getActiveFeedBrowse()) {
      reconcileFeedAndSidebar();
      return;
    }
    // Not on Home or Subscriptions: navigate to Subscriptions while keeping filter in sessionStorage.
    const subsLink = document.querySelector('ytd-guide-renderer a[href="/feed/subscriptions"], ytd-mini-guide-renderer a[href="/feed/subscriptions"]');
    if (subsLink) subsLink.click();
    else location.assign("/feed/subscriptions");
  };

  const sidebarSignature = () =>
    JSON.stringify({
      u: state.updatedAt,
      g: state.groups,
      c: Object.keys(state.channels).length,
      cm: Object.values(state.channels).map((x) => `${x.key}:${x.memberships.join(",")}`),
      a: activeFilterId,
      m: manageMode,
      ag: addingGroup,
      as: addingSubgroupFor,
      r: renaming,
      d: pendingDeleteId,
    });

  const mountAndRenderSidebar = (force = false) => {
    const sections = document.querySelector("ytd-guide-renderer #sections");
    if (!sections) return;

    let root = sections.querySelector(":scope > #ytt-guide-groups");
    if (!root) {
      root = el("div", { id: "ytt-guide-groups", className: "ytt-guide-section" });
      const guideSections = [...sections.children].filter((node) => node.matches("ytd-guide-section-renderer"));
      const subsSection = guideSections.find((sec, idx) => idx > 0 && sec.querySelector('a[href="/feed/subscriptions"], a[href="/feed/channels"]'));
      const anchor = subsSection || guideSections[1] || null;
      if (anchor) sections.insertBefore(root, anchor);
      else sections.append(root);
      force = true;
    }

    if (!force) {
      // Do not clobber an active sidebar inline input while the user is typing.
      const typing = root.querySelector('input[type="text"]:focus');
      if (typing && typing.value) return;
    }

    const sig = sidebarSignature();
    if (!force && sig === lastSidebarSig) return;
    lastSidebarSig = sig;

    root.replaceChildren();

    // Header: title + "+" create + "管理" toggle.
    const header = el(
      "div",
      { className: "ytt-guide-header" },
      el("span", { className: "ytt-guide-title", textContent: "频道分组" }),
      el(
        "div",
        { className: "ytt-guide-actions" },
        el("button", {
          type: "button",
          className: "ytt-guide-icon-btn ytt-guide-add-btn",
          title: "新建分组",
          textContent: "+",
          onClick: () => {
            addingGroup = !addingGroup;
            addingSubgroupFor = null;
            renaming = null;
            pendingDeleteId = null;
            mountAndRenderSidebar(true);
            root.querySelector(".ytt-guide-create-form input")?.focus();
          },
        }),
        el("button", {
          type: "button",
          className: manageMode ? "ytt-guide-text-btn ytt-guide-manage-btn ytt-on" : "ytt-guide-text-btn ytt-guide-manage-btn",
          textContent: manageMode ? "完成" : "管理",
          onClick: () => {
            manageMode = !manageMode;
            if (!manageMode) {
              addingSubgroupFor = null;
              renaming = null;
              pendingDeleteId = null;
            }
            mountAndRenderSidebar(true);
          },
        }),
      ),
    );
    root.append(header);

    if (addingGroup) {
      const input = el("input", {
        type: "text",
        className: "ytt-guide-input",
        placeholder: "新建分组…",
        maxLength: 40,
      });
      stopTypingKeys(input);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          addingGroup = false;
          mountAndRenderSidebar(true);
        }
      });
      root.append(
        el(
          "form",
          {
            className: "ytt-guide-form ytt-guide-create-form",
            onSubmit: async (e) => {
              e.preventDefault();
              const name = input.value.trim();
              if (!name) return;
              input.value = "";
              addingGroup = false;
              await YTTGroups.createGroup(name);
              mountAndRenderSidebar(true);
            },
          },
          input,
          el("button", { type: "submit", className: "ytt-guide-submit", textContent: "添加" }),
        ),
      );
    }

    const buildRenameInput = (currentName, onSave) => {
      const input = el("input", { type: "text", className: "ytt-guide-rename-input", value: currentName, maxLength: 40 });
      stopTypingKeys(input);
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const nextName = input.value.trim();
        renaming = null;
        if (save && nextName && nextName !== currentName) await onSave(nextName);
        mountAndRenderSidebar(true);
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
      return input;
    };

    const buildRowOps = ({ id, parentId, index, total, onAddSub, onMove, onDelete, deleteTitle }) => {
      const isDelConfirm = pendingDeleteId === id;
      const ops = [];
      if (onAddSub) {
        ops.push(
          el("button", {
            type: "button",
            className: "ytt-op-btn",
            title: "添加子分组",
            textContent: "+",
            onClick: (e) => {
              e.stopPropagation();
              onAddSub();
            },
          }),
        );
      }
      ops.push(
        el("button", {
          type: "button",
          className: "ytt-op-btn",
          title: "重命名",
          textContent: "✎",
          onClick: (e) => {
            e.stopPropagation();
            renaming = { id, parentId };
            pendingDeleteId = null;
            mountAndRenderSidebar(true);
            const inp = root.querySelector(".ytt-guide-rename-input");
            inp?.focus();
            inp?.select();
          },
        }),
        el("button", {
          type: "button",
          className: "ytt-op-btn",
          title: "上移",
          textContent: "↑",
          disabled: index === 0,
          onClick: (e) => {
            e.stopPropagation();
            pendingDeleteId = null;
            onMove(-1);
          },
        }),
        el("button", {
          type: "button",
          className: "ytt-op-btn",
          title: "下移",
          textContent: "↓",
          disabled: index === total - 1,
          onClick: (e) => {
            e.stopPropagation();
            pendingDeleteId = null;
            onMove(1);
          },
        }),
        el("button", {
          type: "button",
          className: isDelConfirm ? "ytt-op-btn ytt-op-danger ytt-danger-confirm" : "ytt-op-btn ytt-op-danger",
          title: isDelConfirm ? "再次点击确认删除" : deleteTitle,
          textContent: isDelConfirm ? "确认?" : "×",
          onClick: (e) => {
            e.stopPropagation();
            if (pendingDeleteId === id) {
              pendingDeleteId = null;
              onDelete();
            } else {
              pendingDeleteId = id;
              mountAndRenderSidebar(true);
            }
          },
        }),
      );
      return el("div", { className: "ytt-guide-row-ops" }, ...ops);
    };

    const list = el("div", { className: "ytt-guide-list" });
    if (state.groups.length === 0) {
      list.append(el("div", { className: "ytt-guide-empty", textContent: "暂无分组，点击 + 新建" }));
    } else {
      state.groups.forEach((g, gi) => {
        const count = YTTGroups.getGroupChannels(state, g.id).length;
        const hasSubs = g.subgroups.length > 0;
        const isRenaming = renaming?.id === g.id && !renaming.parentId;
        const row = el("div", {
          className: activeFilterId === g.id ? "ytt-guide-item ytt-active" : "ytt-guide-item",
          dataset: { groupId: g.id },
        });

        row.append(
          el("button", {
            type: "button",
            className: hasSubs ? "ytt-guide-chevron" : "ytt-guide-chevron ytt-chevron-empty",
            title: g.collapsed ? "展开子分组" : "折叠子分组",
            "aria-expanded": hasSubs ? String(!g.collapsed) : undefined,
            textContent: hasSubs ? (g.collapsed ? "▸" : "▾") : "",
            onClick: (e) => {
              e.stopPropagation();
              if (hasSubs) YTTGroups.toggleGroupCollapsed(g.id);
            },
          }),
        );

        if (isRenaming) {
          row.append(buildRenameInput(g.name, (nextName) => YTTGroups.renameGroup(g.id, nextName)));
        } else {
          row.append(
            el(
              "button",
              { type: "button", className: "ytt-guide-main", onClick: () => selectSidebarFilter(g.id) },
              el("span", { className: "ytt-guide-name", textContent: g.name }),
              el("span", { className: "ytt-guide-count", textContent: String(count) }),
            ),
          );
        }

        if (manageMode && !isRenaming) {
          row.append(
            buildRowOps({
              id: g.id,
              parentId: null,
              index: gi,
              total: state.groups.length,
              deleteTitle: "删除分组",
              onAddSub: () => {
                addingSubgroupFor = addingSubgroupFor === g.id ? null : g.id;
                pendingDeleteId = null;
                mountAndRenderSidebar(true);
                root.querySelector(".ytt-guide-sub-form input")?.focus();
              },
              onMove: (delta) => YTTGroups.moveGroup(g.id, delta),
              onDelete: () => YTTGroups.deleteGroup(g.id),
            }),
          );
        }

        list.append(row);

        if (addingSubgroupFor === g.id) {
          const sInput = el("input", { type: "text", className: "ytt-guide-input", placeholder: "新建子分组…", maxLength: 40 });
          stopTypingKeys(sInput);
          sInput.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              addingSubgroupFor = null;
              mountAndRenderSidebar(true);
            }
          });
          list.append(
            el(
              "form",
              {
                className: "ytt-guide-form ytt-guide-sub-form",
                onSubmit: async (e) => {
                  e.preventDefault();
                  const name = sInput.value.trim();
                  if (!name) return;
                  sInput.value = "";
                  addingSubgroupFor = null;
                  await YTTGroups.createSubgroup(g.id, name);
                  mountAndRenderSidebar(true);
                },
              },
              sInput,
              el("button", { type: "submit", className: "ytt-guide-submit", textContent: "添加" }),
            ),
          );
        }

        if (!g.collapsed && g.subgroups.length > 0) {
          const subList = el("div", { className: "ytt-guide-sublist" });
          g.subgroups.forEach((s, si) => {
            const sCount = YTTGroups.getGroupChannels(state, s.id).length;
            const sRenaming = renaming?.id === s.id && renaming.parentId === g.id;
            const sRow = el("div", {
              className: activeFilterId === s.id ? "ytt-guide-item ytt-guide-subitem ytt-active" : "ytt-guide-item ytt-guide-subitem",
              dataset: { subgroupId: s.id, parentGroupId: g.id },
            });

            if (sRenaming) {
              sRow.append(buildRenameInput(s.name, (nextName) => YTTGroups.renameSubgroup(g.id, s.id, nextName)));
            } else {
              sRow.append(
                el(
                  "button",
                  { type: "button", className: "ytt-guide-main", onClick: () => selectSidebarFilter(s.id) },
                  el("span", { className: "ytt-guide-name", textContent: s.name }),
                  el("span", { className: "ytt-guide-count", textContent: String(sCount) }),
                ),
              );
            }

            if (manageMode && !sRenaming) {
              sRow.append(
                buildRowOps({
                  id: s.id,
                  parentId: g.id,
                  index: si,
                  total: g.subgroups.length,
                  deleteTitle: "删除子分组",
                  onMove: (delta) => YTTGroups.moveSubgroup(g.id, s.id, delta),
                  onDelete: () => YTTGroups.deleteSubgroup(g.id, s.id),
                }),
              );
            }

            subList.append(sRow);
          });
          list.append(subList);
        }
      });
    }
    root.append(list);
  };

  // ---- Real-time feed filtering, persistent top tab bar, & continuation pump ------------

  const clearHiddenAttributes = (scope = document) => {
    for (const node of scope.querySelectorAll("[data-ytt-group-hidden]")) {
      node.removeAttribute("data-ytt-group-hidden");
    }
    for (const node of scope.querySelectorAll("[data-ytt-topic-match]")) {
      node.removeAttribute("data-ytt-topic-match");
    }
  };

  const removeFilterBars = (keepBar = null) => {
    for (const bar of document.querySelectorAll(".ytt-filter-bar")) {
      if (bar !== keepBar) bar.remove();
    }
  };

  const hasActiveContinuation = (browse) => {
    if (!browse) return false;
    for (const cont of browse.querySelectorAll("ytd-continuation-item-renderer")) {
      if (!cont.closest("[hidden]")) return true;
    }
    return false;
  };

  const formatFilterMeta = (visibleCount, channelCount, pumping) =>
    `显示 ${visibleCount} 个视频 · ${channelCount} 个频道${pumping ? " · 正在加载更多…" : ""}`;

  const updateFilterBarMetaInPlace = (browse, visibleCount, channelCount) => {
    lastVisibleCount = visibleCount;
    lastChannelCount = channelCount;
    const text = formatFilterMeta(visibleCount, channelCount, isPumping);
    if (text === lastFilterMetaText) return;
    const metaEl = (browse || document).querySelector(".ytt-filter-bar .ytt-filter-bar-meta");
    if (metaEl) {
      metaEl.textContent = text;
      lastFilterMetaText = text;
    }
  };

  const stopContinuationPump = (exhaust = false, browse = null) => {
    clearTimeout(pumpTimer);
    pumpTimer = 0;
    const wasPumping = isPumping;
    isPumping = false;
    if (exhaust) pumpBudgetExhausted = true;
    if (wasPumping) updateFilterBarMetaInPlace(browse, lastVisibleCount, lastChannelCount);
  };

  const resetContinuationPumpBudget = () => {
    clearTimeout(pumpTimer);
    pumpTimer = 0;
    isPumping = false;
    pumpBatches = 0;
    pumpStallTicks = 0;
    pumpLastTotalCards = 0;
    pumpLastTriggerAt = 0;
    pumpBudgetExhausted = false;
  };

  const triggerContinuationSignal = () => {
    document.documentElement.dataset.yttPumpContinuation = String(++pumpSeq);
  };

  const ensureFilterBarMounted = (browse) => {
    const richGrid = browse.querySelector("ytd-rich-grid-renderer");
    const gridContents = richGrid?.querySelector(":scope > #contents");
    const fallbackGrid = !gridContents ? browse.querySelector("ytd-rich-grid-renderer, ytd-section-list-renderer") : null;
    let bar = browse.querySelector(".ytt-filter-bar");
    if (!bar) {
      bar = el("div", { className: "ytt-filter-bar" });
      lastFilterBarSig = "";
      lastFilterMetaText = "";
    }
    // Place inside ytd-rich-grid-renderer right before #contents so the bar spans full grid
    // width below YouTube's fixed chip header without entering #contents.children.
    if (richGrid && gridContents) {
      if (bar.parentElement !== richGrid || bar.nextElementSibling !== gridContents) {
        richGrid.insertBefore(bar, gridContents);
      }
    } else if (fallbackGrid && fallbackGrid.parentElement) {
      if (bar.parentElement !== fallbackGrid.parentElement || bar.nextElementSibling !== fallbackGrid) {
        fallbackGrid.parentElement.insertBefore(bar, fallbackGrid);
      }
    } else if (bar.parentElement !== browse) {
      browse.prepend(bar);
    }
    removeFilterBars(bar);
    return bar;
  };

  const buildGroupTabs = (target) => {
    const tabs = [
      el("button", {
        type: "button",
        className: activeFilterId === "" ? "ytt-group-tab ytt-active" : "ytt-group-tab",
        dataset: { yttTabId: "" },
        "aria-pressed": String(activeFilterId === ""),
        textContent: "全部",
        onClick: () => {
          if (activeFilterId !== "") {
            setActiveFilter("");
            reconcileFeedAndSidebar();
          }
        },
      }),
    ];
    for (const g of state.groups) {
      const isActive = activeFilterId === g.id || target?.group.id === g.id;
      tabs.push(
        el("button", {
          type: "button",
          className: isActive ? "ytt-group-tab ytt-active" : "ytt-group-tab",
          dataset: { yttTabId: g.id },
          "aria-pressed": String(isActive),
          textContent: g.name,
          onClick: () => {
            setActiveFilter(activeFilterId === g.id ? "" : g.id);
            reconcileFeedAndSidebar();
          },
        }),
      );
    }
    return el("div", { className: "ytt-group-tabs", role: "tablist" }, ...tabs);
  };

  const renderFilterBar = (browse, target, visibleCount, feedType) => {
    const bar = ensureFilterBarMounted(browse);
    bar.classList.toggle("ytt-filter-bar-active", Boolean(target));

    if (!target) {
      const sig = JSON.stringify({
        view: "tabs",
        feedType,
        groups: state.groups.map((g) => `${g.id}:${g.name}`),
      });
      if (sig === lastFilterBarSig) return;
      const prevScrollLeft = bar.querySelector(".ytt-group-tabs")?.scrollLeft || 0;
      lastFilterBarSig = sig;
      lastFilterBarActiveId = "";
      lastFilterMetaText = "";
      const tabsEl = buildGroupTabs(null);
      bar.replaceChildren(tabsEl);
      if (prevScrollLeft > 0) tabsEl.scrollLeft = prevScrollLeft;
      return;
    }

    const channels = YTTGroups.getGroupChannels(state, activeFilterId);
    const parentGroup = target.group;
    const title = target.kind === "subgroup" ? `${parentGroup.name} / ${target.subgroup.name}` : parentGroup.name;
    const mode = getFeedMode(feedType);
    const targetCustomKeywords = YTTGroups.getTargetKeywords(state, activeFilterId);
    const matcher = getCachedTopicMatcher(activeFilterId);

    const sig = JSON.stringify({
      view: "active",
      feedType,
      mode,
      id: activeFilterId,
      title,
      groups: state.groups.map((g) => `${g.id}:${g.name}`),
      subs: parentGroup.subgroups.map((s) => `${s.id}:${s.name}`),
      chCount: channels.length,
      ch: channelsDrawerOpen ? channels.map((c) => `${c.key}:${c.name}:${c.avatar || ""}`) : null,
      kw: targetCustomKeywords,
      scopedKw: keywordsDrawerOpen ? matcher.customKeywords : null,
      autoKw: keywordsDrawerOpen ? matcher.autoTerms.slice(0, MAX_AUTO_TAGS_DISPLAY + 1) : null,
      chOpen: channelsDrawerOpen,
      kwOpen: keywordsDrawerOpen,
    });
    if (sig === lastFilterBarSig) {
      updateFilterBarMetaInPlace(browse, visibleCount, channels.length);
      return;
    }

    // Preserve active keyword input value and cursor across background state updates.
    let savedDraft = null;
    if (keywordsDrawerOpen && activeFilterId === lastFilterBarActiveId) {
      const prevInput = bar.querySelector(".ytt-keyword-input");
      if (prevInput) {
        savedDraft = {
          value: prevInput.value,
          focused: document.activeElement === prevInput,
          selStart: prevInput.selectionStart,
          selEnd: prevInput.selectionEnd,
        };
      }
    }

    lastFilterBarSig = sig;
    lastFilterBarActiveId = activeFilterId;

    const pills = [];
    if (parentGroup.subgroups.length > 0) {
      pills.push(
        el("button", {
          type: "button",
          className: activeFilterId === parentGroup.id ? "ytt-filter-pill ytt-active" : "ytt-filter-pill",
          textContent: `全部 ${parentGroup.name}`,
          onClick: () => {
            if (activeFilterId !== parentGroup.id) {
              setActiveFilter(parentGroup.id);
              reconcileFeedAndSidebar();
            }
          },
        }),
      );
      for (const s of parentGroup.subgroups) {
        pills.push(
          el("button", {
            type: "button",
            className: activeFilterId === s.id ? "ytt-filter-pill ytt-active" : "ytt-filter-pill",
            textContent: s.name,
            onClick: () => {
              if (activeFilterId !== s.id) {
                setActiveFilter(s.id);
                reconcileFeedAndSidebar();
              }
            },
          }),
        );
      }
    }

    const modeToggle = el(
      "div",
      { className: "ytt-mode-toggle", role: "group", "aria-label": "筛选模式" },
      el("button", {
        type: "button",
        className: mode === "topic" ? "ytt-mode-btn ytt-active" : "ytt-mode-btn",
        dataset: { yttMode: "topic" },
        textContent: "含同主题推荐",
        onClick: () => {
          if (getFeedMode(feedType) !== "topic") {
            feedModeOverrides[feedType] = "topic";
            lastFilterBarSig = "";
            applyFeedFilter();
          }
        },
      }),
      el("button", {
        type: "button",
        className: mode === "channels" ? "ytt-mode-btn ytt-active" : "ytt-mode-btn",
        dataset: { yttMode: "channels" },
        textContent: "仅组内频道",
        onClick: () => {
          if (getFeedMode(feedType) !== "channels") {
            feedModeOverrides[feedType] = "channels";
            lastFilterBarSig = "";
            applyFeedFilter();
          }
        },
      }),
    );

    const metaText = formatFilterMeta(visibleCount, channels.length, isPumping);
    lastVisibleCount = visibleCount;
    lastChannelCount = channels.length;
    lastFilterMetaText = metaText;

    const subbar = el(
      "div",
      { className: "ytt-filter-subbar" },
      el(
        "div",
        { className: "ytt-filter-bar-main" },
        el(
          "div",
          { className: "ytt-filter-bar-info" },
          el("span", { className: "ytt-filter-bar-title", textContent: title }),
          el("span", { className: "ytt-filter-bar-meta", textContent: metaText }),
        ),
        pills.length > 0 ? el("div", { className: "ytt-filter-pills" }, ...pills) : null,
        el(
          "div",
          { className: "ytt-filter-bar-actions" },
          modeToggle,
          el("button", {
            type: "button",
            className: keywordsDrawerOpen ? "ytt-filter-action ytt-active" : "ytt-filter-action",
            dataset: { yttAction: "toggle-keywords" },
            textContent: targetCustomKeywords.length > 0 ? `主题词 (${targetCustomKeywords.length})` : "主题词",
            onClick: () => {
              keywordsDrawerOpen = !keywordsDrawerOpen;
              if (keywordsDrawerOpen) channelsDrawerOpen = false;
              lastFilterBarSig = "";
              applyFeedFilter();
              if (keywordsDrawerOpen) bar.querySelector(".ytt-keyword-input")?.focus();
            },
          }),
          el("button", {
            type: "button",
            className: channelsDrawerOpen ? "ytt-filter-action ytt-active" : "ytt-filter-action",
            dataset: { yttAction: "toggle-channels" },
            textContent: `组内频道 (${channels.length})`,
            onClick: () => {
              channelsDrawerOpen = !channelsDrawerOpen;
              if (channelsDrawerOpen) keywordsDrawerOpen = false;
              lastFilterBarSig = "";
              applyFeedFilter();
            },
          }),
          el("button", {
            type: "button",
            className: "ytt-filter-action ytt-filter-clear",
            dataset: { yttAction: "clear-filter" },
            textContent: "清除筛选",
            onClick: () => {
              setActiveFilter("");
              reconcileFeedAndSidebar();
            },
          }),
        ),
      ),
    );

    const children = [buildGroupTabs(target), subbar];

    if (keywordsDrawerOpen) {
      const kwInput = el("input", {
        type: "text",
        className: "ytt-keyword-input",
        placeholder: "添加关键词或 /regex/i…",
        maxLength: 80,
      });
      stopTypingKeys(kwInput);
      const kwForm = el(
        "form",
        {
          className: "ytt-keyword-form",
          onSubmit: async (e) => {
            e.preventDefault();
            const kw = kwInput.value.trim();
            if (!kw) return;
            kwInput.value = "";
            await YTTGroups.addTargetKeyword(activeFilterId, kw);
          },
        },
        kwInput,
        el("button", { type: "submit", className: "ytt-keyword-submit", textContent: "+ 添加关键词" }),
      );

      const customChips = targetCustomKeywords.map((kw) =>
        el(
          "span",
          { className: "ytt-keyword-chip", dataset: { keyword: kw } },
          el("span", { className: "ytt-keyword-chip-text", textContent: kw }),
          el("button", {
            type: "button",
            className: "ytt-keyword-chip-remove",
            title: "删除关键词",
            textContent: "×",
            onClick: async () => {
              await YTTGroups.removeTargetKeyword(activeFilterId, kw);
            },
          }),
        ),
      );

      const ownSet = new Set(targetCustomKeywords);
      const inheritedCustom = matcher.customKeywords.filter((kw) => !ownSet.has(kw));
      const shownAuto = matcher.autoTerms.slice(0, MAX_AUTO_TAGS_DISPLAY);
      const extraAutoCount = matcher.autoTerms.length - shownAuto.length;

      const autoTags = [
        ...inheritedCustom.map((kw) => el("span", { className: "ytt-keyword-tag ytt-keyword-tag-inherited", textContent: kw })),
        ...shownAuto.map((term) => el("span", { className: "ytt-keyword-tag", textContent: term })),
      ];
      if (extraAutoCount > 0) {
        autoTags.push(el("span", { className: "ytt-keyword-tag ytt-keyword-tag-more", textContent: `+${extraAutoCount}` }));
      }

      const drawer = el(
        "div",
        { className: "ytt-filter-keywords" },
        el("div", { className: "ytt-keyword-row" }, kwForm, ...customChips),
        autoTags.length > 0
          ? el("div", { className: "ytt-keyword-auto" }, el("span", { className: "ytt-keyword-auto-label", textContent: "自动匹配词" }), ...autoTags)
          : el("div", { className: "ytt-keyword-auto" }, el("span", { className: "ytt-filter-empty", textContent: "暂无自动匹配词，可在上方添加自定义关键词或 /regex/i。" })),
      );
      children.push(drawer);
    }

    if (channelsDrawerOpen) {
      const drawer = el("div", { className: "ytt-filter-channels" });
      if (channels.length === 0) {
        drawer.append(el("span", { className: "ytt-filter-empty", textContent: "该分组暂无频道，可在视频播放页、频道页或订阅列表点击「分组」加入。" }));
      } else {
        for (const ch of channels) {
          const linkChildren = [];
          if (ch.avatar) {
            linkChildren.push(el("img", { className: "ytt-channel-chip-avatar", src: ch.avatar, alt: "" }));
          }
          linkChildren.push(el("span", { textContent: ch.name }));
          drawer.append(
            el(
              "div",
              { className: "ytt-channel-chip", dataset: { channelKey: ch.key } },
              el("a", { className: "ytt-channel-chip-link", href: ch.key }, ...linkChildren),
              el("button", {
                type: "button",
                className: "ytt-channel-chip-remove",
                title: "移出当前分组",
                textContent: "×",
                onClick: async () => {
                  await YTTGroups.removeChannelFromScope(ch.key, activeFilterId);
                },
              }),
            ),
          );
        }
      }
      children.push(drawer);
    }

    const prevScrollLeft = bar.querySelector(".ytt-group-tabs")?.scrollLeft || 0;
    bar.replaceChildren(...children);
    if (prevScrollLeft > 0) {
      const nextTabs = bar.querySelector(".ytt-group-tabs");
      if (nextTabs) nextTabs.scrollLeft = prevScrollLeft;
    }

    if (savedDraft) {
      const nextInput = bar.querySelector(".ytt-keyword-input");
      if (nextInput) {
        nextInput.value = savedDraft.value;
        if (savedDraft.focused) {
          nextInput.focus();
          if (typeof savedDraft.selStart === "number" && typeof savedDraft.selEnd === "number") {
            try {
              nextInput.setSelectionRange(savedDraft.selStart, savedDraft.selEnd);
            } catch {
              // ignore selection range errors
            }
          }
        }
      }
    }
  };

  const applyFeedFilter = ({ fromPumpTick = false } = {}) => {
    const target = activeFilterId ? YTTGroups.findTarget(state, activeFilterId) : null;
    if (stateLoaded && activeFilterId && !target) {
      setActiveFilter("");
    }
    const feed = getActiveFeedInfo();
    if (!feed || state.groups.length === 0) {
      resetContinuationPumpBudget();
      lastPumpKey = "";
      if (hasAppliedFilter || document.querySelector(".ytt-filter-bar")) {
        clearHiddenAttributes(document);
        removeFilterBars();
        lastFilterBarSig = "";
        lastFilterBarActiveId = "";
        lastFilterMetaText = "";
        hasAppliedFilter = false;
      }
      return;
    }

    const { browse, feedType } = feed;
    if (!target) {
      resetContinuationPumpBudget();
      lastPumpKey = "";
      if (hasAppliedFilter) {
        clearHiddenAttributes(document);
        hasAppliedFilter = false;
      }
      renderFilterBar(browse, null, 0, feedType);
      return;
    }

    hasAppliedFilter = true;

    // Ensure inactive browse containers don't keep stale group-hidden markers.
    for (const other of document.querySelectorAll("ytd-browse")) {
      if (other !== browse) clearHiddenAttributes(other);
    }

    const mode = getFeedMode(feedType);
    const allowedKeys = YTTGroups.getFilterKeys(state, activeFilterId);
    const handlelessTitleMap = YTTGroups.getHandlelessTitleMap(state, activeFilterId);
    const topicMatcher = mode === "topic" ? getCachedTopicMatcher(activeFilterId) : null;
    const learnedPairs = [];
    const matchedItems = [];
    let totalCards = 0;

    for (const item of browse.querySelectorAll(FEED_ITEM_SEL)) {
      if (item.matches("ytd-continuation-item-renderer")) continue;
      totalCards++;
      const authorLinks = [];
      for (const a of item.querySelectorAll(CHANNEL_LINK_SEL)) {
        if (!a.closest(NON_AUTHOR_ANCESTOR_SEL)) authorLinks.push(a);
      }
      let matchedByChannel = false;
      if (allowedKeys.size > 0) {
        for (const a of authorLinks) {
          const k = YTTGroups.normalizeChannelKey(a.getAttribute("href"));
          if (k && allowedKeys.has(k)) {
            matchedByChannel = true;
            break;
          }
        }
      }
      if (!matchedByChannel && handlelessTitleMap.size > 0) {
        for (const a of authorLinks) {
          const normTitle = YTTGroups.normalizeChannelTitle(a.textContent);
          if (!normTitle) continue;
          const candidates = handlelessTitleMap.get(normTitle);
          if (!candidates || candidates.length === 0) continue;
          const k = YTTGroups.normalizeChannelKey(a.getAttribute("href"));
          if (k && YTTGroups.findChannel(state, k)) continue;
          matchedByChannel = true;
          if (k.startsWith("/@") && candidates.length === 1) {
            learnedPairs.push({ key: candidates[0].key, handle: k, byTitle: true });
          }
          break;
        }
      }

      let matchedByTopic = false;
      if (!matchedByChannel && topicMatcher) {
        const titleText = item.querySelector(TITLE_SEL)?.textContent?.trim() || "";
        if (titleText && topicMatcher.matches(titleText)) {
          matchedByTopic = true;
        } else {
          for (const a of authorLinks) {
            const authorText = a.textContent?.trim() || "";
            if (authorText && topicMatcher.matches(authorText)) {
              matchedByTopic = true;
              break;
            }
          }
          if (!matchedByTopic) {
            const fallbackAuthor = item.querySelector(FALLBACK_AUTHOR_SEL)?.textContent?.trim() || "";
            if (fallbackAuthor && topicMatcher.matches(fallbackAuthor)) {
              matchedByTopic = true;
            }
          }
        }
      }

      const matched = matchedByChannel || matchedByTopic;
      item.toggleAttribute("data-ytt-group-hidden", !matched);
      item.toggleAttribute("data-ytt-topic-match", matchedByTopic);
      if (matched && !item.hasAttribute("data-ytt-blocked") && !item.hidden) {
        matchedItems.push(item);
      }
    }

    // Hide non-continuation shelves before measuring layout visibility so matched cards nested
    // inside hidden shelves never inflate visibleCount or prematurely halt auto-pagination.
    for (const shelf of browse.querySelectorAll("ytd-rich-section-renderer")) {
      const hasContinuation = Boolean(shelf.querySelector("ytd-continuation-item-renderer"));
      shelf.toggleAttribute("data-ytt-group-hidden", !hasContinuation);
    }
    for (const cont of browse.querySelectorAll("ytd-continuation-item-renderer[data-ytt-group-hidden]")) {
      cont.removeAttribute("data-ytt-group-hidden");
    }

    // Batch layout visibility reads after all DOM attribute writes so cards hidden directly by
    // content.css (Shorts, mixes, playlists, games) or via ancestor hidden shelves are excluded.
    let visibleCount = 0;
    for (const item of matchedItems) {
      if (item.getClientRects().length > 0) {
        visibleCount++;
      }
    }

    if (learnedPairs.length > 0) {
      YTTGroups.learnChannelHandles(learnedPairs);
    }

    // Bounded auto-continuation pump when filtered feed has fewer than TARGET_VISIBLE_COUNT videos.
    const scopedKeywordsSig = JSON.stringify(getCachedTopicMatcher(activeFilterId).customKeywords);
    const pumpKey = `${feedType}|${activeFilterId}|${mode}|${scopedKeywordsSig}`;
    if (pumpKey !== lastPumpKey) {
      lastPumpKey = pumpKey;
      resetContinuationPumpBudget();
    }

    const hasCont = hasActiveContinuation(browse);
    if (visibleCount >= TARGET_VISIBLE_COUNT) {
      stopContinuationPump(false, browse);
    } else if (!hasCont) {
      // Never exhaust budget merely because ytd-continuation-item-renderer hasn't mounted yet
      // or was temporarily swapped during a YouTube render cycle; stop with zero active timers.
      stopContinuationPump(false, browse);
    } else if (fromPumpTick) {
      pumpTimer = 0;
      if (isPumping) {
        if (totalCards > pumpLastTotalCards) {
          pumpLastTotalCards = totalCards;
          pumpStallTicks = 0;
        } else {
          pumpStallTicks++;
        }
        if (pumpStallTicks >= MAX_STALL_TICKS || pumpBatches >= MAX_PUMP_BATCHES) {
          stopContinuationPump(true, browse);
        } else {
          pumpBatches++;
          pumpLastTriggerAt = Date.now();
          triggerContinuationSignal();
          pumpTimer = setTimeout(() => applyFeedFilter({ fromPumpTick: true }), PUMP_INTERVAL_MS);
        }
      }
    } else if (!isPumping && !pumpBudgetExhausted) {
      if (pumpBatches >= MAX_PUMP_BATCHES) {
        pumpBudgetExhausted = true;
      } else {
        const elapsed = Date.now() - pumpLastTriggerAt;
        if (pumpBatches > 0 && elapsed < PUMP_INTERVAL_MS) {
          isPumping = true;
          pumpTimer = setTimeout(() => applyFeedFilter({ fromPumpTick: true }), PUMP_INTERVAL_MS - elapsed);
        } else {
          isPumping = true;
          pumpLastTotalCards = totalCards;
          pumpStallTicks = 0;
          pumpBatches++;
          pumpLastTriggerAt = Date.now();
          triggerContinuationSignal();
          pumpTimer = setTimeout(() => applyFeedFilter({ fromPumpTick: true }), PUMP_INTERVAL_MS);
        }
      }
    }

    renderFilterBar(browse, target, visibleCount, feedType);
  };

  // ---- Reconciliation & observers -------------------------------------------------------

  const syncActiveFilterValidity = () => {
    if (stateLoaded && activeFilterId && !YTTGroups.findTarget(state, activeFilterId)) {
      setActiveFilter("");
    }
  };

  const reconcileFeedAndSidebar = () => {
    syncActiveFilterValidity();
    mountAndRenderSidebar();
    applyFeedFilter();
  };

  const reconcileAll = () => {
    rafQueued = false;
    syncActiveFilterValidity();
    mountWatchButton();
    mountChannelButton();
    mountChannelsListButtons();
    mountAndRenderSidebar();
    applyFeedFilter();
    if (openMenu) {
      if (!openMenu.anchorBtn.isConnected) {
        closeMenu();
      } else {
        updateAssignButton(openMenu.anchorBtn, openMenu.channelInfo);
      }
    }
  };

  const scheduleReconcile = () => {
    if (rafQueued) return;
    rafQueued = true;
    requestAnimationFrame(reconcileAll);
  };

  const isOwnNode = (node) => {
    const elNode = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(elNode?.closest?.(".ytt-group-menu, #ytt-guide-groups, .ytt-filter-bar, .ytt-group-btn"));
  };

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (!isOwnNode(r.target)) {
        scheduleReconcile();
        return;
      }
    }
  });

  const htmlObserver = new MutationObserver(scheduleReconcile);

  const startObserver = () => {
    if (!document.body) return;
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "href", "data-ytt-blocked"],
    });
    htmlObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-ytt-hide-shorts", "data-ytt-hide-games", "data-ytt-hide-lists", "data-ytt-hide-shelves"],
    });
  };

  // Global dismissal & navigation listeners.
  document.addEventListener("click", (e) => {
    if (!openMenu) return;
    if (menuEl?.contains(e.target) || openMenu.anchorBtn.contains(e.target)) return;
    closeMenu();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !openMenu) return;
    e.stopPropagation();
    if (openMenu.addingSubgroupFor) {
      openMenu.addingSubgroupFor = null;
      renderMenuContents();
      return;
    }
    const anchor = openMenu.anchorBtn;
    closeMenu();
    anchor.focus();
  });

  window.addEventListener("resize", () => {
    if (openMenu && menuEl) positionMenu(menuEl, openMenu.anchorBtn);
  });

  // Reset continuation pump budget only on trusted user scroll near page bottom;
  // synthetic scroll events dispatched by grid.js must never bypass the 6-batch cap.
  window.addEventListener(
    "scroll",
    (e) => {
      if (!e.isTrusted) return;
      if (!activeFilterId || !pumpBudgetExhausted || isPumping) return;
      const browse = getActiveFeedBrowse();
      if (!browse || !hasActiveContinuation(browse)) return;
      const doc = document.documentElement;
      const nearBottom = window.scrollY + window.innerHeight >= (doc.scrollHeight || 0) - 900;
      if (!nearBottom) return;
      resetContinuationPumpBudget();
      applyFeedFilter();
    },
    { passive: true },
  );

  window.addEventListener("yt-navigate-start", () => {
    closeMenu();
    stopContinuationPump(false);
  });

  window.addEventListener("yt-navigate-finish", () => {
    closeMenu();
    scheduleReconcile();
  });

  window.addEventListener("yt-page-data-updated", scheduleReconcile);
  document.addEventListener("yt-navigate-finish", scheduleReconcile);
  document.addEventListener("yt-page-data-updated", scheduleReconcile);

  YTTGroups.subscribe((next) => {
    state = next;
    stateLoaded = true;
    if (openMenu && menuEl) {
      // Refresh popover when storage changes unless the user is actively typing text.
      const activeInput = menuEl.querySelector('input[type="text"]:focus');
      if (!activeInput || !activeInput.value) {
        renderMenuContents();
      }
    }
    reconcileAll();
  });

  const boot = () => {
    startObserver();
    YTTGroups.load().then((loaded) => {
      state = loaded;
      stateLoaded = true;
      reconcileAll();
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
