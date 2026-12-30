// Checks the extension on the real youtube.com, in a visible Chromium with a profile of its
// own. Not part of npm test: it needs the network and YouTube's pages of the day.
//   npm run live               prints ok / FAIL lines and where the screenshots went
//   HEADLESS=1 npm run live    the same without a window
// The profile is kept in the temp folder between runs, logged out. YouTube's home page is
// empty until something was watched, so a fresh profile first plays two videos, muted.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ext = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
// Chromium names an unpacked extension after its folder's path.
const id = createHash("sha256").update(ext).digest("hex").slice(0, 32).replace(/./g, (c) => "abcdefghijklmnop"[parseInt(c, 16)]);
const profile = path.join(os.tmpdir(), "yt-tweaks-live-profile");
const shots = fs.mkdtempSync(path.join(os.tmpdir(), "yt-tweaks-shots-"));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`);
};

const ctx = await chromium.launchPersistentContext(profile, {
  headless: !!process.env.HEADLESS,
  channel: "chromium",
  locale: "zh-CN",
  viewport: { width: 1662, height: 900 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--window-position=40,40", "--mute-audio"],
});
const page = ctx.pages()[0] || (await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

// Start from the default settings, whatever an earlier run left.
const popup = await ctx.newPage();
await popup.goto(`chrome-extension://${id}/popup.html`);
await popup.evaluate(async () => {
  await chrome.storage.local.clear();
  if (chrome.storage.sync) await chrome.storage.sync.clear();
});
await popup.reload();

