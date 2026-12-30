// Native-feeling channel assignment controls and left-sidebar group tree on youtube.com:
//   - assign pill button & compact popover on Watch, Channel, and /feed/channels pages
//   - two-level group tree with inline CRUD in the left sidebar (#ytt-guide-groups)
//   - clicking a sidebar group opens the exclusive #ytt-group-workspace managed by groups-view.js
(() => {
  const CHANNEL_LINK_SEL = 'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]';
  const SVG_NS = "http://www.w3.org/2000/svg";

  let state = YTTGroups.emptyState();
  let openMenu = null; // { anchorBtn, channelInfo, addingSubgroupFor }
  let menuEl = null;
  let manageMode = false;
  let addingGroup = false;
  let addingSubgroupFor = null;
  let renaming = null; // { id, parentId }
  let pendingDeleteId = null;
  let lastSidebarSig = "";
  let rafQueued = false;

  const stopTypingKeys = (input) => {
    for (const evt of ["keydown", "keyup", "keypress"]) {
      input.addEventListener(evt, (e) => { if (e.key !== "Escape") e.stopPropagation(); });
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

  const buildRenameInput = (className, currentName, onFinish) => {
    const input = el("input", { type: "text", className, value: currentName, maxLength: 40 });
    stopTypingKeys(input);
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      await onFinish(save, input.value.trim());
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
    return input;
  };

  const avatarNode = (avatar, name, cls) =>
    avatar
      ? el("img", { className: cls, src: avatar, alt: "", loading: "lazy" })
      : el("span", { className: `${cls} ${cls}-fallback`, textContent: (name || "?").trim().slice(0, 1).toUpperCase() });

  const getGuideSubscribedChannels = () => {
    const out = [];
    const seen = new Set();
    const guide = document.querySelector("ytd-guide-renderer #sections");
    if (!guide) return out;
    for (const link of guide.querySelectorAll(CHANNEL_LINK_SEL)) {
      if (link.closest("#ytt-guide-groups")) continue;
      const key = YTTGroups.normalizeChannelKey(link.getAttribute("href") || "");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const name = link.querySelector("yt-formatted-string.title, .title")?.textContent?.trim() || link.getAttribute("title")?.trim() || link.textContent?.trim() || "";
      const avatar = link.querySelector("img")?.getAttribute("src") || "";
      const info = buildChannelInfo({ key, name, avatar });
      if (info) out.push(info);
    }
    return out;
  };

  globalThis.YTTUi = { el, stopTypingKeys, folderIcon, buildChannelInfo, buildRenameInput, avatarNode, getGuideSubscribedChannels };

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
          if (openMenu?.anchorBtn === btn) closeMenu();
          else openPopover(btn, btn._yttChannel);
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
    if (menuEl) { menuEl.remove(); menuEl = null; }
  };

  const positionMenu = (menu, anchorBtn) => {
    const rect = anchorBtn.getBoundingClientRect();
    const mw = menu.offsetWidth || 260;
    const mh = menu.offsetHeight || 220;
    let left = Math.max(8, Math.min(rect.left, window.innerWidth - mw - 8));
    let top = rect.bottom + 6;
    if (top + mh > window.innerHeight - 8 && rect.top - mh - 6 >= 8) top = rect.top - mh - 6;
    else if (top + mh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mh - 8);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };

  const buildPopoverForm = (formClass, inputClass, placeholder, onSubmit) => {
    const inp = el("input", { type: "text", className: inputClass, placeholder, maxLength: 40 });
    stopTypingKeys(inp);
    return el(
      "form",
      {
        className: formClass,
        onSubmit: async (e) => {
          e.preventDefault();
          const name = inp.value.trim();
          if (!name) return;
          inp.value = "";
          await onSubmit(name);
          renderMenuContents();
        },
      },
      inp,
      el("button", { type: "submit", className: "ytt-menu-submit", textContent: "+" }),
    );
  };

  const renderMenuContents = () => {
    if (!openMenu || !menuEl) return;
    const { anchorBtn, channelInfo } = openMenu;
    const ch = YTTGroups.findChannel(state, channelInfo);
    const memberships = new Set(ch ? ch.memberships : []);

    const list = el("div", { className: "ytt-menu-list" });
    if (state.groups.length === 0) {
      list.append(el("div", { className: "ytt-menu-empty", textContent: "还没有分组，在下方新建" }));
    } else {
      for (const g of state.groups) {
        const cb = el("input", {
          type: "checkbox",
          checked: memberships.has(g.id),
          dataset: { targetId: g.id },
          onChange: () => YTTGroups.setChannelMembership(channelInfo, g.id, cb.checked),
        });
        list.append(
          el(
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
          ),
        );
        if (openMenu.addingSubgroupFor === g.id) {
          list.append(
            buildPopoverForm("ytt-menu-sub-form", "ytt-menu-inline-input", "新建子分组…", async (name) => {
              openMenu.addingSubgroupFor = null;
              const { subgroup } = await YTTGroups.createSubgroup(g.id, name);
              if (subgroup) await YTTGroups.setChannelMembership(channelInfo, subgroup.id, true);
            }),
          );
        }
        for (const s of g.subgroups) {
          const scb = el("input", {
            type: "checkbox",
            checked: memberships.has(s.id),
            dataset: { targetId: s.id },
            onChange: () => YTTGroups.setChannelMembership(channelInfo, s.id, scb.checked),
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

    const createForm = buildPopoverForm("ytt-menu-create", "ytt-menu-create-input", "新建分组…", async (name) => {
      const { group } = await YTTGroups.createGroup(name);
      if (group) await YTTGroups.setChannelMembership(channelInfo, group.id, true);
    });
    menuEl.replaceChildren(
      el("div", { className: "ytt-menu-header" }, el("span", { className: "ytt-menu-title", textContent: channelInfo.name })),
      list,
      createForm,
    );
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
    if (!key) { if (existing) existing.remove(); return; }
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
    const hm = meta ? /(?:^|[\s•·|])(@[^\s•·|/]+)/.exec(meta.textContent || "") : null;
    if (hm) handleText = hm[1];
    const headerRoot = browse.querySelector("yt-page-header-view-model, ytd-c4-tabbed-header-renderer, #channel-header");
    const linkKey = YTTGroups.normalizeChannelKey(headerRoot?.querySelector(CHANNEL_LINK_SEL)?.getAttribute("href") || "");
    const key = pathKey || YTTGroups.normalizeChannelKey(handleText) || linkKey;
    if (!key) return null;
    const name = browse.querySelector("yt-page-header-view-model h1, ytd-c4-tabbed-header-renderer #channel-name, #channel-header #channel-name")?.textContent?.replace(/\s+/g, " ").trim() || "";
    const avatar = browse.querySelector("yt-page-header-view-model img, ytd-c4-tabbed-header-renderer #avatar img, #channel-header #avatar img")?.getAttribute("src") || "";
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
    const container = modern?.querySelector(".ytFlexibleActionsViewModelActionRow") || modern || browse.querySelector("ytd-c4-tabbed-header-renderer #buttons, #channel-header #buttons");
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
      const key = YTTGroups.normalizeChannelKey(row.querySelector(`a#main-link[href], ${CHANNEL_LINK_SEL}`)?.getAttribute("href") || "");
      if (!key) continue;
      const info = buildChannelInfo({
        key,
        name: row.querySelector("ytd-channel-name #text, ytd-channel-name, #channel-title, #text")?.textContent?.trim() || "",
        avatar: row.querySelector("#avatar img, yt-img-shadow img, img")?.getAttribute("src") || "",
      });
      const buttons = info && (row.querySelector("#buttons") || row.querySelector("#subscribe-button")?.parentElement);
      if (!buttons) continue;
      const existing = buttons.querySelector(":scope > .ytt-group-btn");
      if (existing) { updateAssignButton(existing, info); continue; }
      const btn = createAssignButton(info, true);
      const sub = buttons.querySelector("#subscribe-button");
      if (sub && sub.parentElement === buttons) sub.insertAdjacentElement("afterend", btn);
      else buttons.append(btn);
    }
  };

  // ---- Left sidebar two-level group tree (#ytt-guide-groups) ----------------------------

  const getActiveWorkspaceId = () => globalThis.YTTGroupsView?.getActiveWorkspaceId?.() || "";
  // Clicking the group that is already open leaves its workspace and goes back to Home.
  const toggleWorkspace = (id) => {
    const view = globalThis.YTTGroupsView;
    if (!view) return;
    if (getActiveWorkspaceId() === id) view.closeWorkspace();
    else view.openWorkspace(id);
  };

  const sidebarSignature = () =>
    JSON.stringify({
      u: state.updatedAt,
      g: state.groups,
      cm: Object.values(state.channels).map((x) => `${x.key}:${x.memberships.join(",")}`),
      a: getActiveWorkspaceId(),
      m: manageMode,
      ag: addingGroup,
      as: addingSubgroupFor,
      r: renaming,
      d: pendingDeleteId,
    });

  const buildSidebarForm = (cls, placeholder, onSubmit, onCancel) => {
    const input = el("input", { type: "text", className: "ytt-guide-input", placeholder, maxLength: 40 });
    stopTypingKeys(input);
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } });
    return el(
      "form",
      {
        className: `ytt-guide-form ${cls}`,
        onSubmit: async (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          input.value = "";
          await onSubmit(name);
          mountAndRenderSidebar(true);
        },
      },
      input,
      el("button", { type: "submit", className: "ytt-guide-submit", textContent: "添加" }),
    );
  };

  const mountAndRenderSidebar = (force = false) => {
    const sections = document.querySelector("ytd-guide-renderer #sections");
    if (!sections) return;

    let root = sections.querySelector("#ytt-guide-groups");
    if (!root) {
      root = el("div", { id: "ytt-guide-groups", className: "ytt-guide-section" });
      force = true;
    }
    // Sit right below the 首页 entry; re-placed whenever YouTube re-renders the guide.
    const homeLink = [...sections.querySelectorAll('a[href="/"]')].find((a) => !root.contains(a));
    const homeEntry = homeLink ? homeLink.closest("ytd-guide-entry-renderer") || homeLink : null;
    if (homeEntry) {
      if (root.previousElementSibling !== homeEntry) homeEntry.after(root);
    } else if (root.parentElement !== sections) {
      sections.prepend(root);
    }

    if (!force && root.querySelector('input[type="text"]:focus')?.value) return;
    const sig = sidebarSignature();
    if (!force && sig === lastSidebarSig) return;
    lastSidebarSig = sig;
    const activeWsId = getActiveWorkspaceId();

    const makeOpBtn = (props) => el("button", { type: "button", className: "ytt-op-btn", ...props });
    const buildRowOps = ({ id, parentId, index, total, onAddSub, onMove, onDelete, deleteTitle }) => {
      const isDel = pendingDeleteId === id;
      return el(
        "div",
        { className: "ytt-guide-row-ops" },
        onAddSub ? makeOpBtn({ title: "添加子分组", textContent: "+", onClick: (e) => { e.stopPropagation(); onAddSub(); } }) : null,
        makeOpBtn({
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
        makeOpBtn({ title: "上移", textContent: "↑", disabled: index === 0, onClick: (e) => { e.stopPropagation(); pendingDeleteId = null; onMove(-1); } }),
        makeOpBtn({ title: "下移", textContent: "↓", disabled: index === total - 1, onClick: (e) => { e.stopPropagation(); pendingDeleteId = null; onMove(1); } }),
        makeOpBtn({
          className: isDel ? "ytt-op-btn ytt-op-danger ytt-danger-confirm" : "ytt-op-btn ytt-op-danger",
          title: isDel ? "再次点击确认删除" : deleteTitle,
          textContent: isDel ? "确认?" : "×",
          onClick: (e) => {
            e.stopPropagation();
            if (pendingDeleteId === id) { pendingDeleteId = null; onDelete(); }
            else { pendingDeleteId = id; mountAndRenderSidebar(true); }
          },
        }),
      );
    };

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
            if (!manageMode) { addingSubgroupFor = null; renaming = null; pendingDeleteId = null; }
            mountAndRenderSidebar(true);
          },
        }),
      ),
    );

    const list = el("div", { className: "ytt-guide-list" });
    if (state.groups.length === 0) {
      list.append(el("div", { className: "ytt-guide-empty", textContent: "暂无分组，点击 + 新建" }));
    } else {
      state.groups.forEach((g, gi) => {
        const count = YTTGroups.getGroupChannels(state, g.id).length;
        const hasSubs = g.subgroups.length > 0;
        const isRen = renaming?.id === g.id && !renaming.parentId;
        const row = el(
          "div",
          { className: activeWsId === g.id ? "ytt-guide-item ytt-active" : "ytt-guide-item", dataset: { groupId: g.id } },
          el("button", {
            type: "button",
            className: hasSubs ? "ytt-guide-chevron" : "ytt-guide-chevron ytt-chevron-empty",
            title: g.collapsed ? "展开子分组" : "折叠子分组",
            "aria-expanded": hasSubs ? String(!g.collapsed) : undefined,
            textContent: hasSubs ? (g.collapsed ? "▸" : "▾") : "",
            onClick: (e) => { e.stopPropagation(); if (hasSubs) YTTGroups.toggleGroupCollapsed(g.id); },
          }),
          isRen
            ? buildRenameInput("ytt-guide-rename-input", g.name, async (save, next) => {
                renaming = null;
                if (save && next && next !== g.name) await YTTGroups.renameGroup(g.id, next);
                mountAndRenderSidebar(true);
              })
            : el(
                "button",
                { type: "button", className: "ytt-guide-main", onClick: () => toggleWorkspace(g.id) },
                el("span", { className: "ytt-guide-name", textContent: g.name }),
                el("span", { className: "ytt-guide-count", textContent: String(count) }),
              ),
          manageMode && !isRen
            ? buildRowOps({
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
                onMove: (d) => YTTGroups.moveGroup(g.id, d),
                onDelete: () => YTTGroups.deleteGroup(g.id),
              })
            : null,
        );
        list.append(row);

        if (addingSubgroupFor === g.id) {
          list.append(
            buildSidebarForm(
              "ytt-guide-sub-form",
              "新建子分组…",
              async (name) => { addingSubgroupFor = null; await YTTGroups.createSubgroup(g.id, name); },
              () => { addingSubgroupFor = null; mountAndRenderSidebar(true); },
            ),
          );
        }

        if (!g.collapsed && hasSubs) {
          const subList = el("div", { className: "ytt-guide-sublist" });
          g.subgroups.forEach((s, si) => {
            const sCount = YTTGroups.getGroupChannels(state, s.id).length;
            const sRen = renaming?.id === s.id && renaming.parentId === g.id;
            subList.append(
              el(
                "div",
                {
                  className: activeWsId === s.id ? "ytt-guide-item ytt-guide-subitem ytt-active" : "ytt-guide-item ytt-guide-subitem",
                  dataset: { subgroupId: s.id, parentGroupId: g.id },
                },
                sRen
                  ? buildRenameInput("ytt-guide-rename-input", s.name, async (save, next) => {
                      renaming = null;
                      if (save && next && next !== s.name) await YTTGroups.renameSubgroup(g.id, s.id, next);
                      mountAndRenderSidebar(true);
                    })
                  : el(
                      "button",
                      { type: "button", className: "ytt-guide-main", onClick: () => toggleWorkspace(s.id) },
                      el("span", { className: "ytt-guide-name", textContent: s.name }),
                      el("span", { className: "ytt-guide-count", textContent: String(sCount) }),
                    ),
                manageMode && !sRen
                  ? buildRowOps({
                      id: s.id,
                      parentId: g.id,
                      index: si,
                      total: g.subgroups.length,
                      deleteTitle: "删除子分组",
                      onMove: (d) => YTTGroups.moveSubgroup(g.id, s.id, d),
                      onDelete: () => YTTGroups.deleteSubgroup(g.id, s.id),
                    })
                  : null,
              ),
            );
          });
          list.append(subList);
        }
      });
    }

    root.replaceChildren(
      ...[
        header,
        addingGroup
          ? buildSidebarForm(
              "ytt-guide-create-form",
              "新建分组…",
              async (name) => { addingGroup = false; await YTTGroups.createGroup(name); },
              () => { addingGroup = false; mountAndRenderSidebar(true); },
            )
          : null,
        list,
      ].filter(Boolean),
    );
  };

  // ---- Reconciliation & observers -------------------------------------------------------

  const reconcileAll = () => {
    rafQueued = false;
    mountWatchButton();
    mountChannelButton();
    mountChannelsListButtons();
    mountAndRenderSidebar();
    if (openMenu) {
      if (!openMenu.anchorBtn.isConnected) closeMenu();
      else updateAssignButton(openMenu.anchorBtn, openMenu.channelInfo);
    }
  };

  const scheduleReconcile = () => {
    if (rafQueued) return;
    rafQueued = true;
    requestAnimationFrame(reconcileAll);
  };

  const isOwnNode = (node) => {
    const elNode = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(elNode?.closest?.(".ytt-group-menu, #ytt-guide-groups, .ytt-group-btn, .ytt-native-chip, #ytt-direction-stage, #ytt-group-workspace"));
  };

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (!isOwnNode(r.target)) { scheduleReconcile(); return; }
    }
  });

  document.addEventListener("click", (e) => {
    if (openMenu && !menuEl?.contains(e.target) && !openMenu.anchorBtn.contains(e.target)) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !openMenu) return;
    e.stopPropagation();
    if (openMenu.addingSubgroupFor) { openMenu.addingSubgroupFor = null; renderMenuContents(); return; }
    const anchor = openMenu.anchorBtn;
    closeMenu();
    anchor.focus();
  });
  window.addEventListener("resize", () => { if (openMenu && menuEl) positionMenu(menuEl, openMenu.anchorBtn); });
  window.addEventListener("yt-navigate-start", closeMenu);
  window.addEventListener("yt-navigate-finish", () => { closeMenu(); scheduleReconcile(); });
  for (const evt of ["yt-page-data-updated"]) {
    window.addEventListener(evt, scheduleReconcile);
    document.addEventListener(evt, scheduleReconcile);
  }
  document.addEventListener("yt-navigate-finish", scheduleReconcile);
  document.addEventListener("ytt:workspace-change", () => mountAndRenderSidebar(true));

  YTTGroups.subscribe((next) => {
    state = next;
    if (openMenu && menuEl && !menuEl.querySelector('input[type="text"]:focus')?.value) renderMenuContents();
    reconcileAll();
  });

  const boot = () => {
    if (document.body) observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "href"] });
    YTTGroups.load().then((loaded) => { state = loaded; reconcileAll(); });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
