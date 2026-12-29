// The settings behind the toolbar icon. Every change is saved as it's made, since the popup
// can close at any moment, and open YouTube tabs pick it up without a reload.
const store = chrome.storage.local;

store.get(YTT_DEFAULTS).then((settings) => {
  for (const [key, value] of Object.entries(settings)) {
    const input = document.getElementById(key);
    if (key === "blockWords") {
      input.value = value.join("\n");
      input.addEventListener("input", () => store.set({ blockWords: [...new Set(input.value.split("\n").map((word) => word.trim()).filter(Boolean))] }));
    } else if (input.type === "checkbox") {
      input.checked = value;
      input.addEventListener("change", () => store.set({ [key]: input.checked }));
    } else {
      input.value = value;
      // As it's typed, like the words; a number on its way to one in range isn't one to keep.
      input.addEventListener("input", () => {
        const number = Number(input.value);
        if (!(number < input.min) && !(number > input.max)) store.set({ [key]: number });
      });
    }
  }
});

// Channel groups & dual-layer sync controls.
(() => {
  if (!globalThis.YTTGroups) return;
  const summaryEl = document.getElementById("groupsSummary");
  const statusEl = document.getElementById("syncStatus");
  const fileRow = document.getElementById("syncFileRow");
  const fileNameEl = document.getElementById("syncFileName");
  const bindOpenBtn = document.getElementById("bindOpenFile");
  const bindNewBtn = document.getElementById("bindNewFile");
  const syncNowBtn = document.getElementById("syncNow");
  const unbindBtn = document.getElementById("unbindFile");
  const importBtn = document.getElementById("importGroups");
  const exportBtn = document.getElementById("exportGroups");

  const setStatus = (msg) => {
    statusEl.textContent = msg;
  };

  const renderSummary = (state) => {
    const groupsCount = state.groups.length;
    const subCount = state.groups.reduce((n, g) => n + g.subgroups.length, 0);
    const channelCount = Object.keys(state.channels).length;
    if (groupsCount === 0 && channelCount === 0) {
      summaryEl.textContent = "暂无频道分组，可在 YouTube 侧栏或频道页创建。";
      return;
    }
    const subText = subCount > 0 ? `、${subCount} 个子分组` : "";
    summaryEl.textContent = `已建 ${groupsCount} 个分组${subText}，已归类 ${channelCount} 个频道`;
  };

  const renderFileControls = (bound) => {
    const supported = YTTGroups.supportsFileSync();
    if (!supported) {
      fileRow.hidden = true;
      bindOpenBtn.hidden = true;
      bindNewBtn.hidden = true;
      syncNowBtn.hidden = true;
      unbindBtn.hidden = true;
      return;
    }
    if (bound) {
      fileRow.hidden = false;
      fileNameEl.textContent = bound.name;
      bindOpenBtn.hidden = true;
      bindNewBtn.hidden = true;
      syncNowBtn.hidden = false;
      unbindBtn.hidden = false;
    } else {
      fileRow.hidden = true;
      fileNameEl.textContent = "";
      bindOpenBtn.hidden = false;
      bindNewBtn.hidden = false;
      syncNowBtn.hidden = true;
      unbindBtn.hidden = true;
    }
  };

  const describeSyncResult = (res, auto) => {
    const prefix = auto ? "已自动" : "已";
    if (res.pendingWrite || res.reason === "write-permission") {
      if (auto) {
        return res.pulled
          ? `已自动合并 ${res.name}，但本地变更未写回，请点击「立即同步」授权写入`
          : `有本地变更尚未写回 ${res.name}，请点击「立即同步」授权写入`;
      }
      return res.pulled
        ? `已合并 ${res.name}，但未获得写入权限，请重试授权`
        : `未获得 ${res.name} 写入权限，本地更改尚未写回，请重试`;
    }
    if (res.pulled && res.wrote) return `${prefix}双向合并并写回 ${res.name}`;
    if (res.pulled) return `${prefix}从 ${res.name} 合并更新`;
    if (res.wrote) return `${prefix}写回最新分组到 ${res.name}`;
    return `${res.name} 已是最新`;
  };

  const renderSyncErrorIfAny = async () => {
    const syncErr = await YTTGroups.getSyncError();
    if (syncErr) setStatus(`浏览器同步失败（仅本地保存）：${syncErr}`);
    return Boolean(syncErr);
  };

  bindOpenBtn.addEventListener("click", async () => {
    try {
      const res = await YTTGroups.bindExistingFile();
      if (!res) return;
      if (res.state) renderSummary(res.state);
      renderFileControls({ name: res.name });
      setStatus(describeSyncResult(res, false));
    } catch (err) {
      if (err?.name !== "AbortError") setStatus(`绑定失败：${err?.message || err}`);
    }
  });

  bindNewBtn.addEventListener("click", async () => {
    try {
      const res = await YTTGroups.bindNewFile();
      if (!res) return;
      renderSummary(res.state);
      renderFileControls({ name: res.name });
      setStatus(`已新建并绑定：${res.name}`);
    } catch (err) {
      if (err?.name !== "AbortError") setStatus(`新建失败：${err?.message || err}`);
    }
  });

  syncNowBtn.addEventListener("click", async () => {
    try {
      const res = await YTTGroups.syncWithBoundFile({ interactive: true });
      if (res.state) renderSummary(res.state);
      if (!res.synced) {
        if (res.reason === "write-permission") setStatus(describeSyncResult(res, false));
        else setStatus(res.reason === "permission" ? "未获得文件读取权限，请重试" : "尚未绑定同步文件");
        return;
      }
      setStatus(describeSyncResult(res, false));
    } catch (err) {
      if (err?.name !== "AbortError") setStatus(`同步失败：${err?.message || err}`);
    }
  });

  unbindBtn.addEventListener("click", async () => {
    await YTTGroups.unbindFile();
    renderFileControls(null);
    setStatus("已解除本地同步文件绑定");
  });

  importBtn.addEventListener("click", () => {
    // Create the file input dynamically so popup.html's settings inputs remain unchanged.
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".json,application/json";
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      if (!file) return;
      try {
        const merged = await YTTGroups.importJson(await file.text());
        renderSummary(merged);
        const syncErr = await YTTGroups.getSyncError();
        setStatus(syncErr ? `已导入 ${file.name}（仅本地保存，浏览器同步失败：${syncErr}）` : `已导入并合并：${file.name}`);
      } catch (err) {
        setStatus(`导入失败：${err?.message || err}`);
      }
    });
    picker.click();
  });

  exportBtn.addEventListener("click", async () => {
    const json = await YTTGroups.exportJson();
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "yt-tweaks-groups.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("已导出 yt-tweaks-groups.json");
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && YTTGroups.SYNC_ERROR_KEY in changes) {
      const msg = changes[YTTGroups.SYNC_ERROR_KEY].newValue;
      if (typeof msg === "string" && msg) setStatus(`浏览器同步失败（仅本地保存）：${msg}`);
    }
  });

  YTTGroups.subscribe(renderSummary);

  (async () => {
    const state = await YTTGroups.load();
    renderSummary(state);
    const hasSyncErr = await renderSyncErrorIfAny();
    if (!YTTGroups.supportsFileSync()) {
      renderFileControls(null);
      return;
    }
    const bound = await YTTGroups.getBoundFileInfo();
    renderFileControls(bound);
    if (!bound) return;
    try {
      const res = await YTTGroups.syncWithBoundFile({ interactive: false });
      if (res.state) renderSummary(res.state);
      if (res.synced) {
        if (!hasSyncErr) setStatus(describeSyncResult(res, true));
      } else if (res.reason === "write-permission") {
        setStatus(describeSyncResult(res, true));
      } else if (res.reason === "permission") {
        setStatus("已绑定同步文件，点击「立即同步」授权读写");
      }
    } catch (err) {
      setStatus(`自动同步失败：${err?.message || err}`);
    }
  })();
})();