// Dismiss optional EU consent gate (consent.youtube.com or in-page lightbox) by accepting
// cookies so logged-out watch history populates the home feed on fresh profiles.
const dismissConsent = async () => {
  const clickAccept = async (scope) =>
    page.evaluate((sel) => {
      const btns = [...document.querySelectorAll(sel)];
      const accept = btns.find((b) => /全部接受|接受\s*Google|Accept all|Accept the use/i.test(`${b.textContent} ${b.getAttribute("aria-label") || ""}`));
      if (accept) {
        accept.click();
        return true;
      }
      return false;
    }, scope);

  if (/consent\.youtube\.com/.test(page.url())) {
    if (await clickAccept('form button, button[type="submit"]')) {
      await page.waitForURL(/www\.youtube\.com/, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(2500);
    }
  }
  if (await clickAccept("ytd-consent-bump-v2-lightbox button, ytd-consent-bump-v2-lightbox tp-yt-paper-button")) {
    await page.waitForTimeout(3000);
  }
};

const isWatchBotGated = () =>
  page.evaluate(() =>
    Boolean(
      /confirm you.?re not a bot|不是聊天机器人/i.test(document.body?.innerText || "") ||
        document.querySelector("yt-player-error-message-renderer")?.offsetWidth,
    ),
  );

const HOME = 'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents';
const CHANNEL_GRID = 'ytd-browse[page-subtype="channels"]:not([hidden]) ytd-rich-grid-renderer > #contents';
const gridItems = (sel) => page.evaluate((sel) => document.querySelectorAll(`${sel} > ytd-rich-item-renderer`).length, sel);

let watchBotGated = false;
let fallbackChannelUrl = "";

await page.bringToFront();
await page.goto("https://www.youtube.com/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(4000);
await dismissConsent();
if (!(await gridItems(HOME))) {
  console.log("fresh profile: playing two videos so the home page has something");
  await page.goto("https://www.youtube.com/results?search_query=" + encodeURIComponent("MacBook 评测"), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);
  await dismissConsent();
  const searchSample = await page.evaluate(() => ({
    links: [...document.querySelectorAll("ytd-search ytd-video-renderer a#thumbnail[href^='/watch']")].slice(0, 2).map((a) => a.href),
    channel: document.querySelector('ytd-search a[href^="/@"], ytd-search a[href^="/channel/"]')?.href || "",
  }));
  fallbackChannelUrl = searchSample.channel;
  for (const href of searchSample.links) {
    await page.goto(href, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    if (await isWatchBotGated()) {
      watchBotGated = true;
      console.log("note: YouTube gated logged-out /watch playback on this IP; stopping /watch warmup and verifying live DOM on channel videos grid");
      break;
    }
    await page.waitForTimeout(36000);
  }
  await page.goto("https://www.youtube.com/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await dismissConsent();
}

let activeGrid = HOME;
const onHomeGrid = (await gridItems(HOME)) > 0;
if (!onHomeGrid && watchBotGated && fallbackChannelUrl) {
  const videosUrl = `${fallbackChannelUrl.replace(/\/+$/, "")}/videos`;
  await page.goto(videosUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await dismissConsent();
  activeGrid = CHANNEL_GRID;
}

// More of the feed, so shelves and mixes (on home) or multiple rows (on channel) are loaded.
for (let i = 0; i < 3; i++) {
  await page.mouse.wheel(0, 5000);
  await page.waitForTimeout(1800);
}
await page.evaluate(() => scrollTo(0, 0));

// What an entry is, by where it links. The same reading for the feed and the list beside a video.
const census = (selector) =>
  page.evaluate((selector) => {
    const count = {};
    const root = document.querySelector(selector);
    if (!root) return count;
    for (const el of root.children) {
      const href = el.querySelector("a[href]")?.getAttribute("href") || "";
      const kind = el.matches("ytd-continuation-item-renderer")
        ? "more"
        : el.querySelector("[is-shorts]") || el.matches("ytd-reel-shelf-renderer")
          ? "shorts"
          : href.startsWith("/playables")
            ? "game"
            : el.matches("ytd-rich-section-renderer")
              ? "shelf"
              : href.startsWith("/shorts/")
                ? "shorts"
              : href.includes("list=")
                ? "list"
                : "video";
      const shown = getComputedStyle(el).display !== "none";
      count[kind] ??= { shown: 0, hidden: 0 };
      count[kind][shown ? "shown" : "hidden"]++;
    }
    return count;
  }, selector);
const onlyVideos = (c) => Boolean(c.video?.shown > 0) && c.video.hidden === 0 && ["shorts", "game", "list", "shelf"].every((kind) => !c[kind]?.shown);

// ---- videos per row --------------------------------------------------------------------
const grid = () =>
  page.evaluate((sel) => {
    const contents = document.querySelector(sel);
    const el = contents.parentElement;
    const rows = new Map();
    let card = 0;
    for (const item of contents.children) {
      if (!item.offsetParent || item.matches("ytd-continuation-item-renderer")) continue;
      const box = item.getBoundingClientRect();
      rows.set(Math.round(box.top), (rows.get(Math.round(box.top)) || 0) + 1);
      card ||= Math.round(box.width);
    }
    const counts = [...rows.values()];
    const g = el.polymerController;
    const width = g.adjustRichGridWidth(el.clientWidth, true);
    const { yttCardWidth, yttMaxColumns } = document.documentElement.dataset;
    return {
      window: innerWidth,
      least: Number(yttCardWidth),
      expected: Math.min(Number(yttMaxColumns), Math.max(1, Math.floor((width + 16) / (Number(yttCardWidth) + 16)))),
      perRow: Number(getComputedStyle(el).getPropertyValue("--ytd-rich-grid-items-per-row")),
      rows: [...new Set(counts.slice(0, -1))], // the last row may be part full
      card,
      filled: Math.round((card * counts[0] + 16 * (counts[0] - 1)) / width * 100),
    };
  }, activeGrid);
// Full rows of the expected count, no gaps where something was taken out, cards across the width.
const gridOk = (s) => s.perRow === s.expected && s.rows.length === 1 && s.rows[0] === s.expected && s.filled > 95 && (s.card >= s.least || s.expected === 1);

const gridLabel = onHomeGrid ? "home" : "channel grid";
const counts = [];
for (const width of [800, 1100, 1300, 1662, 1920, 2560]) {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(1500);
  const s = await grid();
  await page.screenshot({ path: path.join(shots, `grid-${width}.png`) });
  counts.push(s.perRow);
  check(`${gridLabel} at ${width} px: ${s.expected} per row, cards at least ${s.least} px, every row full`, gridOk(s), s);
}
const maxExpectedAt2560 = counts.at(-1);
check(
  `the count grows monotonically from 2 up to ${onHomeGrid ? 5 : 4} as the window widens`,
  counts[0] === 2 && maxExpectedAt2560 === (onHomeGrid ? 5 : 4) && counts.every((n, i) => !i || n >= counts[i - 1]),
  counts,
);
if (!onHomeGrid) {
  await popup.fill("#cardWidth", "240");
  await popup.locator("#cardWidth").blur();
  await page.bringToFront();
  await page.waitForTimeout(1000);
  const fiveOnChannel = await grid();
  check("narrower minimum card width (240 px) reaches the 5-column cap on channel grid too", fiveOnChannel.perRow === 5 && gridOk(fiveOnChannel), fiveOnChannel);
  await popup.fill("#cardWidth", "290");
  await popup.locator("#cardWidth").blur();
}
await page.setViewportSize({ width: 1662, height: 900 });
await page.waitForTimeout(1200);

// ---- left sidebar group section --------------------------------------------------------
if (!(await page.locator("#ytt-guide-groups").isVisible().catch(() => false))) {
  await page.locator("#guide-button button, yt-icon-button#guide-button").first().click().catch(() => {});
  await page.waitForTimeout(1000);
}
const sidebarState = await page.evaluate(() => {
  const el = document.querySelector("ytd-guide-renderer #sections #ytt-guide-groups");
  return { present: Boolean(el), title: el?.querySelector(".ytt-guide-title")?.textContent?.trim() || "" };
});
check("the left sidebar mounts #ytt-guide-groups", sidebarState.present && sidebarState.title === "频道分组", sidebarState);

// ---- what's taken out of the home feed & title/channel word filter ---------------------
let feed = await census(activeGrid);
if (onHomeGrid) {
  check("the home feed shows only videos", onlyVideos(feed), feed);
  check("and it had Shorts, a shelf or mixes to take out", Object.entries(feed).some(([kind, c]) => kind !== "video" && c.hidden > 0), feed);

  const firstCard = () => page.evaluate((sel) => [...document.querySelectorAll(`${sel} > ytd-rich-item-renderer`)].find((el) => el.offsetParent && el.querySelector("h3"))?.querySelector("h3").textContent.trim(), HOME);
  const title = await firstCard();
  await popup.fill("#blockWords", title.slice(0, 12).toUpperCase());
  await page.bringToFront();
  await page.waitForTimeout(1200);
  check("a word from the first video's title takes it off the home feed", (await firstCard()) !== title, [title, await firstCard()]);
  const channel = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} > ytd-rich-item-renderer`)].find((el) => el.offsetParent && el.querySelector('a[href^="/@"]'))?.querySelector('a[href^="/@"]').textContent.trim(), HOME);
  if (channel) {
    await popup.fill("#blockWords", `/^${channel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$/`);
    await page.bringToFront();
    await page.waitForTimeout(1200);
    const left = await page.evaluate(([sel, channel]) => [...document.querySelectorAll(`${sel} > ytd-rich-item-renderer`)].filter((el) => el.offsetParent && el.querySelector('a[href^="/@"]')?.textContent.trim() === channel).length, [HOME, channel]);
    check("a regular expression for a channel's name takes its videos off", (await firstCard()) === title && left === 0, { channel, left });
  }
  const full = await grid();
  check("and the rows stay full", gridOk(full), full);
  await popup.fill("#blockWords", "");
  await page.bringToFront();
  await page.waitForTimeout(1200);
}

// ---- settings change from the popup, no reload -----------------------------------------
await popup.selectOption("#maxColumns", "3");
await popup.uncheck("#hideShorts");
await popup.uncheck("#hideLists");
await page.bringToFront();
await page.waitForTimeout(1200);
const fewer = await page.evaluate((sel) => Number(getComputedStyle(document.querySelector(sel).parentElement).getPropertyValue("--ytd-rich-grid-items-per-row")), activeGrid);
check("a lower most from the popup reflows the open page", fewer === 3, fewer);
if (onHomeGrid) {
  feed = await census(HOME);
  check("switches turned off in the popup bring those entries back at once", !feed.shorts?.hidden && !feed.list?.hidden && !feed.shelf?.shown, feed);
}
await page.screenshot({ path: path.join(shots, "grid-1662-3col.png") });
await popup.selectOption("#maxColumns", "5");
await popup.check("#hideShorts");
await popup.check("#hideLists");
await page.bringToFront();
await page.waitForTimeout(800);

// ---- search page (in-page navigation) --------------------------------------------------
await page.locator('input[name="search_query"]').fill("MacBook Air M5");
await page.locator('input[name="search_query"]').press("Enter");
await page.waitForURL(/\/results/);
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(shots, "search.png") });
const searchChannelHref = await page.evaluate(() => document.querySelector('ytd-search a[href^="/@"], ytd-search a[href^="/channel/"]')?.getAttribute("href") || "");

// ---- watch page (when not sign-in / anti-bot gated on this IP) -------------------------
if (!watchBotGated) {
  await page.locator("ytd-search ytd-video-renderer a#thumbnail").first().click();
  await page.waitForURL(/\/watch/);
  const adFree = async () => {
    for (let i = 0; i < 150; i++) {
      if (await isWatchBotGated()) {
        watchBotGated = true;
        return false;
      }
      const playing = await page.evaluate(() => {
        const p = document.getElementById("movie_player");
        document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button-modern")?.click();
        return p && p.offsetWidth > 0 && !p.classList.contains("ad-showing") && p.getAvailablePlaybackRates().length > 1 && p.querySelector("video")?.currentTime > 0;
      });
      if (playing) return true;
      await page.waitForTimeout(1000);
    }
    return false;
  };
  const videoPlays = await adFree();
  if (!watchBotGated) {
    check("the video plays after any ad", videoPlays);
  }
  if (videoPlays) {
    await page.waitForTimeout(2000);
    const speed = () => page.evaluate(() => ({ rate: document.getElementById("movie_player").getPlaybackRate(), button: document.querySelector("#movie_player .ytp-right-controls-left .ytt-speed")?.textContent }));
    await page.mouse.move(700, 300);
    check("the speed button sits in the control bar showing 1×", (await speed()).button === "1×", await speed());

    const box = await page.locator(".ytt-speed").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(400);
    check("wheel up over the button: 1.25×", (await speed()).rate === 1.25, await speed());
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, "watch-speed.png") });
    check("again: 1.5×, and the button says so", JSON.stringify(await speed()) === JSON.stringify({ rate: 1.5, button: "1.5×" }), await speed());
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(400);
    check("wheel down: 1.25×", (await speed()).rate === 1.25, await speed());

    await page.keyboard.press("]");
    await page.waitForTimeout(200);
    check("] raises it to 1.5×", (await speed()).rate === 1.5, await speed());
    await page.keyboard.press("[");
    await page.keyboard.press("[");
    await page.waitForTimeout(200);
    check("[ twice: 1×", (await speed()).rate === 1, await speed());
    await page.keyboard.press("]");
    await page.keyboard.press("]");
    await page.keyboard.press("]");
    await page.waitForTimeout(200);
    check("] three times: 1.75×", (await speed()).rate === 1.75, await speed());

    await page.locator(".ytt-speed").click();
    await page.waitForTimeout(200);
    check("a click goes to 1×", (await speed()).rate === 1, await speed());
    await page.locator(".ytt-speed").click();
    await page.waitForTimeout(200);
    check("another click goes back to 1.75×", (await speed()).rate === 1.75, await speed());

    await page.mouse.move(500, 300);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 100);
    await page.keyboard.up("Control");
    await page.waitForTimeout(300);
    check("Ctrl + wheel down over the video: 1.5×", (await speed()).rate === 1.5, await speed());

    await page.locator('input[name="search_query"]').press("]");
    await page.waitForTimeout(200);
    check("] typed into the search box leaves the speed alone", (await speed()).rate === 1.5, await speed());
    await page.locator('input[name="search_query"]').fill("");

    await page.screenshot({ path: path.join(shots, "watch.png") });

    await page.waitForSelector("ytd-watch-metadata:not([hidden]) #owner > .ytt-group-btn", { timeout: 10000 }).catch(() => {});
    const watchGroupBtn = await page.evaluate(() => {
      const btn = document.querySelector("ytd-watch-metadata:not([hidden]) #owner > .ytt-group-btn");
      const rect = btn?.getBoundingClientRect();
      return { present: Boolean(btn), label: btn?.textContent?.trim() || "", w: Math.round(rect?.width || 0), h: Math.round(rect?.height || 0) };
    });
    check("watch page mounts visible .ytt-group-btn in #owner", watchGroupBtn.present && watchGroupBtn.w > 0 && watchGroupBtn.h > 0, watchGroupBtn);

    const next = await page.evaluate(() => [...document.querySelectorAll("#related a[href^='/watch?v='], ytd-watch-next-secondary-results-renderer a[href^='/watch?v=']")].find((a) => a.offsetParent)?.getAttribute("href"));
    if (next) {
      await page.evaluate((href) => document.querySelector(`a[href="${href}"]`).click(), next);
      await page.waitForURL((u) => u.href.includes(next.split("&")[0]));
      if (await adFree()) {
        await page.waitForTimeout(1000);
        check("the next video starts at 1.5× too", (await speed()).rate === 1.5, await speed());
      }
    }

    const BESIDE = "ytd-watch-next-secondary-results-renderer ytd-item-section-renderer > #contents";
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(2500);
    const beside = await census(BESIDE);
    check("the list beside the video shows only videos", onlyVideos(beside), beside);
    await page.evaluate(() => scrollTo(0, 0));
  }
}

// ---- live channel page header .ytt-group-btn, popover, two-level assignment & sync -----
const targetChannelPath =
  (await page.evaluate(() => document.querySelector('ytd-watch-metadata:not([hidden]) #owner ytd-channel-name a[href]')?.getAttribute("href") || "")) ||
  searchChannelHref ||
  (fallbackChannelUrl ? new URL(fallbackChannelUrl).pathname : "");

if (targetChannelPath) {
  await page.goto(`https://www.youtube.com${targetChannelPath.startsWith("/") ? targetChannelPath : `/${targetChannelPath}`}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const channelBtn = await page.evaluate(() => {
    const btn = document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn');
    const rect = btn?.getBoundingClientRect();
    return { present: Boolean(btn), label: btn?.textContent?.trim() || "", w: Math.round(rect?.width || 0), h: Math.round(rect?.height || 0) };
  });
  check("channel page mounts visible .ytt-group-btn in header", channelBtn.present && channelBtn.w > 0 && channelBtn.h > 0, channelBtn);

  if (channelBtn.present) {
    await page.locator('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn').click();
    await page.waitForSelector("ytd-app > .ytt-group-menu", { timeout: 5000 }).catch(() => {});
    const popoverInfo = await page.evaluate(() => {
      const menu = document.querySelector("ytd-app > .ytt-group-menu");
      const bg = menu ? getComputedStyle(menu).backgroundColor : "";
      return { present: Boolean(menu), bg };
    });
    check("group popover renders inside ytd-app with opaque background", popoverInfo.present && popoverInfo.bg !== "rgba(0, 0, 0, 0)" && popoverInfo.bg !== "transparent", popoverInfo);

    if (popoverInfo.present) {
      await page.locator(".ytt-menu-create-input").fill("实测分组");
      await page.locator(".ytt-menu-create-input").press("Enter");
      await page.waitForTimeout(400);
      await page.locator(".ytt-menu-sub-add").first().click();
      await page.locator(".ytt-menu-inline-input").fill("硬件");
      await page.locator(".ytt-menu-inline-input").press("Enter");
      await page.waitForTimeout(400);
      await page.locator('.ytt-menu-row[data-group-id] input[type="checkbox"]').first().uncheck();
      await page.waitForTimeout(400);

      const liveGroupState = await page.evaluate(() => ({
        btnLabel: document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn')?.textContent?.trim() || "",
        sidebarItems: [...document.querySelectorAll("#ytt-guide-groups .ytt-guide-item")].map((el) => ({
          name: el.querySelector(".ytt-guide-name")?.textContent?.trim(),
          count: el.querySelector(".ytt-guide-count")?.textContent?.trim(),
        })),
      }));
      check(
        "live two-level group creation assigns channel and updates both header pill and left sidebar tree",
        liveGroupState.btnLabel === "实测分组 / 硬件" &&
          JSON.stringify(liveGroupState.sidebarItems) === JSON.stringify([{ name: "实测分组", count: "1" }, { name: "硬件", count: "1" }]),
        liveGroupState,
      );
      const syncStored = await popup.evaluate(async () => {
        await YTTGroups.flushSync();
        const raw = await chrome.storage.sync.get(null);
        return { hasMeta: Boolean(raw.ytt_g_meta), n: raw.ytt_g_meta?.n || 0 };
      });
      check("live channel assignment shards and persists into chrome.storage.sync", syncStored.hasMeta && syncStored.n >= 1, syncStored);
      await page.screenshot({ path: path.join(shots, "channel-groups.png") });
      await page.keyboard.press("Escape");
    }
  }
}

// ---- back home (in-page navigation) ----------------------------------------------------
await page.locator("ytd-masthead a#logo").first().click();
await page.waitForURL("https://www.youtube.com/");
await page.waitForTimeout(3000);
if (onHomeGrid) {
  const again = await grid();
  check("back on the home page: the rows are as before", gridOk(again), again);
  feed = await census(HOME);
  check("and still only videos", onlyVideos(feed), feed);

  // Verify Phase 3 native chip bar integration on real YouTube Home (since 实测分组 exists now).
  const nativeChipBar = await page.evaluate(() => {
    const bar =
      document.querySelector('ytd-browse[page-subtype="home"]:not([hidden]) ytd-feed-filter-chip-bar-renderer #chips') ||
      document.querySelector('ytd-browse[page-subtype="home"]:not([hidden]) chip-bar-view-model [role="tablist"]');
    const children = bar ? [...bar.children] : [];
    const yttChips = [...document.querySelectorAll(".ytt-native-chip")];
    const firstYtt = yttChips[0];
    const rect = firstYtt?.getBoundingClientRect();
    return {
      legacyFilterBars: document.querySelectorAll(".ytt-filter-bar").length,
      hasBar: Boolean(bar),
      insertedAtIndex1: Boolean(bar && firstYtt && children[1] === firstYtt),
      labels: yttChips.map((b) => b.textContent.trim()),
      w: Math.round(rect?.width || 0),
      h: Math.round(rect?.height || 0),
    };
  });
  check("live home has zero legacy .ytt-filter-bar", nativeChipBar.legacyFilterBars === 0, nativeChipBar);
  if (nativeChipBar.hasBar) {
    check(
      "live home injects .ytt-native-chip right after native 全部 chip with visible pill layout",
      nativeChipBar.insertedAtIndex1 && nativeChipBar.labels.includes("实测分组") && nativeChipBar.w > 30 && nativeChipBar.h >= 28,
      nativeChipBar,
    );
    await page.locator(".ytt-native-chip", { hasText: "实测分组" }).click();
    await page.waitForSelector("#ytt-direction-stage .ytt-video-card", { timeout: 15000 }).catch(() => {});
    const stageState = await page.evaluate(() => ({
      hasStage: Boolean(document.getElementById("ytt-direction-stage")),
      cards: document.querySelectorAll("#ytt-direction-stage .ytt-video-card").length,
      nativeHidden: document.querySelector('ytd-browse[page-subtype="home"]:not([hidden]) ytd-rich-grid-renderer > #contents')?.hidden === true,
      firstDimmed: Boolean(document.querySelector("[data-ytt-native-dimmed]")),
    }));
    check(
      "clicking live Home .ytt-native-chip mounts #ytt-direction-stage, dims native 全部, and loads InnerTube search videos",
      stageState.hasStage && stageState.nativeHidden && stageState.firstDimmed && stageState.cards > 0,
      stageState,
    );
    await page.screenshot({ path: path.join(shots, "home-direction-stage.png") });
    await page.locator("[data-ytt-native-dimmed]").first().click();
    await page.waitForTimeout(400);
    const restoredNative = await page.evaluate(() => ({
      stageGone: !document.getElementById("ytt-direction-stage"),
      nativeVisible: document.querySelector('ytd-browse[page-subtype="home"]:not([hidden]) ytd-rich-grid-renderer > #contents')?.hidden === false,
    }));
    check("clicking dimmed native 全部 restores native Home immediately", restoredNative.stageGone && restoredNative.nativeVisible, restoredNative);
  }

  // Verify Phase 3 sidebar group -> #ytt-group-workspace + management panel on real YouTube.
  if (!(await page.locator("#ytt-guide-groups").isVisible().catch(() => false))) {
    await page.locator("#guide-button button, yt-icon-button#guide-button").first().click().catch(() => {});
    await page.waitForTimeout(800);
  }
  await page.locator("#ytt-guide-groups .ytt-guide-item[data-group-id]", { hasText: "实测分组" }).locator(".ytt-guide-main").click();
  await page.waitForSelector("#ytt-group-workspace", { timeout: 10000 }).catch(() => {});
  await page.locator('[data-ytt-ws-action="toggle-panel"]').click().catch(() => {});
  await page.waitForTimeout(800);
  const wsLiveState = await page.evaluate(() => ({
    hasWorkspace: Boolean(document.getElementById("ytt-group-workspace")),
    title: document.querySelector("#ytt-group-workspace .ytt-ws-title")?.textContent?.trim() || "",
    hasPanel: Boolean(document.querySelector("#ytt-group-workspace .ytt-ws-panel")),
    hasKeywords: Boolean(document.querySelector("#ytt-group-workspace .ytt-ws-keywords-section")),
  }));
  check(
    "clicking sidebar group opens #ytt-group-workspace with collapsible management panel",
    wsLiveState.hasWorkspace && wsLiveState.title === "实测分组" && wsLiveState.hasPanel && wsLiveState.hasKeywords,
    wsLiveState,
  );
  await page.screenshot({ path: path.join(shots, "home-group-workspace.png") });
  await page.locator("ytd-masthead a#logo").first().click();
  await page.waitForTimeout(600);
}
await page.screenshot({ path: path.join(shots, "home-again.png") });
check("no errors on the page from the extension", !errors.some((e) => e.includes("ytt") || e.includes(id)), errors.slice(0, 3));

await popup.evaluate(async () => {
  await chrome.storage.local.clear();
  if (chrome.storage.sync) await chrome.storage.sync.clear();
});
await ctx.close();

console.log(`screenshots: ${shots}`);
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`);
process.exit(failed ? 1 : 0);
