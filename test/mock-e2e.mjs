// End-to-end check of the extension against a fake youtube.com: a throwaway Chromium loads
// the unpacked extension, and a local HTTPS server answers as www.youtube.com with a page
// that has the parts the extension touches, built the way YouTube builds them.
//   npm test                         tests this directory as it is
//   EXT_DIR=dist/chrome npm test     tests a build
// test/live.mjs runs the same kind of checks on the real site.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ext = path.resolve(process.env.EXT_DIR || fileURLToPath(new URL("..", import.meta.url)));
// Chromium names an unpacked extension after its folder's path.
const id = createHash("sha256").update(ext).digest("hex").slice(0, 32).replace(/./g, (c) => "abcdefghijklmnop"[parseInt(c, 16)]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytt-e2e-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", dir + "/k.pem", "-out", dir + "/c.pem", "-days", "1", "-subj", "/CN=www.youtube.com"], { stdio: "ignore" });

const video = (n) => `<ytd-rich-item-renderer class="video" id="v${n}"><a href="/watch?v=v${n}">thumbnail</a><h3>Title ${n} of a Video</h3><a href="/@c${n}">Channel ${n}</a></ytd-rich-item-renderer>`;
const lockup = (cls, href) => `<yt-lockup-view-model class="${cls}"><a href="${href}">${cls}</a></yt-lockup-view-model>`;
const PAGE = `<!doctype html><html><head><style>
body{margin:0}
ytd-rich-grid-renderer{display:block}
#contents{display:flex;flex-wrap:wrap}
ytd-rich-item-renderer{display:block;height:40px;width:calc(100%/var(--ytd-rich-grid-items-per-row))}
ytd-rich-section-renderer{display:flex;width:100%;height:40px}
yt-lockup-view-model,ytd-reel-shelf-renderer,ytd-compact-radio-renderer,ytd-horizontal-card-list-renderer{display:block;height:20px}
#movie_player{position:relative;width:800px;height:450px;background:#222}
.ytp-right-controls-left{display:flex;position:absolute;right:0;bottom:0;height:40px}
.ytp-button{height:40px}
</style></head><body>
<input id="search" />
<ytd-browse page-subtype="home"><ytd-rich-grid-renderer><div id="contents">
${[1, 2, 3].map(video).join("")}
<ytd-rich-item-renderer class="mix"><a href="/watch?v=m1&list=RDm1&start_radio=1">mix</a></ytd-rich-item-renderer>
${[4, 5].map(video).join("")}
<ytd-rich-item-renderer class="playlist"><a href="/playlist?list=PL1">playlist</a></ytd-rich-item-renderer>
<ytd-rich-section-renderer class="shorts-shelf"><ytd-rich-shelf-renderer is-shorts><a href="/shorts/s1">short</a></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
${[6, 7].map(video).join("")}
<ytd-rich-item-renderer class="short"><a href="/shorts/s2">short</a></ytd-rich-item-renderer>
<ytd-rich-section-renderer class="news-shelf"><ytd-rich-shelf-renderer><a href="/watch?v=n1">news</a><a href="/shorts/s3">a short among the news</a></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
<ytd-rich-section-renderer class="games-shelf"><ytd-rich-shelf-renderer><a href="/playables/g1">game</a></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
${[8, 9, 10, 11, 12].map(video).join("")}
</div></ytd-rich-grid-renderer></ytd-browse>
<ytd-browse page-subtype="subscriptions"><ytd-rich-item-renderer class="elsewhere"><a href="/watch?v=e1&list=PL2">a playlist on another page</a></ytd-rich-item-renderer></ytd-browse>
<ytd-watch-next-secondary-results-renderer><ytd-item-section-renderer><div id="contents">
${lockup("video", "/watch?v=r1")}${lockup("mix", "/watch?v=r2&list=RDr2&start_radio=1")}${lockup("playlist", "/playlist?list=PL3")}${lockup("short", "/shorts/s4")}${lockup("game", "/playables/g2")}
<ytd-horizontal-card-list-renderer class="game"><a href="/playables">play while you watch</a><a href="/playables/g3">game</a></ytd-horizontal-card-list-renderer>
<ytd-reel-shelf-renderer class="shorts-shelf"></ytd-reel-shelf-renderer><ytd-compact-radio-renderer class="mix"></ytd-compact-radio-renderer>
${lockup("video", "/watch?v=r3")}
</div></ytd-item-section-renderer></ytd-watch-next-secondary-results-renderer>
<div id="movie_player" class="html5-video-player"><video></video><div class="ytp-right-controls"><div class="ytp-right-controls-left"><button class="ytp-button ytp-settings-button">⚙</button></div></div></div>
<ytd-guide-renderer><div id="sections">
<ytd-guide-section-renderer class="primary-section"><a href="/">首页</a></ytd-guide-section-renderer>
<ytd-guide-section-renderer class="subs-section"><a href="/feed/subscriptions">订阅内容</a><a href="/feed/channels">全部订阅</a></ytd-guide-section-renderer>
</div></ytd-guide-renderer>
<script>
// The grid, as YouTube's works: a count of its own from the width, stored and laid out again
// only when it differs from the one it has. It says whether the count changed.
class Grid {
  constructor(host) { this.hostElement = host; this.elementsPerRow = 0; this.layouts = 0; this.positions = 0; }
  refreshGridLayout(force) {
    const own = innerWidth >= 1200 ? 3 : 2;
    const changed = this.elementsPerRow !== own;
    if (!force && !changed) return false;
    this.elementsPerRow = own;
    this.layouts++;
    this.hostElement.style.setProperty("--ytd-rich-grid-items-per-row", this.elementsPerRow);
    return changed;
  }
  adjustRichGridWidth(width) { return width > 600 ? width - 32 : width; } // side margins
  updateRichItemGridPositions() { this.positions++; }
}
customElements.define("ytd-rich-grid-renderer", class extends HTMLElement {
  constructor() { super(); this.polymerController = new Grid(this); }
  connectedCallback() { this.polymerController.refreshGridLayout(); new ResizeObserver(() => this.polymerController.refreshGridLayout()).observe(this); }
});
// The player: speeds from 0.25 to 2, and it keeps wheel events over it to itself.
const player = document.getElementById("movie_player");
const media = player.querySelector("video");
player.getPlaybackRate = () => media.playbackRate;
player.setPlaybackRate = (rate) => { media.playbackRate = Math.min(2, Math.max(0.25, rate)); };
player.addEventListener("wheel", (e) => e.stopPropagation(), true);
dispatchEvent(new Event("yt-navigate-finish"));
</script></body></html>`;

const GUIDE_HTML = `<ytd-guide-renderer><div id="sections">
<ytd-guide-section-renderer class="primary-section"><a href="/">首页</a></ytd-guide-section-renderer>
<ytd-guide-section-renderer class="subs-section"><a href="/feed/subscriptions">订阅内容</a><a href="/feed/channels">全部订阅</a></ytd-guide-section-renderer>
</div></ytd-guide-renderer>`;

const WATCH_PAGE = `<!doctype html><html><head><style>
body{margin:0;font-family:sans-serif}
ytd-app{display:block;--yt-spec-menu-background:#fff;--yt-spec-badge-chip-background:rgba(0,0,0,0.05);--yt-spec-text-primary:#0f0f0f}
#owner{display:flex;align-items:center;gap:8px;padding:12px}
</style></head><body><ytd-app>
${GUIDE_HTML}
<ytd-watch-flexy><ytd-watch-metadata><div id="owner">
  <ytd-video-owner-renderer>
    <yt-img-shadow><img src="https://example.com/c1.jpg" /></yt-img-shadow>
    <ytd-channel-name><a href="/@c1">Channel 1</a></ytd-channel-name>
  </ytd-video-owner-renderer>
  <div id="subscribe-button"><button type="button">订阅</button></div>
</div></ytd-watch-metadata></ytd-watch-flexy>
<script>
window.switchWatchAuthor = (href, name, avatar) => {
  const a = document.querySelector("#owner ytd-channel-name a");
  a.setAttribute("href", href);
  a.textContent = name;
  document.querySelector("#owner img").setAttribute("src", avatar);
  dispatchEvent(new Event("yt-navigate-finish"));
};
dispatchEvent(new Event("yt-navigate-finish"));
</script></ytd-app></body></html>`;

const CHANNEL_PAGE = `<!doctype html><html><head><style>
body{margin:0;font-family:sans-serif}
ytd-app{display:block;--yt-spec-menu-background:rgba(0,0,0,0)}
yt-flexible-actions-view-model{display:flex;align-items:center;gap:8px}
</style></head><body><ytd-app>
${GUIDE_HTML}
<ytd-browse page-subtype="channels" hidden>
  <yt-page-header-view-model>
    <h1>Stale Hidden Channel</h1>
    <yt-content-metadata-view-model>@stale • 100 subscribers</yt-content-metadata-view-model>
    <yt-flexible-actions-view-model><div class="ytFlexibleActionsViewModelAction"><button>订阅</button></div></yt-flexible-actions-view-model>
  </yt-page-header-view-model>
</ytd-browse>
<ytd-browse page-subtype="channels">
  <yt-page-header-view-model>
    <img src="https://example.com/c1-hq.jpg" />
    <h1>Channel 1 Official</h1>
    <yt-content-metadata-view-model>contact@example.com • @C1 • 10万位订阅者</yt-content-metadata-view-model>
    <yt-flexible-actions-view-model><div class="ytFlexibleActionsViewModelAction"><button>订阅</button></div></yt-flexible-actions-view-model>
  </yt-page-header-view-model>
  <div class="lower-shelf">
    <a href="/channel/UCOTHERCHANNEL999999999999">Unrelated Featured Channel</a>
    <div id="subscribe-button"><button>Decoy</button></div>
  </div>
</ytd-browse>
<script>dispatchEvent(new Event("yt-navigate-finish"));</script></ytd-app></body></html>`;

const HANDLE_CHANNEL_PAGE = `<!doctype html><html><head><style>
body{margin:0;font-family:sans-serif}
ytd-app{display:block;--yt-spec-menu-background:rgba(0,0,0,0)}
yt-flexible-actions-view-model{display:flex;align-items:center;gap:8px}
</style></head><body><ytd-app>
${GUIDE_HTML}
<ytd-browse page-subtype="channels">
  <yt-page-header-view-model>
    <h1>Alice Channel</h1>
    <yt-content-metadata-view-model>@Alice • 5万位订阅者</yt-content-metadata-view-model>
    <yt-flexible-actions-view-model><div class="ytFlexibleActionsViewModelAction"><button>订阅</button></div></yt-flexible-actions-view-model>
  </yt-page-header-view-model>
  <div class="featured-below"><a href="/channel/UCOTHERCHANNEL999999999999">Other Channel</a></div>
</ytd-browse>
<script>dispatchEvent(new Event("yt-navigate-finish"));</script></ytd-app></body></html>`;

const CHANNELS_LIST_PAGE = `<!doctype html><html><head><style>
body{margin:0;font-family:sans-serif}
ytd-channel-renderer{display:flex;align-items:center;justify-content:space-between;padding:8px}
#buttons{display:flex;align-items:center;gap:8px}
</style></head><body><ytd-app>
${GUIDE_HTML}
<ytd-browse>
  <ytd-channel-renderer id="row-c1">
    <div id="avatar"><img src="https://example.com/c1.jpg" /></div>
    <a id="main-link" href="/@c1/videos"><ytd-channel-name><span id="text">Channel 1</span></ytd-channel-name></a>
    <div id="buttons"><div id="subscribe-button"><button>已订阅</button></div></div>
  </ytd-channel-renderer>
  <ytd-channel-renderer id="row-c2">
    <div id="avatar"><img src="https://example.com/c2.jpg" /></div>
    <a id="main-link" href="/@c2"><ytd-channel-name><span id="text">Channel 2</span></ytd-channel-name></a>
    <div id="buttons"><div id="subscribe-button"><button>已订阅</button></div></div>
  </ytd-channel-renderer>
  <ytd-channel-renderer id="row-c3">
    <div id="avatar"><img src="https://example.com/c3.jpg" /></div>
    <a id="main-link" href="/@c3"><ytd-channel-name><span id="text">Channel 3</span></ytd-channel-name></a>
    <div id="buttons"><div id="subscribe-button"><button>已订阅</button></div></div>
  </ytd-channel-renderer>
</ytd-browse>
<script>dispatchEvent(new Event("yt-navigate-finish"));</script></ytd-app></body></html>`;

const SUBS_PAGE = `<!doctype html><html><head><style>
body{margin:0;font-family:sans-serif}
ytd-rich-grid-renderer{display:block}
#contents{display:flex;flex-wrap:wrap;gap:8px}
ytd-rich-item-renderer{display:block;width:200px;height:40px}
ytd-rich-section-renderer,ytd-continuation-item-renderer{display:block;width:100%;height:24px}
</style></head><body><ytd-app>
${GUIDE_HTML}
<ytd-browse page-subtype="subscriptions"><ytd-rich-grid-renderer><div id="contents">
  <ytd-rich-item-renderer class="video" id="s1"><a href="/watch?v=s1">v</a><h3>Sub Video 1</h3><a href="/@c1">Channel 1</a></ytd-rich-item-renderer>
  <ytd-rich-item-renderer class="video" id="s1-uc"><a href="/watch?v=s1b">v</a><h3>Sub Video 1 UC</h3><a href="/channel/UC12345678901234567890ab">Channel 1</a></ytd-rich-item-renderer>
  <ytd-rich-item-renderer class="video" id="s2"><a href="/watch?v=s2">v</a><h3>Sub Video 2</h3><a href="/@c2">Channel 2</a></ytd-rich-item-renderer>
  <ytd-rich-item-renderer class="video" id="s3"><a href="/watch?v=s3">v</a><h3>Sub Video 3</h3><a href="/@c3">Channel 3</a></ytd-rich-item-renderer>
  <ytd-rich-item-renderer class="video" id="s4"><a href="/watch?v=s4">v</a><h3>Sub Video 4</h3><a href="/@c4">Channel 4</a></ytd-rich-item-renderer>
  <ytd-rich-section-renderer class="promo-shelf"><a href="/shorts/x">promo</a></ytd-rich-section-renderer>
  <ytd-continuation-item-renderer id="cont-sentinel">load more</ytd-continuation-item-renderer>
</div></ytd-rich-grid-renderer></ytd-browse>
<script>dispatchEvent(new Event("yt-navigate-finish"));</script></ytd-app></body></html>`;

const server = https.createServer({ key: fs.readFileSync(dir + "/k.pem"), cert: fs.readFileSync(dir + "/c.pem") }, (req, res) => {
  const pathname = new URL(req.url, "https://www.youtube.com").pathname;
  if (pathname === "/favicon.ico") return res.writeHead(204).end();
  const html =
    pathname === "/watch"
      ? WATCH_PAGE
      : pathname.startsWith("/@alice") || pathname.startsWith("/@Alice")
        ? HANDLE_CHANNEL_PAGE
        : pathname.startsWith("/channel/") || pathname.startsWith("/@")
          ? CHANNEL_PAGE
          : pathname === "/feed/channels"
            ? CHANNELS_LIST_PAGE
            : pathname === "/feed/subscriptions"
              ? SUBS_PAGE
              : PAGE;
  res.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(html);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`);
};

const ctx = await chromium.launchPersistentContext(dir + "/p", {
  headless: true,
  channel: "chromium",
  ignoreHTTPSErrors: true,
  viewport: { width: 1600, height: 900 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--host-resolver-rules=MAP www.youtube.com 127.0.0.1:${server.address().port}`, "--ignore-certificate-errors"],
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto("https://www.youtube.com/");
await page.waitForFunction(() => document.querySelector(".ytt-speed") && document.documentElement.dataset.yttMaxColumns);
const popup = await ctx.newPage();
await popup.goto(`chrome-extension://${id}/popup.html`);
await page.bringToFront();

// ---- videos per row --------------------------------------------------------------------
const grid = () =>
  page.evaluate(() => {
    const el = document.querySelector("ytd-rich-grid-renderer");
    const g = el.polymerController;
    return { perRow: Number(el.style.getPropertyValue("--ytd-rich-grid-items-per-row")), property: g.elementsPerRow, own: Object.hasOwn(g, "elementsPerRow"), layouts: g.layouts, positions: g.positions };
  });
// Cards at least 290 px with 16 px between them, in the width less 32 px of margins.
for (const [width, expected] of [[580, 1], [628, 2], [933, 2], [934, 3], [1300, 4], [1600, 5], [2560, 5]]) {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(150);
  const s = await grid();
  check(`${width} px wide: ${expected} per row`, s.perRow === expected && s.property === expected && s.own, s);
}
const before = await grid();
await page.setViewportSize({ width: 2500, height: 900 });
await page.waitForTimeout(150);
const after = await grid();
check("a resize that changes no count doesn't lay out again", after.layouts === before.layouts && after.perRow === 5, { before, after });

await popup.selectOption("#maxColumns", "8");
await page.waitForTimeout(200);
let s = await grid();
check("a higher most from the popup: 8 per row at 2500 px, laid out and positioned again", s.perRow === 8 && s.layouts === after.layouts + 1 && s.positions === after.positions + 1, s);
await popup.fill("#cardWidth", "40");
check("a width still being typed, below the least, isn't taken", (await popup.evaluate(() => chrome.storage.local.get("cardWidth"))).cardWidth === undefined);
await popup.fill("#cardWidth", "400");
await popup.locator("#cardWidth").blur();
await page.waitForTimeout(200);
s = await grid();
check("wider cards from the popup: 5 per row", s.perRow === 5, s);
await popup.fill("#cardWidth", "290");
await popup.locator("#cardWidth").blur();
await popup.selectOption("#maxColumns", "5");
await page.setViewportSize({ width: 1600, height: 900 });
await page.waitForTimeout(200);

// ---- what's taken out ------------------------------------------------------------------
const shown = (scope) => page.evaluate((scope) => [...document.querySelectorAll(`${scope} #contents > *`)].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.className), scope);
const HOME = 'ytd-browse[page-subtype="home"]';
const BESIDE = "ytd-watch-next-secondary-results-renderer";
check("the home feed shows only its videos", (await shown(HOME)).join() === Array(12).fill("video").join(), await shown(HOME));
check("the list beside a video shows only its videos", (await shown(BESIDE)).join() === "video,video", await shown(BESIDE));
check("a playlist on another page stays", await page.evaluate(() => getComputedStyle(document.querySelector(".elsewhere")).display !== "none"));
const rows = await page.evaluate(() => {
  const tops = [...document.querySelectorAll('ytd-browse[page-subtype="home"] .video')].map((el) => el.getBoundingClientRect().top);
  return [...new Set(tops)].map((top) => tops.filter((t) => t === top).length);
});
check("with those gone the rows are full", rows.join() === "5,5,2", rows);

const kinds = (list) => [...new Set(list)].sort().join();
await popup.uncheck("#hideShorts");
await page.waitForTimeout(150);
check("Shorts switched off: the Shorts shelf and single Shorts are back, nothing else", kinds(await shown(HOME)) === "short,shorts-shelf,video" && kinds(await shown(BESIDE)) === "short,shorts-shelf,video", [await shown(HOME), await shown(BESIDE)]);
await popup.check("#hideShorts");
await popup.uncheck("#hideLists");
await page.waitForTimeout(150);
check("lists switched off: mixes and playlists are back", kinds(await shown(HOME)) === "mix,playlist,video" && kinds(await shown(BESIDE)) === "mix,playlist,video", [await shown(HOME), await shown(BESIDE)]);
await popup.check("#hideLists");
await popup.uncheck("#hideShelves");
await page.waitForTimeout(150);
check("other shelves switched off: the news shelf is back, with the Short it holds", kinds(await shown(HOME)) === "news-shelf,video", await shown(HOME));
await popup.check("#hideShelves");
await popup.uncheck("#hideGames");
await page.waitForTimeout(150);
check("games switched off: the games shelf and entry are back", kinds(await shown(HOME)) === "games-shelf,video" && kinds(await shown(BESIDE)) === "game,video", [await shown(HOME), await shown(BESIDE)]);
await popup.check("#hideGames");

// ---- videos taken off the home feed by title or channel name ---------------------------
const gone = () => page.evaluate(() => [...document.querySelectorAll('ytd-browse[page-subtype="home"] .video')].filter((el) => getComputedStyle(el).display === "none").map((el) => el.id));
await popup.fill("#blockWords", "title 3 OF\n\n/^Channel (7|8)$/\n/(/\n  channel 12  ");
check("the words are stored as they're typed, so closing the popup right away loses nothing", (await popup.evaluate(() => chrome.storage.local.get("blockWords"))).blockWords.length === 4);
check("and the feed waits for a pause in the typing", (await gone()).length === 0, await gone());
await page.waitForTimeout(800);
check("plain text in a title or name whatever the case, and regular expressions, take videos out; a broken one is passed over", (await gone()).join() === "v3,v7,v8,v12", await gone());
await page.evaluate(() => {
  const grid = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  grid.insertAdjacentHTML("beforeend", '<ytd-rich-item-renderer class="video" id="late"><a href="/watch?v=late">thumbnail</a></ytd-rich-item-renderer>');
  setTimeout(() => grid.lastElementChild.insertAdjacentHTML("beforeend", '<h3>Late</h3><a href="/@c7">Channel 7</a>'), 50);
});
await page.waitForTimeout(300);
check("a video the feed adds later, filled in after it's added, goes too", (await gone()).includes("late"), await gone());
check("a word doesn't reach videos beside the player", (await shown(BESIDE)).join() === "video,video", await shown(BESIDE));
await popup.reload();
check("the popup shows the stored words, tidied", (await popup.inputValue("#blockWords")) === "title 3 OF\n/^Channel (7|8)$/\n/(/\nchannel 12", await popup.inputValue("#blockWords"));
await popup.fill("#blockWords", "");
await page.waitForTimeout(800);
check("an emptied list brings them back", (await gone()).length === 0, await gone());

// ---- playback speed --------------------------------------------------------------------
const speed = () => page.waitForTimeout(50).then(() => page.evaluate(() => ({ rate: document.querySelector("#movie_player video").playbackRate, button: document.querySelector(".ytp-right-controls-left").firstElementChild.textContent, toast: document.querySelector(".ytt-toast")?.textContent })));
check("the speed button comes first in the control bar's right group, showing 1×", (await speed()).button === "1×", await speed());

const button = await page.locator(".ytt-speed").boundingBox();
await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
await page.mouse.wheel(0, -100);
await page.waitForTimeout(350);
check("wheel up over the button: 1.25×, on the button and over the video", JSON.stringify(await speed()) === JSON.stringify({ rate: 1.25, button: "1.25×", toast: "1.25×" }), await speed());
await page.mouse.wheel(0, 100);
await page.waitForTimeout(350);
check("wheel down: 1×", (await speed()).rate === 1, await speed());
for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -30);
await page.waitForTimeout(350);
check("a burst of wheel events is one step, not six", (await speed()).rate === 1.25, await speed());
await page.mouse.move(200, 600);
await page.mouse.wheel(0, -100);
await page.waitForTimeout(350);
check("the wheel over the video without Ctrl leaves the speed alone", (await speed()).rate === 1.25, await speed());
await page.keyboard.down("Control");
await page.mouse.wheel(0, -100);
await page.keyboard.up("Control");
await page.waitForTimeout(350);
check("Ctrl + wheel up over the video: 1.5×", (await speed()).rate === 1.5, await speed());

await page.keyboard.press("]");
check("] : 1.75×", (await speed()).rate === 1.75, await speed());
await page.keyboard.press("[");
await page.keyboard.press("[");
check("[ twice: 1.25×", (await speed()).rate === 1.25, await speed());
await page.locator("#search").press("]");
check("] typed into a text box leaves the speed alone", (await speed()).rate === 1.25 && (await page.inputValue("#search")) === "]", await speed());
await page.locator("#search").blur();

await page.locator(".ytt-speed").click();
check("a click on the button: 1×", JSON.stringify(await speed()) === JSON.stringify({ rate: 1, button: "1×", toast: "1×" }), await speed());
await page.locator(".ytt-speed").click();
check("another click: back to 1.25×", (await speed()).rate === 1.25, await speed());

await popup.fill("#speedStep", "0.5");
await popup.fill("#speedMax", "1.5");
await popup.locator("#speedMax").blur();
await page.waitForTimeout(150);
await page.keyboard.press("]");
await page.keyboard.press("]");
check("a step of 0.5 and a highest of 1.5 from the popup: ] stops at 1.5×", (await speed()).rate === 1.5, await speed());
await page.evaluate(() => (document.querySelector("#movie_player video").playbackRate = 0.75));
check("a speed set elsewhere shows on the button", (await speed()).button === "0.75×", await speed());

// ---- the popup shows what is stored ----------------------------------------------------
await popup.reload();
const stored = await popup.evaluate(() => Object.fromEntries([...document.querySelectorAll("input, select")].map((el) => [el.id, el.type === "checkbox" ? el.checked : el.value])));
check("the popup opens with the stored settings", JSON.stringify(stored) === JSON.stringify({ cardWidth: "290", maxColumns: "5", hideShorts: true, hideGames: true, hideLists: true, hideShelves: true, speedStep: "0.5", speedMin: "0.25", speedMax: "1.5" }), stored);

// ---- two-level channel groups: watch page assign & popover -----------------------------
await page.goto("https://www.youtube.com/watch?v=v1");
await page.waitForSelector("ytd-watch-metadata #owner > .ytt-group-btn");
check(
  "watch page mounts .ytt-group-btn right after #subscribe-button showing 分组",
  await page.evaluate(() => {
    const sub = document.querySelector("#owner #subscribe-button");
    const btn = sub?.nextElementSibling;
    return Boolean(btn?.matches(".ytt-group-btn") && btn.textContent.trim() === "分组");
  }),
);
await page.locator("#owner .ytt-group-btn").click();
await page.waitForSelector("ytd-app > .ytt-group-menu");
const menuBg = await page.evaluate(() => getComputedStyle(document.querySelector("ytd-app > .ytt-group-menu")).backgroundColor);
check("assign popover mounts inside ytd-app with an opaque background", menuBg !== "rgba(0, 0, 0, 0)" && menuBg !== "transparent", menuBg);

await page.locator(".ytt-menu-create-input").fill("科技");
await page.locator(".ytt-menu-create-input").press("Enter");
await page.waitForFunction(() => document.querySelector("#owner .ytt-group-btn")?.textContent.trim() === "科技");
check("creating a group in popover auto-assigns the current channel", true);

await page.locator(".ytt-menu-sub-add").first().click();
await page.locator(".ytt-menu-inline-input").fill("硬件");
await page.locator(".ytt-menu-inline-input").press("Enter");
await page.waitForFunction(() => document.querySelector("#owner .ytt-group-btn")?.textContent.trim() === "科技 +1");
check("creating a subgroup in popover auto-assigns and updates label to 科技 +1", true);

// Uncheck Level-1 group so channel is assigned only to Level-2 subgroup.
await page.locator('.ytt-menu-row[data-group-id] input[type="checkbox"]').first().uncheck();
await page.waitForFunction(() => document.querySelector("#owner .ytt-group-btn")?.textContent.trim() === "科技 / 硬件");
check("subgroup-only assignment labels button as 科技 / 硬件", true);

await page.keyboard.press("Escape");
check("Escape closes the assign popover", (await page.locator(".ytt-group-menu").count()) === 0);

// settings.js guard: yttGroups in storage.local must not leak onto <html>.dataset.
check(
  "settings.js does not copy yttGroups onto <html>.dataset",
  await page.evaluate(() => !("yttYttGroups" in document.documentElement.dataset)),
  await page.evaluate(() => Object.keys(document.documentElement.dataset)),
);

// SPA author switch updates watch button binding & label.
await page.evaluate(() => window.switchWatchAuthor("/@c2", "Channel 2", "https://example.com/c2.jpg"));
await page.waitForFunction(() => document.querySelector("#owner .ytt-group-btn")?.textContent.trim() === "分组");
check("watch SPA author switch updates assign button to the new channel", await page.evaluate(() => document.querySelector("#owner .ytt-group-btn").dataset.yttChannelKey === "/@c2"));

// ---- channel page modern header + handle/channelId alias deduplication -----------------
await page.goto("https://www.youtube.com/channel/UC12345678901234567890ab");
await page.waitForSelector('ytd-browse[page-subtype="channels"]:not([hidden]) yt-flexible-actions-view-model .ytt-group-btn');
const chHeader = await page.evaluate(() => ({
  visibleLabel: document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden]) yt-flexible-actions-view-model .ytt-group-btn')?.textContent.trim(),
  hiddenCount: document.querySelectorAll('ytd-browse[hidden] .ytt-group-btn').length,
  decoyCount: document.querySelectorAll(".lower-shelf .ytt-group-btn").length,
}));
check("channel page injects into visible modern header only and resolves @C1 alias", chHeader.visibleLabel === "科技 / 硬件" && chHeader.hiddenCount === 0 && chHeader.decoyCount === 0, chHeader);

await page.locator('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn').click();
await page.locator(".ytt-menu-create-input").fill("生活");
await page.locator(".ytt-menu-create-input").press("Enter");
await page.waitForFunction(() => document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn')?.textContent.trim() === "科技 +1");
const aliasChannels = await popup.evaluate(async () => Object.values((await YTTGroups.getLocal()).channels));
check(
  "assigning on /channel/UC... backfills channelId onto existing /@c1 without duplicating",
  aliasChannels.length === 1 && aliasChannels[0].key === "/@c1" && aliasChannels[0].channelId === "/channel/UC12345678901234567890ab",
  aliasChannels,
);

// Verify transparent AND empty --yt-spec-menu-background still yield an opaque menu background,
// and /@Alice does not bind a lower-page unrelated channel's UC ID.
await page.goto("https://www.youtube.com/@Alice");
await page.waitForSelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn');
await page.locator('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn').click();
await page.waitForSelector("ytd-app > .ytt-group-menu");
const transparentTokenBg = await page.evaluate(() => {
  const menu = document.querySelector("ytd-app > .ytt-group-menu");
  const transparentBg = getComputedStyle(menu).backgroundColor;
  document.querySelector("ytd-app").style.setProperty("--yt-spec-menu-background", " ");
  const emptyBg = getComputedStyle(menu).backgroundColor;
  return { transparentBg, emptyBg };
});
check(
  "popover stays opaque when --yt-spec-menu-background resolves to rgba(0, 0, 0, 0) or whitespace",
  transparentTokenBg.transparentBg !== "rgba(0, 0, 0, 0)" && transparentTokenBg.emptyBg !== "rgba(0, 0, 0, 0)",
  transparentTokenBg,
);
await page.locator('.ytt-menu-row[data-group-id] input[type="checkbox"]').first().check();
await page.waitForFunction(() => document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn')?.textContent.trim() === "科技");
const aliceRec = await popup.evaluate(async () => (await YTTGroups.getLocal()).channels["/@alice"]);
check("channel page link query stays scoped to header and ignores lower-page UC links", Boolean(aliceRec) && !aliceRec.channelId, aliceRec);
await page.locator('.ytt-menu-row[data-group-id] input[type="checkbox"]').first().uncheck();
await page.waitForFunction(() => document.querySelector('ytd-browse[page-subtype="channels"]:not([hidden]) .ytt-group-btn')?.textContent.trim() === "分组");
await page.keyboard.press("Escape");

// ---- /feed/channels subscription list --------------------------------------------------
await page.goto("https://www.youtube.com/feed/channels");
await page.waitForSelector("#row-c3 .ytt-group-btn");
const rowLabels = await page.evaluate(() => ["#row-c1", "#row-c2", "#row-c3"].map((sel) => document.querySelector(`${sel} .ytt-group-btn`)?.textContent.trim()));
check("/feed/channels mounts compact assign buttons with current labels", JSON.stringify(rowLabels) === JSON.stringify(["科技 +1", "分组", "分组"]), rowLabels);

await page.locator("#row-c2 .ytt-group-btn").click();
await page.locator('.ytt-menu-row[data-group-id] input[type="checkbox"]').first().check();
await page.waitForFunction(() => document.querySelector("#row-c2 .ytt-group-btn")?.textContent.trim() === "科技");
await page.keyboard.press("Escape");

await page.locator("#row-c3 .ytt-group-btn").click();
await page.locator('.ytt-menu-row[data-group-id] input[type="checkbox"]').nth(1).check();
await page.waitForFunction(() => document.querySelector("#row-c3 .ytt-group-btn")?.textContent.trim() === "生活");
await page.keyboard.press("Escape");

// ---- sidebar tree CRUD, collapse, reorder, rename, delete & navigation -----------------
await page.goto("https://www.youtube.com/watch?v=v1");
await page.waitForSelector("#ytt-guide-groups");
const sidebarPlacement = await page.evaluate(() => {
  const sections = [...document.querySelectorAll("ytd-guide-renderer #sections > *")];
  return sections.findIndex((el) => el.id === "ytt-guide-groups") === 1;
});
check("sidebar #ytt-guide-groups inserts right before the subscriptions section", sidebarPlacement);

const countsBefore = await page.evaluate(() =>
  [...document.querySelectorAll("#ytt-guide-groups .ytt-guide-item")].map((el) => ({
    name: el.querySelector(".ytt-guide-name")?.textContent.trim(),
    count: el.querySelector(".ytt-guide-count")?.textContent.trim(),
  })),
);
check(
  "sidebar shows two-level tree with aggregated group and subgroup channel counts",
  JSON.stringify(countsBefore) === JSON.stringify([{ name: "科技", count: "2" }, { name: "硬件", count: "1" }, { name: "生活", count: "2" }]),
  countsBefore,
);

// Collapse persists across reload.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id] .ytt-guide-chevron').first().click();
await page.waitForFunction(() => document.querySelectorAll("#ytt-guide-groups .ytt-guide-subitem").length === 0);
await page.reload();
await page.waitForSelector("#ytt-guide-groups");
check("collapsed subgroup state persists across reload", (await page.locator("#ytt-guide-groups .ytt-guide-subitem").count()) === 0);
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id] .ytt-guide-chevron').first().click();
await page.waitForFunction(() => document.querySelectorAll("#ytt-guide-groups .ytt-guide-subitem").length === 1);

// Sidebar inline create, rename, reorder, and two-click inline delete (no prompt/confirm).
await page.locator(".ytt-guide-add-btn").click();
await page.locator(".ytt-guide-create-form input").fill("临时组");
await page.locator(".ytt-guide-create-form input").press("Enter");
await page.waitForFunction(() => [...document.querySelectorAll("#ytt-guide-groups .ytt-guide-name")].some((el) => el.textContent === "临时组"));

await page.locator(".ytt-guide-manage-btn").click();
const tempRow = page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "临时组" });
await tempRow.locator('button[title="重命名"]').click();
await page.locator(".ytt-guide-rename-input").fill("音乐");
await page.locator(".ytt-guide-rename-input").press("Enter");
await page.waitForFunction(() => [...document.querySelectorAll("#ytt-guide-groups .ytt-guide-name")].some((el) => el.textContent === "音乐"));

const musicRow = page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "音乐" });
await musicRow.locator('button[title="上移"]').click();
await page.waitForFunction(() => [...document.querySelectorAll('#ytt-guide-groups .ytt-guide-item[data-group-id] .ytt-guide-name')].map((el) => el.textContent).join() === "科技,音乐,生活");
check("sidebar manage mode supports inline create, rename, and reorder", true);

await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "音乐" }).locator(".ytt-op-danger").click();
await page.waitForFunction(() => document.querySelector(".ytt-danger-confirm")?.textContent === "确认?");
await page.locator(".ytt-danger-confirm").click();
await page.waitForFunction(() => ![...document.querySelectorAll("#ytt-guide-groups .ytt-guide-name")].some((el) => el.textContent === "音乐"));
check("two-click inline delete removes group without blocking confirm dialog", true);
await page.locator(".ytt-guide-manage-btn").click();

// Clicking a group on /watch navigates to /feed/subscriptions while retaining active filter.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "科技" }).locator(".ytt-guide-main").click();
await page.waitForURL(/\/feed\/subscriptions/);
await page.waitForSelector(".ytt-filter-bar");

// ---- subscriptions feed filtering, filter bar, pills, drawer, continuation -------------
const visibleSubs = () =>
  page.evaluate(() => [...document.querySelectorAll('ytd-browse[page-subtype="subscriptions"] .video')].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.id));
check(
  "clicking sidebar group on /watch navigates to subscriptions and filters matching channels (including UC alias)",
  (await visibleSubs()).join() === "s1,s1-uc,s2",
  await visibleSubs(),
);
const shelfAndCont = await page.evaluate(() => ({
  promoHidden: document.querySelector(".promo-shelf")?.hasAttribute("data-ytt-group-hidden"),
  contVisible: getComputedStyle(document.getElementById("cont-sentinel")).display !== "none" && !document.getElementById("cont-sentinel").hasAttribute("data-ytt-group-hidden"),
}));
check("group filtering hides non-continuation shelves while preserving continuation item", shelfAndCont.promoHidden && shelfAndCont.contVisible, shelfAndCont);

await page.locator(".ytt-filter-pill", { hasText: "硬件" }).click();
await page.waitForFunction(() => [...document.querySelectorAll('ytd-browse[page-subtype="subscriptions"] .video')].filter((el) => getComputedStyle(el).display !== "none").length === 2);
check("subgroup filter pill narrows feed to subgroup channels only", (await visibleSubs()).join() === "s1,s1-uc", await visibleSubs());

await page.locator(".ytt-filter-pill", { hasText: "全部" }).click();
await page.waitForFunction(() => [...document.querySelectorAll('ytd-browse[page-subtype="subscriptions"] .video')].filter((el) => getComputedStyle(el).display !== "none").length === 3);

// Dynamically inserted card gets filtered immediately by MutationObserver.
await page.evaluate(() => {
  const c = document.querySelector('ytd-browse[page-subtype="subscriptions"] #contents');
  c.insertAdjacentHTML("beforeend", '<ytd-rich-item-renderer class="video" id="s-late"><a href="/watch?v=sl">v</a><h3>Late</h3><a href="/@c9">Channel 9</a></ytd-rich-item-renderer>');
});
await page.waitForFunction(() => document.getElementById("s-late")?.hasAttribute("data-ytt-group-hidden"));
check("dynamically inserted feed cards are filtered in real time", true);

// Channel drawer & removing a channel from group.
await page.locator('[data-ytt-action="toggle-channels"]').click();
await page.waitForSelector(".ytt-filter-channels .ytt-channel-chip");
const chipLinks = await page.evaluate(() => [...document.querySelectorAll(".ytt-channel-chip-link")].map((a) => a.getAttribute("href")).sort());
check("channel drawer lists clickable channel links for the active group", JSON.stringify(chipLinks) === JSON.stringify(["/@c1", "/@c2"]), chipLinks);
await page.locator('.ytt-channel-chip[data-channel-key="/@c2"] .ytt-channel-chip-remove').click();
await page.waitForFunction(() => document.getElementById("s2")?.hasAttribute("data-ytt-group-hidden"));
check("removing a channel in the filter bar updates the feed immediately", (await visibleSubs()).join() === "s1,s1-uc", await visibleSubs());

await page.locator('[data-ytt-action="clear-filter"]').click();
await page.waitForFunction(() => document.querySelectorAll("[data-ytt-group-hidden]").length === 0 && !document.querySelector(".ytt-filter-subbar"));
const clearedBarState = await page.evaluate(() => ({
  hasBar: Boolean(document.querySelector(".ytt-filter-bar")),
  hasSubbar: Boolean(document.querySelector(".ytt-filter-subbar")),
  activeTab: document.querySelector(".ytt-group-tab.ytt-active")?.textContent.trim(),
  placedBeforeContents:
    document.querySelector('ytd-browse[page-subtype="subscriptions"] ytd-rich-grid-renderer > .ytt-filter-bar')?.nextElementSibling?.id === "contents",
}));
check(
  "clearing filter restores all videos, hides active subbar, and keeps persistent top group tab bar with 全部 active",
  (await visibleSubs()).length === 6 && clearedBarState.hasBar && !clearedBarState.hasSubbar && clearedBarState.activeTab === "全部" && clearedBarState.placedBeforeContents,
  clearedBarState,
);

// ---- home feed filtering & coexistence with filter.js / grid.js / speed.js -------------
await page.goto("https://www.youtube.com/");
await page.waitForSelector("#ytt-guide-groups");
await page.waitForSelector(".ytt-filter-bar .ytt-group-tabs");
const unfilteredHomeBar = await page.evaluate(() => ({
  tabs: [...document.querySelectorAll(".ytt-group-tabs .ytt-group-tab")].map((b) => b.textContent.trim()),
  activeTab: document.querySelector(".ytt-group-tabs .ytt-group-tab.ytt-active")?.textContent.trim(),
  hasSubbar: Boolean(document.querySelector(".ytt-filter-subbar")),
  placedBeforeContents:
    document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > .ytt-filter-bar')?.nextElementSibling?.id === "contents",
  insideContents: Boolean(document.querySelector('ytd-browse[page-subtype="home"] #contents .ytt-filter-bar')),
}));
check(
  "unfiltered home page mounts persistent [全部 | groups...] top tab bar before #contents without entering #contents",
  JSON.stringify(unfilteredHomeBar.tabs) === JSON.stringify(["全部", "科技", "生活"]) &&
    unfilteredHomeBar.activeTab === "全部" &&
    !unfilteredHomeBar.hasSubbar &&
    unfilteredHomeBar.placedBeforeContents &&
    !unfilteredHomeBar.insideContents,
  unfilteredHomeBar,
);

// Test top tab bar <-> sidebar two-way sync, subgroup pills ("全部 科技" + "硬件"), and top tab toggle.
await page.locator('.ytt-group-tab', { hasText: "科技" }).click();
await page.waitForSelector(".ytt-filter-subbar");
const syncedOnSelect = await page.evaluate(() => ({
  topActive: document.querySelector(".ytt-group-tab.ytt-active")?.textContent.trim(),
  sidebarActive: document.querySelector("#ytt-guide-groups .ytt-guide-item.ytt-active .ytt-guide-name")?.textContent.trim(),
  pills: [...document.querySelectorAll(".ytt-filter-pill")].map((b) => b.textContent.trim()),
  modeActive: document.querySelector(".ytt-mode-btn.ytt-active")?.dataset.yttMode,
}));
check(
  "clicking a top group tab filters Home (defaulting to topic mode), syncs sidebar highlight, and shows subgroup pills",
  syncedOnSelect.topActive === "科技" &&
    syncedOnSelect.sidebarActive === "科技" &&
    JSON.stringify(syncedOnSelect.pills) === JSON.stringify(["全部 科技", "硬件"]) &&
    syncedOnSelect.modeActive === "topic",
  syncedOnSelect,
);
await page.locator(".ytt-filter-pill", { hasText: "硬件" }).click();
await page.waitForFunction(() => document.querySelector(".ytt-filter-bar-title")?.textContent.trim() === "科技 / 硬件");
// While subgroup "硬件" is active, clicking top tab "科技" switches back to parent group "科技".
await page.locator('.ytt-group-tab', { hasText: "科技" }).click();
await page.waitForFunction(() => document.querySelector(".ytt-filter-bar-title")?.textContent.trim() === "科技");
// Clicking active Level-1 top tab "科技" again toggles back to 全部.
await page.locator('.ytt-group-tab', { hasText: "科技" }).click();
await page.waitForFunction(() => !document.querySelector(".ytt-filter-subbar") && document.querySelector(".ytt-group-tab.ytt-active")?.textContent.trim() === "全部");
check("top tab returns subgroup to parent group, and clicking active parent tab toggles back to 全部", true);

await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "科技" }).locator(".ytt-guide-main").click();
await page.waitForSelector(".ytt-filter-subbar");
const metaBeforeBlock = await page.locator(".ytt-filter-bar-meta").textContent();
await popup.fill("#blockWords", "Title 1 of");
await page.waitForFunction(() => document.getElementById("v1")?.hasAttribute("data-ytt-blocked") && document.querySelector(".ytt-filter-bar-meta")?.textContent.includes("显示 0 个视频"));
const coexist = await page.evaluate(() => ({
  v1Blocked: document.getElementById("v1").hasAttribute("data-ytt-blocked"),
  v1GroupHidden: document.getElementById("v1").hasAttribute("data-ytt-group-hidden"),
  v2Blocked: document.getElementById("v2").hasAttribute("data-ytt-blocked"),
  v2GroupHidden: document.getElementById("v2").hasAttribute("data-ytt-group-hidden"),
  speedBtn: document.querySelector(".ytt-speed")?.textContent,
  metaAfterBlock: document.querySelector(".ytt-filter-bar-meta")?.textContent,
}));
check(
  "home group filtering uses [data-ytt-group-hidden] without interfering with [data-ytt-blocked] or speed.js, and updates visible count when blockWords changes",
  metaBeforeBlock.includes("显示 1 个视频") && coexist.v1Blocked && !coexist.v1GroupHidden && !coexist.v2Blocked && coexist.v2GroupHidden && coexist.speedBtn === "1×" && coexist.metaAfterBlock.includes("显示 0 个视频"),
  { metaBeforeBlock, ...coexist },
);
await page.locator('[data-ytt-action="clear-filter"]').click();
await page.waitForFunction(() => document.querySelectorAll("[data-ytt-group-hidden]").length === 0);
check("clearing home group filter keeps [data-ytt-blocked] intact", await page.evaluate(() => document.getElementById("v1").hasAttribute("data-ytt-blocked")));
await popup.fill("#blockWords", "");
await page.waitForTimeout(700);

// ---- >8KB CJK multi-shard chrome.storage.sync round-trip & LWW tombstone merge ---------
const syncResult = await popup.evaluate(async () => {
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();

  // Build >10KB UTF-8 CJK + emoji surrogate-pair payload.
  const groups = [];
  const channels = {};
  const ts = Date.now();
  for (let i = 0; i < 12; i++) {
    const gid = `g_cjk_${i}`;
    const sid = `s_cjk_${i}`;
    groups.push({ id: gid, name: `中文科技频道分组_${i}_🚀`, order: i, collapsed: false, updatedAt: ts, subgroups: [{ id: sid, name: `硬件与评测子组_${i}_🎬`, order: 0, updatedAt: ts }] });
    for (let j = 0; j < 10; j++) {
      const key = `/@中文频道_${i}_${j}`;
      channels[key] = {
        key,
        name: `这是一个非常长的中文测试频道名称_${i}_${j}_🎧🔥`,
        avatar: `https://yt3.ggpht.com/avatar_${i}_${j}.jpg`,
        memberships: [j % 2 === 0 ? gid : sid],
        updatedAt: ts,
      };
    }
  }
  await YTTGroups.importJson({ version: 1, updatedAt: ts, groups, channels, tombstones: {} });
  await YTTGroups.flushSync();

  const rawSync = await chrome.storage.sync.get(null);
  const enc = new TextEncoder();
  const meta = rawSync[YTTGroups.SYNC_META_KEY];
  const shardBytes = [];
  let hasLoneSurrogate = false;
  for (let i = 0; i < meta.n; i++) {
    const k = `${YTTGroups.SYNC_CHUNK_PREFIX}${i}`;
    const v = rawSync[k];
    shardBytes.push(enc.encode(k + JSON.stringify(v)).length);
    for (let p = 0; p < v.length; p++) {
      const c = v.charCodeAt(p);
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = v.charCodeAt(p + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) hasLoneSurrogate = true;
        else p++;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        hasLoneSurrogate = true;
      }
    }
  }

  // Clear local copy and verify lossless multi-shard recovery from chrome.storage.sync.
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  const restored = await YTTGroups.load();

  // Shrink state by deleting groups and verify stale trailing shards are deleted from chrome.storage.sync.
  for (const g of restored.groups) await YTTGroups.deleteGroup(g.id);
  const { group: smallGroup } = await YTTGroups.createGroup("精简组");
  await YTTGroups.flushSync();
  const afterShrink = await chrome.storage.sync.get(null);
  const shrinkMeta = afterShrink[YTTGroups.SYNC_META_KEY];
  const staleLeft = Object.keys(afterShrink).filter((k) => /^ytt_g_\d+$/.test(k) && Number(k.slice(YTTGroups.SYNC_CHUNK_PREFIX.length)) >= shrinkMeta.n);

  // Verify >72KB payload strips avatars in storage.sync shards while staying <=7500B/item.
  const hugeChannels = {};
  for (let i = 0; i < 420; i++) {
    hugeChannels[`/@ch_${i}`] = {
      key: `/@ch_${i}`,
      name: `Channel Name ${i}`,
      avatar: `https://yt3.ggpht.com/${"a".repeat(140)}_${i}.jpg`,
      memberships: [smallGroup.id],
      updatedAt: ts,
    };
  }
  const hugeEncoded = YTTGroups.encodeSyncShards({ version: 1, updatedAt: ts, groups: [smallGroup], channels: hugeChannels, tombstones: {} });
  const maxHugeShard = Math.max(...hugeEncoded.chunks.map(([k, v]) => enc.encode(k + JSON.stringify(v)).length));

  // Verify deterministic commutative LWW merge (including equal-timestamp different-name tie-break),
  // tombstone non-resurrection, and avatar backfill.
  const devA = {
    version: 1,
    updatedAt: 200,
    groups: [{ id: "g_keep", name: "Keep A", order: 0, collapsed: false, updatedAt: 200, subgroups: [] }],
    channels: {
      "/@c1": { key: "/@c1", name: "C1 New", memberships: ["g_keep"], updatedAt: 200 },
      "/@tie": { key: "/@tie", name: "Alpha Name", memberships: ["g_keep"], updatedAt: 180 },
    },
    tombstones: { g_del: 200, "/@c_del": 200 },
  };
  const devB = {
    version: 1,
    updatedAt: 150,
    groups: [
      { id: "g_keep", name: "Keep Old", order: 0, collapsed: false, updatedAt: 100, subgroups: [] },
      { id: "g_del", name: "Deleted Group", order: 1, collapsed: false, updatedAt: 100, subgroups: [] },
      { id: "g_new_b", name: "New From B", order: 2, collapsed: false, updatedAt: 150, subgroups: [] },
    ],
    channels: {
      "/@c1": { key: "/@c1", name: "C1 Old", avatar: "https://example.com/c1.jpg", memberships: ["g_keep"], updatedAt: 100 },
      "/@tie": { key: "/@tie", name: "Zeta Name", memberships: ["g_keep"], updatedAt: 180 },
      "/@c_del": { key: "/@c_del", name: "Deleted Channel", memberships: ["g_keep"], updatedAt: 100 },
    },
    tombstones: {},
  };
  const ab = YTTGroups.mergeStates(devA, devB);
  const ba = YTTGroups.mergeStates(devB, devA);

  return {
    shardCount: meta.n,
    maxShardBytes: Math.max(...shardBytes),
    hasLoneSurrogate,
    restoredGroups: restored.groups.length,
    restoredChannels: Object.keys(restored.channels).length,
    restoredEmojiOk: restored.groups[0]?.name.includes("🚀") && restored.channels["/@中文频道_0_0"]?.name.includes("🎧🔥"),
    staleLeft,
    hugeStripped: hugeEncoded.strippedAvatars,
    maxHugeShard,
    commutative: JSON.stringify(ab) === JSON.stringify(ba),
    mergeGroupIds: ab.groups.map((g) => g.id),
    mergeChannels: Object.keys(ab.channels).sort(),
    avatarBackfilled: ab.channels["/@c1"]?.avatar === "https://example.com/c1.jpg" && ab.channels["/@c1"]?.name === "C1 New",
  };
});
check("CJK + emoji >8KB payload splits into multiple <=7500B UTF-8 shards with no broken surrogates", syncResult.shardCount >= 2 && syncResult.maxShardBytes <= 7500 && !syncResult.hasLoneSurrogate, syncResult);
check("multi-shard chrome.storage.sync restores full state after clearing local storage", syncResult.restoredGroups === 12 && syncResult.restoredChannels === 120 && syncResult.restoredEmojiOk, syncResult);
check("shrinking state cleans up trailing stale sync shards", syncResult.staleLeft.length === 0, syncResult.staleLeft);
check(">72KB payload strips avatars for storage.sync while respecting per-item byte cap", syncResult.hugeStripped && syncResult.maxHugeShard <= 7500, { hugeStripped: syncResult.hugeStripped, maxHugeShard: syncResult.maxHugeShard });
check("LWW merge is commutative (including equal-ts name tie-break), honors tombstones, and backfills missing avatars", syncResult.commutative && syncResult.mergeGroupIds.join() === "g_keep,g_new_b" && syncResult.mergeChannels.join() === "/@c1,/@tie" && syncResult.avatarBackfilled, syncResult);

// ---- regression checks for sync loop, partial shards, concurrency, large group delete, 800 channels ----
const popup2 = await ctx.newPage();
await popup2.goto(`chrome-extension://${id}/popup.html`);

// 1) Cross-tab stripped-avatar AND multi-alias (/c/author + @handle + UC ID) stability:
// 420 channels across two open pages must not lose aliases or trigger a sync write loop.
const loopRes = await popup.evaluate(async () => {
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();
  const ts = Date.now();
  const channels = {
    "/c/author": {
      key: "/c/author",
      handle: "/@author",
      channelId: "/channel/UC12345678901234567890zz",
      name: "Custom URL Author",
      avatar: "https://yt3.ggpht.com/author.jpg",
      memberships: ["g_loop"],
      updatedAt: ts,
    },
  };
  for (let i = 0; i < 420; i++) {
    channels[`/@loop_${i}`] = {
      key: `/@loop_${i}`,
      name: `频道_${i}`,
      avatar: `https://yt3.ggpht.com/${"a".repeat(140)}_${i}.jpg`,
      memberships: ["g_loop"],
      updatedAt: ts,
    };
  }
  await YTTGroups.importJson({ version: 1, updatedAt: ts, groups: [{ id: "g_loop", name: "循环测试", order: 0, collapsed: false, updatedAt: ts, subgroups: [] }], channels, tombstones: {} });
  await YTTGroups.flushSync();
  await new Promise((r) => setTimeout(r, 200));
  let metaWrites = 0;
  const onChange = (changes, area) => {
    if (area === "sync" && YTTGroups.SYNC_META_KEY in changes) metaWrites++;
  };
  chrome.storage.onChanged.addListener(onChange);
  await new Promise((r) => setTimeout(r, 1200));
  chrome.storage.onChanged.removeListener(onChange);
  const remote = await YTTGroups.readSync();
  const remoteAuthor = remote.status === "ok" ? remote.state.channels["/c/author"] : null;
  return {
    metaWrites,
    preservedHandle: remoteAuthor?.handle === "/@author",
    preservedCid: remoteAuthor?.channelId === "/channel/UC12345678901234567890zz",
  };
});
check(
  "stripped-avatar and multi-alias (/c/ + handle + UC ID) sync preserves all aliases without triggering a write loop",
  loopRes.metaWrites === 0 && loopRes.preservedHandle && loopRes.preservedCid,
  loopRes,
);

// 2) Delayed/incomplete sync shards must not be overwritten EVEN WHEN a local edit occurs mid-flight,
// and both the local edit and the 220 remote channels converge once remaining chunks arrive.
const partialRes = await popup.evaluate(async () => {
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();
  const { group: oldG } = await YTTGroups.createGroup("旧本地组");
  await YTTGroups.flushSync();

  const ts = Date.now() + 5000;
  const remoteChannels = {};
  for (let i = 0; i < 220; i++) {
    remoteChannels[`/@rem_${i}`] = { key: `/@rem_${i}`, name: `远端测试频道名称_${i}_🚀`, memberships: ["g_rem"], updatedAt: ts };
  }
  const remoteState = {
    version: 1,
    updatedAt: ts,
    groups: [
      { id: oldG.id, name: oldG.name, order: 0, collapsed: false, updatedAt: oldG.updatedAt, subgroups: [] },
      { id: "g_rem", name: "远端大组", order: 1, collapsed: false, updatedAt: ts, subgroups: [] },
    ],
    channels: remoteChannels,
    tombstones: {},
  };
  const encoded = YTTGroups.encodeSyncShards(remoteState);
  const remoteMeta = { ...encoded.meta, w: "w_remote_device" };
  // Deliver only meta + first chunk first (remaining shards delayed).
  await chrome.storage.sync.set({ [YTTGroups.SYNC_META_KEY]: remoteMeta, [encoded.chunks[0][0]]: encoded.chunks[0][1] });
  const midRead = await YTTGroups.readSync();
  // Make a local edit while remote sync is incomplete!
  await YTTGroups.createGroup("途中本地新组");
  await YTTGroups.flushSync();
  await new Promise((r) => setTimeout(r, 120));
  const metaStillRemote = (await chrome.storage.sync.get(YTTGroups.SYNC_META_KEY))[YTTGroups.SYNC_META_KEY];

  // Deliver the remaining delayed shards now.
  const restBatch = {};
  for (let i = 1; i < encoded.chunks.length; i++) restBatch[encoded.chunks[i][0]] = encoded.chunks[i][1];
  await chrome.storage.sync.set(restBatch);
  await new Promise((r) => setTimeout(r, 250));
  await YTTGroups.flushSync();
  const afterLocal = await YTTGroups.getLocal();
  const afterRemote = await YTTGroups.readSync();
  return {
    shardCount: encoded.chunks.length,
    midStatus: midRead.status,
    preservedRemoteMeta: metaStillRemote?.w === "w_remote_device" && metaStillRemote?.n === encoded.chunks.length,
    restoredCount: Object.keys(afterLocal.channels).length,
    hasMidFlightLocalGroup: afterLocal.groups.some((g) => g.name === "途中本地新组") && afterRemote.state?.groups.some((g) => g.name === "途中本地新组"),
  };
});
check(
  "incomplete multi-shard sync is not overwritten by a mid-flight local edit and converges both local edit and 220 remote channels",
  partialRes.shardCount >= 2 && partialRes.midStatus === "incomplete" && partialRes.preservedRemoteMeta && partialRes.restoredCount === 220 && partialRes.hasMidFlightLocalGroup,
  partialRes,
);

// 3) Concurrent writes across two extension pages (5 rounds x 2 pages = 10 groups) AND across
// content-script + popup origins must lose zero groups.
await popup.evaluate(async () => {
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();
});
await popup.waitForTimeout(100);
await Promise.all([
  popup.evaluate(async () => {
    for (let i = 0; i < 5; i++) await YTTGroups.createGroup(`并发A_${i}`);
    await YTTGroups.flushSync();
  }),
  popup2.evaluate(async () => {
    for (let i = 0; i < 5; i++) await YTTGroups.createGroup(`并发B_${i}`);
    await YTTGroups.flushSync();
  }),
]);
await page.locator(".ytt-guide-add-btn").click();
await page.locator(".ytt-guide-create-form input").fill("跨源页面组");
await Promise.all([
  page.locator(".ytt-guide-create-form input").press("Enter"),
  popup.evaluate(async () => {
    await YTTGroups.createGroup("跨源弹窗组");
    await YTTGroups.flushSync();
  }),
]);
await popup.waitForTimeout(400);
const concurrentRes = await popup.evaluate(async () => {
  await YTTGroups.flushSync();
  const local = await YTTGroups.getLocal();
  const remote = await YTTGroups.readSync();
  return {
    localCount: local.groups.length,
    syncCount: remote.status === "ok" ? remote.state.groups.length : -1,
    hasBothCrossOrigin: local.groups.some((g) => g.name === "跨源页面组") && local.groups.some((g) => g.name === "跨源弹窗组"),
  };
});
check("concurrent group creation across two extension pages and cross-origin page+popup converges with zero lost writes", concurrentRes.localCount === 12 && concurrentRes.syncCount === 12 && concurrentRes.hasBothCrossOrigin, concurrentRes);
await popup2.close();

// 4) Deleting a large group (>300 channels) preserves structural group tombstone, AND migrating a channel
// A -> B then deleting B tombstones the channel so an earlier snapshot cannot resurrect it into A.
const bigDelRes = await popup.evaluate(async () => {
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();
  const ts = Date.now();
  const channels = {};
  for (let i = 0; i < 305; i++) {
    channels[`/@big_${i}`] = { key: `/@big_${i}`, name: `大组频道_${i}`, memberships: ["g_big"], updatedAt: ts };
  }
  const oldSnap = {
    version: 1,
    updatedAt: ts,
    groups: [{ id: "g_big", name: "超大分组", order: 0, collapsed: false, updatedAt: ts, subgroups: [] }],
    channels,
    tombstones: {},
  };
  await YTTGroups.importJson(oldSnap);
  await YTTGroups.deleteGroup("g_big");
  const afterDel = await YTTGroups.getLocal();
  const merged = YTTGroups.mergeStates(afterDel, oldSnap);

  // Migrated channel test: initially in A, moved to B and removed from A, then B deleted -> merge initial snapshot.
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  const { group: gA } = await YTTGroups.createGroup("Group A");
  const { group: gB } = await YTTGroups.createGroup("Group B");
  await YTTGroups.setChannelMembership({ key: "/@migrated", name: "Migrated" }, gA.id, true);
  const snapInA = JSON.parse(await YTTGroups.exportJson());
  await YTTGroups.setChannelMembership({ key: "/@migrated", name: "Migrated" }, gB.id, true);
  await YTTGroups.setChannelMembership({ key: "/@migrated", name: "Migrated" }, gA.id, false);
  await YTTGroups.deleteGroup(gB.id);
  const afterDeleteB = await YTTGroups.getLocal();
  const mergedMigrated = YTTGroups.mergeStates(afterDeleteB, snapInA);

  return {
    hasGroupTombstone: Boolean(afterDel.tombstones.g_big),
    mergedGroups: merged.groups.length,
    mergedChannels: Object.keys(merged.channels).length,
    migratedResurrected: Boolean(mergedMigrated.channels["/@migrated"]),
  };
});
check(
  "deleting a 305-channel group retains structural tombstone and migrated-then-deleted channels do not resurrect into earlier groups",
  bigDelRes.hasGroupTombstone && bigDelRes.mergedGroups === 0 && bigDelRes.mergedChannels === 0 && !bigDelRes.migratedResurrected,
  bigDelRes,
);

// 5) 800 channels (UC ID + handle + short Chinese name + 1 membership) round-trip through real chrome.storage.sync,
// and oversized quota failure surfaces in storage + popup UI.
const quota800Res = await popup.evaluate(async () => {
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();
  const ts = Date.now();
  const groups = Array.from({ length: 10 }, (_, i) => ({
    id: `g_q_${i}`,
    name: `分组_${i}`,
    order: i,
    collapsed: false,
    updatedAt: ts,
    subgroups: [],
  }));
  const channels = {};
  for (let i = 0; i < 800; i++) {
    const id = `UC${String(i).padStart(22, "0")}`;
    const key = `/channel/${id}`;
    channels[key] = {
      key,
      channelId: key,
      handle: `/@ch_handle_${i}`,
      name: `频道_${i}`,
      avatar: `https://yt3.ggpht.com/${"x".repeat(120)}_${i}.jpg`,
      memberships: [`g_q_${i % 10}`],
      updatedAt: ts + (i % 50),
    };
  }
  await YTTGroups.importJson({ version: 1, updatedAt: ts + 50, groups, channels, tombstones: {} });
  await YTTGroups.flushSync();
  const syncErrAfter800 = await YTTGroups.getSyncError();
  const encoded800 = YTTGroups.encodeSyncShards(await YTTGroups.getLocal());

  // Clear local and restore all 800 channels from real chrome.storage.sync.
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  const restored800 = await YTTGroups.load();
  const sample = restored800.channels["/channel/UC0000000000000000000799"];

  // Now force a real quota error (>102,400B) and verify error exposure while local stays intact.
  const hugeChannels = {};
  for (let i = 0; i < 1900; i++) {
    const key = `/channel/UC${String(i).padStart(22, "0")}`;
    hugeChannels[key] = { key, channelId: key, handle: `/@very_long_handle_name_${i}`, name: `超长中文测试频道名称_${i}`, memberships: ["g_q_0"], updatedAt: ts + 100 };
  }
  await YTTGroups.importJson({ version: 1, updatedAt: ts + 100, groups: [groups[0]], channels: hugeChannels, tombstones: {} });
  await YTTGroups.flushSync();
  const quotaErr = await YTTGroups.getSyncError();
  const localAfterQuota = Object.keys((await YTTGroups.getLocal()).channels).length;

  return {
    totalBytes800: encoded800.totalBytes,
    syncErrAfter800,
    restored800Count: Object.keys(restored800.channels).length,
    sampleOk: sample?.handle === "/@ch_handle_799" && sample?.name === "频道_799",
    quotaErr,
    localAfterQuota,
  };
});
check("800 channels with UC ID, handle, and Chinese names round-trip cleanly through chrome.storage.sync", quota800Res.syncErrAfter800 === null && quota800Res.totalBytes800 < 102400 && quota800Res.restored800Count === 800 && quota800Res.sampleOk, quota800Res);
check("exceeding chrome.storage.sync quota preserves local storage and surfaces sync error in popup", Boolean(quota800Res.quotaErr) && quota800Res.localAfterQuota === 1900 && (await popup.locator("#syncStatus").textContent()).includes("浏览器同步失败"), { quotaErr: quota800Res.quotaErr, status: await popup.locator("#syncStatus").textContent() });
// Reset to small clean state before popup file sync checks.
await popup.evaluate(async () => {
  await chrome.storage.local.remove([YTTGroups.LOCAL_KEY, YTTGroups.SYNC_ERROR_KEY]);
  await chrome.storage.sync.clear();
});

// ---- popup JSON import/export & mocked FileSystemFileHandle IndexedDB sync -------------
const importFilePath = path.join(dir, "import-groups.json");
fs.writeFileSync(
  importFilePath,
  JSON.stringify({
    version: 1,
    groups: [{ id: "g_imp", name: "导入分组", order: 5, collapsed: false, subgroups: [] }],
    channels: { "/@imported": { key: "/@imported", name: "Imported Channel", memberships: ["g_imp"] } },
  }),
);
const [chooser] = await Promise.all([popup.waitForEvent("filechooser"), popup.locator("#importGroups").click()]);
await chooser.setFiles(importFilePath);
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("已导入并合并"));
const afterImport = await popup.evaluate(async () => YTTGroups.getLocal());
check("popup JSON import merges hand-written JSON without updatedAt and updates summary", Boolean(afterImport.channels["/@imported"]) && afterImport.groups.some((g) => g.name === "导入分组"));
const exportedText = await popup.evaluate(() => YTTGroups.exportJson());
check("exportJson outputs clean pretty-printed JSON with version 1", JSON.parse(exportedText).version === 1 && JSON.parse(exportedText).channels["/@imported"]?.name === "Imported Channel");

// Importing an oversized JSON via the popup's Import button preserves local data AND retains the sync quota warning.
const overQuotaPath = path.join(dir, "over-quota.json");
const overQuotaChannels = {};
for (let i = 0; i < 1900; i++) {
  const k = `/channel/UC${String(i).padStart(22, "0")}`;
  overQuotaChannels[k] = { key: k, channelId: k, handle: `/@over_quota_handle_${i}`, name: `超额导入测试频道_${i}`, memberships: ["g_imp"] };
}
fs.writeFileSync(overQuotaPath, JSON.stringify({ version: 1, groups: [{ id: "g_imp", name: "导入分组" }], channels: overQuotaChannels }));
const [overChooser] = await Promise.all([popup.waitForEvent("filechooser"), popup.locator("#importGroups").click()]);
await overChooser.setFiles(overQuotaPath);
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("浏览器同步失败"));
check("importing oversized JSON via popup button keeps sync failure warning visible", (await popup.locator("#syncStatus").textContent()).includes("浏览器同步失败"));
await popup.evaluate(async () => {
  await chrome.storage.local.remove([YTTGroups.LOCAL_KEY, YTTGroups.SYNC_ERROR_KEY]);
  await chrome.storage.sync.clear();
  await YTTGroups.importJson({
    version: 1,
    groups: [{ id: "g_imp", name: "导入分组", order: 5, collapsed: false, subgroups: [] }],
    channels: { "/@imported": { key: "/@imported", name: "Imported Channel", memberships: ["g_imp"] } },
  });
  await YTTGroups.flushSync();
});

// Mock FileSystemFileHandle with IndexedDB serialization persistence across popup reload.
const mockFile = { name: "yt-tweaks-groups.json", content: "", readPerm: "granted", writePerm: "granted" };
await popup.exposeFunction("__mockFileRead", () => ({ content: mockFile.content, readPerm: mockFile.readPerm, writePerm: mockFile.writePerm }));
await popup.exposeFunction("__mockFileWrite", (text) => {
  mockFile.content = text;
});
await popup.addInitScript(() => {
  const makeHandle = (name) => ({
    name,
    async queryPermission(desc) {
      const f = await window.__mockFileRead();
      return desc?.mode === "readwrite" ? f.writePerm : f.readPerm;
    },
    async requestPermission(desc) {
      const f = await window.__mockFileRead();
      return desc?.mode === "readwrite" ? f.writePerm : f.readPerm;
    },
    async getFile() {
      const { content } = await window.__mockFileRead();
      return { lastModified: Date.now(), text: async () => content };
    },
    async createWritable() {
      let buf = "";
      return {
        async write(chunk) {
          buf += String(chunk);
        },
        async close() {
          await window.__mockFileWrite(buf);
        },
      };
    },
  });
  globalThis.__yttFilePicker = {
    async open() {
      return [makeHandle("yt-tweaks-groups.json")];
    },
    async save() {
      return makeHandle("yt-tweaks-groups.json");
    },
    serialize(h) {
      return { __mockHandle: true, name: h.name };
    },
    deserialize(raw) {
      return raw?.__mockHandle ? makeHandle(raw.name) : raw;
    },
  };
});

// Incompatible non-empty file (including foreign JSON sharing a "groups" array with extra nested fields)
// must be rejected before binding and never overwritten.
const foreignJson = JSON.stringify({ groups: [{ name: "team", members: ["Alice", "Bob"] }] });
mockFile.content = foreignJson;
await popup.reload();
await popup.waitForSelector("#bindOpenFile:not([hidden])");
await popup.locator("#bindOpenFile").click();
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("绑定失败"));
check(
  "binding a foreign JSON file with unrecognized nested fields is rejected without persisting handle or overwriting file",
  mockFile.content === foreignJson && (await popup.evaluate(() => YTTGroups.getBoundFileInfo())) === null,
  { status: await popup.locator("#syncStatus").textContent(), intact: mockFile.content === foreignJson },
);

mockFile.content = "";
await popup.locator("#bindNewFile").click();
await popup.waitForSelector("#syncNow:not([hidden])");
check("binding a new sync file writes current JSON and persists handle in IndexedDB", mockFile.content.includes("导入分组") && (await popup.locator("#syncFileName").textContent()) === "yt-tweaks-groups.json");

// Simulate external edit in the bound file -> auto-pull on popup reload.
const externalObj = JSON.parse(mockFile.content);
const extTs = Date.now() + 5000;
externalObj.updatedAt = extTs;
externalObj.groups.push({ id: "g_ext", name: "外部同步组", order: 9, collapsed: false, updatedAt: extTs, subgroups: [] });
mockFile.content = JSON.stringify(externalObj, null, 2);

await popup.reload();
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("已自动"));
const afterAutoPull = await popup.evaluate(() => YTTGroups.getLocal());
check("popup auto-pulls and merges bound file on open when read permission is granted", afterAutoPull.groups.some((g) => g.name === "外部同步组"));

// Readable file with denied write permission must report pending write, never "已是最新".
await popup.evaluate(() => YTTGroups.createGroup("本地待写回组"));
mockFile.writePerm = "denied";
await popup.locator("#syncNow").click();
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("未获得"));
const roStatus = await popup.locator("#syncStatus").textContent();
check("denied write permission reports un-flushed write instead of claiming up-to-date", !roStatus.includes("已是最新") && !mockFile.content.includes("本地待写回组"), roStatus);

// Restore write permission -> manual two-way sync writes back cleanly.
mockFile.writePerm = "granted";
await popup.locator("#syncNow").click();
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("已写回"));
check("manual sync merges and writes local changes back once write permission is granted", mockFile.content.includes("本地待写回组"));

await popup.locator("#unbindFile").click();
await popup.waitForSelector("#bindOpenFile:not([hidden])");
check("unbinding removes the stored handle and restores bind buttons", (await popup.evaluate(() => YTTGroups.getBoundFileInfo())) === null);

// Safari fallback: when File System Access API is absent, file bind controls stay hidden.
const safariPopup = await ctx.newPage();
await safariPopup.addInitScript(() => {
  delete window.showOpenFilePicker;
  delete window.showSaveFilePicker;
});
await safariPopup.goto(`chrome-extension://${id}/popup.html`);
await safariPopup.waitForSelector("#importGroups");
const safariUi = await safariPopup.evaluate(() => ({
  bindOpenHidden: document.getElementById("bindOpenFile").hidden,
  bindNewHidden: document.getElementById("bindNewFile").hidden,
  syncNowHidden: document.getElementById("syncNow").hidden,
  importVisible: !document.getElementById("importGroups").hidden,
  exportVisible: !document.getElementById("exportGroups").hidden,
}));
check("Safari fallback hides file handle bind buttons while keeping JSON import/export", safariUi.bindOpenHidden && safariUi.bindNewHidden && safariUi.syncNowHidden && safariUi.importVisible && safariUi.exportVisible, safariUi);
await safariPopup.close();

// ---- PocketTube backup JSON direct import + handleless UC title fallback & lazy handle backfill ----
await popup.evaluate(async () => {
  await chrome.storage.local.remove([YTTGroups.LOCAL_KEY, YTTGroups.SYNC_ERROR_KEY]);
  await chrome.storage.sync.clear();
});
const ptBackupPath = path.join(dir, "youtube_subscription_manager_synthetic.json");
const syntheticPtBackup = {
  ysc_collection: {
    dev: "Dev & Code",
    rust: "Rust",
    web: "Web",
    retro: "Retro Hardware",
    ambigA: "Ambig A",
    ambigB: "Ambig B",
    solo: "Solo Archive",
  },
  ysc_settings: {
    collection_main_page: "dev",
    file_id: "synthetic_drive_file_id_000",
    sub_groups: {
      dev: { rust: {}, web: {} },
      retro: {},
    },
  },
  rust: ["UC10000000000000000001aa"],
  web: ["UC10000000000000000002bb"],
  retro: ["UC10000000000000000001aa"],
  ambigA: ["UC10000000000000000004dd"],
  ambigB: ["UC10000000000000000005ee"],
  solo: ["UC10000000000000000003cc"],
  ysc_channel_metadata: {
    UC10000000000000000001aa: { title: "Channel 3", img: "//example.com/ch3-avatar.jpg" },
    UC10000000000000000004dd: { title: "Shared Title", img: "https://example.com/ambig1.jpg" },
    UC10000000000000000005ee: { title: "Shared Title", img: "https://example.com/ambig2.jpg" },
  },
  ysc_title_id: {
    "Channel 4": "UC10000000000000000002bb",
  },
  ysc_token_google: {
    access_token: "SYNTHETIC_FAKE_TOKEN_NEVER_STORE",
    refresh_token: "SYNTHETIC_FAKE_REFRESH_NEVER_STORE",
  },
  channelsHealth: { UC10000000000000000001aa: "2026-01-01T00:00:00Z" },
  topicCache: { demo: [1, 2, 3] },
  backupExpired: 1700000000,
};
fs.writeFileSync(ptBackupPath, JSON.stringify(syntheticPtBackup));

const [ptChooser] = await Promise.all([popup.waitForEvent("filechooser"), popup.locator("#importGroups").click()]);
await ptChooser.setFiles(ptBackupPath);
await popup.waitForFunction(() => document.getElementById("syncStatus")?.textContent.includes("已导入并合并"));

// Re-import once more to confirm deterministic IDs prevent duplicate groups.
await popup.evaluate(async (raw) => {
  await YTTGroups.importJson(raw);
  await YTTGroups.flushSync();
}, JSON.stringify(syntheticPtBackup));

const ptImportState = await popup.evaluate(async () => {
  const local = await YTTGroups.getLocal();
  const exported = await YTTGroups.exportJson();
  const rawLocal = JSON.stringify(await chrome.storage.local.get(null));
  const rawSync = JSON.stringify(await chrome.storage.sync.get(null));
  const leaked = [exported, rawLocal, rawSync].some(
    (s) => s.includes("SYNTHETIC_FAKE_") || s.includes("ysc_token_google") || s.includes("channelsHealth") || s.includes("topicCache"),
  );
  const soloMap = YTTGroups.getHandlelessTitleMap(local, "g_pt_solo");
  return {
    leaked,
    topNames: local.groups.map((g) => g.name),
    devSubs: local.groups.find((g) => g.name === "Dev & Code")?.subgroups.map((s) => s.name) || [],
    ch1: local.channels["/channel/UC10000000000000000001aa"],
    ch2: local.channels["/channel/UC10000000000000000002bb"],
    ch3: local.channels["/channel/UC10000000000000000003cc"],
    soloTitleFallbackCount: soloMap.size,
  };
});
check(
  "PocketTube backup JSON translates two-level sub_groups, multi-group memberships, protocol-relative avatars, and ysc_title_id while stripping tokens and caches",
  !ptImportState.leaked &&
    JSON.stringify(ptImportState.topNames) === JSON.stringify(["Dev & Code", "Retro Hardware", "Ambig A", "Ambig B", "Solo Archive"]) &&
    JSON.stringify(ptImportState.devSubs) === JSON.stringify(["Rust", "Web"]) &&
    JSON.stringify(ptImportState.ch1?.memberships) === JSON.stringify(["s_pt_rust", "g_pt_retro"]) &&
    ptImportState.ch1?.avatar === "https://example.com/ch3-avatar.jpg" &&
    ptImportState.ch2?.name === "Channel 4" &&
    !ptImportState.ch2?.handle &&
    ptImportState.ch3?.name === "UC10000000000000000003cc" &&
    ptImportState.soloTitleFallbackCount === 0,
  ptImportState,
);

// Navigate to /feed/subscriptions where cards only carry /@handle author links (no /channel/UC... for Channel 3 & Channel 4).
await page.goto("https://www.youtube.com/feed/subscriptions");
await page.waitForSelector("#ytt-guide-groups");
// Add a decoy card mentioning Channel 4 inside <h3> title (must NOT match) and an ambiguous-title card.
await page.evaluate(() => {
  const c = document.querySelector('ytd-browse[page-subtype="subscriptions"] #contents');
  c.insertAdjacentHTML(
    "beforeend",
    '<ytd-rich-item-renderer class="video" id="s-title-mention"><a href="/watch?v=stm">v</a><h3>Collab with <a href="/@c4">Channel 4</a></h3><a href="/@other_author">Other Author</a></ytd-rich-item-renderer>' +
      '<ytd-rich-item-renderer class="video" id="s-ambig"><a href="/watch?v=sam">v</a><h3>Ambig Video</h3><a href="/@shared_hdl">Shared Title</a></ytd-rich-item-renderer>',
  );
});

await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "Dev & Code" }).locator(".ytt-guide-main").click();
await page.waitForSelector(".ytt-filter-subbar");
check(
  "handleless imported UC channels match /@handle feed cards by channel title immediately while ignoring @mentions inside video titles",
  (await visibleSubs()).join() === "s3,s4",
  await visibleSubs(),
);

// Wait for debounced lazy handle backfill to persist onto both UC records and propagate to popup + storage.sync.
await popup.waitForFunction(() => {
  const s = YTTGroups.getCached();
  return (
    s.channels["/channel/UC10000000000000000001aa"]?.handle === "/@c3" &&
    s.channels["/channel/UC10000000000000000002bb"]?.handle === "/@c4"
  );
});
for (let i = 0; i < 20; i++) {
  const synced = await popup.evaluate(async () => {
    const r = await YTTGroups.readSync();
    return r.status === "ok" && r.state.channels["/channel/UC10000000000000000002bb"]?.handle === "/@c4";
  });
  if (synced) break;
  await popup.waitForTimeout(50);
}
const backfillCheck = await popup.evaluate(async () => {
  const local = await YTTGroups.getLocal();
  const remote = await YTTGroups.readSync();
  return {
    ch1Handle: local.channels["/channel/UC10000000000000000001aa"]?.handle,
    ch1Mems: local.channels["/channel/UC10000000000000000001aa"]?.memberships,
    ch2Handle: local.channels["/channel/UC10000000000000000002bb"]?.handle,
    syncCh2Handle: remote.status === "ok" ? remote.state.channels["/channel/UC10000000000000000002bb"]?.handle : null,
    remainingHandleless: YTTGroups.getHandlelessTitleMap(local, "g_pt_dev").size,
    filterKeysHasC4: YTTGroups.getFilterKeys(local, "s_pt_web").has("/@c4"),
  };
});
check(
  "feed title match lazily backfills /@handle onto UC records in local and storage.sync without altering memberships, and keeps title @mentions excluded after backfill",
  backfillCheck.ch1Handle === "/@c3" &&
    JSON.stringify(backfillCheck.ch1Mems) === JSON.stringify(["s_pt_rust", "g_pt_retro"]) &&
    backfillCheck.ch2Handle === "/@c4" &&
    backfillCheck.syncCh2Handle === "/@c4" &&
    backfillCheck.remainingHandleless === 0 &&
    backfillCheck.filterKeysHasC4 &&
    (await visibleSubs()).join() === "s3,s4",
  { ...backfillCheck, visibleAfterBackfill: await visibleSubs() },
);

// Ambiguous duplicate-title channels still display when their group is filtered, without corrupting storage handles.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "Ambig A" }).locator(".ytt-guide-main").click();
await page.waitForFunction(() => document.querySelector(".ytt-filter-bar-title")?.textContent === "Ambig A");
await page.waitForTimeout(220);
const ambigState = await popup.evaluate(async () => {
  const local = await YTTGroups.getLocal();
  return {
    aHandle: local.channels["/channel/UC10000000000000000004dd"]?.handle || null,
    bHandle: local.channels["/channel/UC10000000000000000005ee"]?.handle || null,
  };
});
check(
  "duplicate handleless channel titles across groups still filter visible cards without binding an ambiguous handle",
  (await visibleSubs()).join() === "s-ambig" && ambigState.aHandle === null && ambigState.bHandle === null,
  { visible: await visibleSubs(), ...ambigState },
);

// Visiting /channel/UC... directly resolves handle by exact channelId even when channel title was shared.
await page.goto("https://www.youtube.com/channel/UC10000000000000000004dd");
await popup.waitForFunction(() => YTTGroups.getCached().channels["/channel/UC10000000000000000004dd"]?.handle === "/@c1");
const directChannelLearn = await popup.evaluate(async () => {
  const local = await YTTGroups.getLocal();
  return {
    aHandle: local.channels["/channel/UC10000000000000000004dd"]?.handle || null,
    bHandle: local.channels["/channel/UC10000000000000000005ee"]?.handle || null,
  };
});
check(
  "visiting /channel/UC... header lazily backfills @handle by exact channelId without touching same-named peers",
  directChannelLearn.aHandle === "/@c1" && directChannelLearn.bHandle === null,
  directChannelLearn,
);

// Verify LWW timestamp preservation on passive handle backfill, conflicting same-batch title handles,
// and order-independent PocketTube group IDs (a-b vs a_b).
const edgeInvariants = await popup.evaluate(async () => {
  // 1) Order-independent PocketTube collection IDs when punctuation or surrounding whitespace differs.
  const ptOrder1 = YTTGroups.convertPocketTubeJson({ ysc_collection: { "a-b": "Hyphen", a_b: "Underscore", "dev ": "Dev Padded", dev: "Dev" } }, 1000);
  const ptOrder2 = YTTGroups.convertPocketTubeJson({ ysc_collection: { dev: "Dev", "dev ": "Dev Padded", a_b: "Underscore", "a-b": "Hyphen" } }, 1000);
  const mergedPtOrder = YTTGroups.mergeStates(ptOrder1, ptOrder2);

  // 2) Conflicting handles for the same handleless channel in one batch must not persist either handle,
  // and a direct channelId+handle confirmation must beat an earlier title-inferred claim for the same handle.
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  await chrome.storage.sync.clear();
  await YTTGroups.importJson({
    version: 1,
    updatedAt: 500,
    groups: [
      { id: "g_one", name: "One", order: 0, collapsed: false, updatedAt: 500, subgroups: [] },
      { id: "g_two", name: "Two", order: 1, collapsed: false, updatedAt: 500, subgroups: [] },
    ],
    channels: {
      "/channel/UC20000000000000000001aa": {
        key: "/channel/UC20000000000000000001aa",
        channelId: "/channel/UC20000000000000000001aa",
        name: "Twin Creator",
        memberships: ["g_one"],
        updatedAt: 500,
      },
      "/channel/UC20000000000000000002bb": {
        key: "/channel/UC20000000000000000002bb",
        channelId: "/channel/UC20000000000000000002bb",
        name: "Moved Creator",
        memberships: ["g_one"],
        updatedAt: 500,
      },
      "/channel/UC20000000000000000003cc": {
        key: "/channel/UC20000000000000000003cc",
        channelId: "/channel/UC20000000000000000003cc",
        name: "Title Claimer",
        memberships: ["g_one"],
        updatedAt: 500,
      },
      "/channel/UC20000000000000000004dd": {
        key: "/channel/UC20000000000000000004dd",
        channelId: "/channel/UC20000000000000000004dd",
        name: "Direct Owner",
        memberships: ["g_two"],
        updatedAt: 500,
      },
    },
    tombstones: {},
  });
  YTTGroups.learnChannelHandles([
    { key: "/channel/UC20000000000000000001aa", handle: "/@twin_one", byTitle: true },
    { key: "/channel/UC20000000000000000001aa", handle: "/@twin_two", byTitle: true },
    { key: "/channel/UC20000000000000000002bb", handle: "/@moved_creator", byTitle: true },
    { key: "/channel/UC20000000000000000003cc", handle: "/@contested_hdl", byTitle: true },
    { key: "/channel/UC20000000000000000004dd", handle: "/@contested_hdl", byTitle: false },
  ]);
  await YTTGroups.flushSync();
  const afterLearn = await YTTGroups.getLocal();

  // 3) Newer remote membership move (updatedAt: 900 > 500) must win memberships while retaining backfilled handle.
  const newerRemote = {
    version: 1,
    updatedAt: 900,
    groups: afterLearn.groups,
    channels: {
      "/channel/UC20000000000000000002bb": {
        key: "/channel/UC20000000000000000002bb",
        channelId: "/channel/UC20000000000000000002bb",
        name: "Moved Creator",
        memberships: ["g_two"],
        updatedAt: 900,
      },
    },
    tombstones: {},
  };
  const mergedMove = YTTGroups.mergeStates(afterLearn, newerRemote);

  return {
    ptOrderGroupCount: mergedPtOrder.groups.length,
    conflictSkipped: !afterLearn.channels["/channel/UC20000000000000000001aa"]?.handle,
    directBeatTitle:
      !afterLearn.channels["/channel/UC20000000000000000003cc"]?.handle &&
      afterLearn.channels["/channel/UC20000000000000000004dd"]?.handle === "/@contested_hdl",
    preservedTs: afterLearn.channels["/channel/UC20000000000000000002bb"]?.updatedAt === 500,
    mergedMemberships: mergedMove.channels["/channel/UC20000000000000000002bb"]?.memberships,
    mergedHandle: mergedMove.channels["/channel/UC20000000000000000002bb"]?.handle,
  };
});
check(
  "order-independent PocketTube IDs, direct-over-title priority, conflicting handle rejection, and LWW timestamp preservation all hold",
  edgeInvariants.ptOrderGroupCount === 4 &&
    edgeInvariants.conflictSkipped &&
    edgeInvariants.directBeatTitle &&
    edgeInvariants.preservedTs &&
    JSON.stringify(edgeInvariants.mergedMemberships) === JSON.stringify(["g_two"]) &&
    edgeInvariants.mergedHandle === "/@moved_creator",
  edgeInvariants,
);

// ---- topic keywords storage, wire v2 shards, LWW merge, validation & buildTopicMatcher ----
const topicStoreRes = await popup.evaluate(async () => {
  await chrome.storage.local.remove([YTTGroups.LOCAL_KEY, YTTGroups.SYNC_ERROR_KEY]);
  await chrome.storage.sync.clear();

  const ts = Date.now();
  await YTTGroups.importJson({
    version: 1,
    updatedAt: ts,
    groups: [
      {
        id: "g_it",
        name: "IT",
        order: 0,
        collapsed: false,
        updatedAt: ts,
        keywords: ["Kubernetes", "/vulkan\\s+shader/i", "  Kubernetes  "],
        subgroups: [{ id: "s_sys", name: "Systems", order: 0, updatedAt: ts, keywords: ["eBPF"] }],
      },
      { id: "g_vt", name: "VTuber", order: 1, collapsed: false, updatedAt: ts, subgroups: [] },
      { id: "g_gal", name: "Galgame", order: 2, collapsed: false, updatedAt: ts, subgroups: [] },
      { id: "g_crypto", name: "Crypto", order: 3, collapsed: false, updatedAt: ts, subgroups: [] },
      { id: "g_legacy", name: "Legacy No Keywords", order: 4, collapsed: false, updatedAt: ts, subgroups: [] },
    ],
    channels: {
      "/@it_member": { key: "/@it_member", name: "KernelCraft Official Channel TV", memberships: ["g_it"], updatedAt: ts },
    },
    tombstones: {},
  });
  await YTTGroups.flushSync();

  const exportedObj = JSON.parse(await YTTGroups.exportJson());
  const legacyGroupOmitsKeywords = !("keywords" in exportedObj.groups.find((g) => g.id === "g_legacy"));

  // Clear local storage and verify keywords round-trip through real chrome.storage.sync v2 shards.
  await chrome.storage.local.remove(YTTGroups.LOCAL_KEY);
  const restored = await YTTGroups.load();
  const restoredItKw = YTTGroups.getTargetKeywords(restored, "g_it");
  const restoredSubKw = YTTGroups.getTargetKeywords(restored, "s_sys");

  // Strict validation rejects malformed keywords while accepting legacy v1 JSON without keywords.
  let badKwRejected = false;
  try {
    await YTTGroups.importJson({ version: 1, groups: [{ id: "g_bad", name: "Bad", keywords: [123] }], channels: {} });
  } catch {
    badKwRejected = true;
  }

  // Commutative LWW merge tie-break on keywords (including delimiter collision \x01 on both
  // groups and subgroups) & clearing keywords.
  const mA = {
    version: 1,
    updatedAt: 500,
    groups: [
      {
        id: "g_k",
        name: "K",
        order: 0,
        collapsed: false,
        updatedAt: 500,
        keywords: ["a\x01b"],
        subgroups: [{ id: "s_k", name: "S", order: 0, updatedAt: 500, keywords: ["x\x01y"] }],
      },
    ],
    channels: {},
    tombstones: {},
  };
  const mB = {
    version: 1,
    updatedAt: 500,
    groups: [
      {
        id: "g_k",
        name: "K",
        order: 0,
        collapsed: false,
        updatedAt: 500,
        keywords: ["a", "b"],
        subgroups: [{ id: "s_k", name: "S", order: 0, updatedAt: 500, keywords: ["x", "y"] }],
      },
    ],
    channels: {},
    tombstones: {},
  };
  const mClear = {
    version: 1,
    updatedAt: 600,
    groups: [{ id: "g_k", name: "K", order: 0, collapsed: false, updatedAt: 600, subgroups: [] }],
    channels: {},
    tombstones: {},
  };
  const kwCommutative = JSON.stringify(YTTGroups.mergeStates(mA, mB)) === JSON.stringify(YTTGroups.mergeStates(mB, mA));
  const clearedMerged = YTTGroups.mergeStates(mA, mClear);
  const kwClearedCleanly = !("keywords" in clearedMerged.groups[0]);

  const itMatcher = YTTGroups.buildTopicMatcher(restored, "g_it");
  const vtMatcher = YTTGroups.buildTopicMatcher(restored, "g_vt");
  const galMatcher = YTTGroups.buildTopicMatcher(restored, "g_gal");
  const cryptoMatcher = YTTGroups.buildTopicMatcher(restored, "g_crypto");

  return {
    legacyGroupOmitsKeywords,
    restoredItKw,
    restoredSubKw,
    badKwRejected,
    kwCommutative,
    kwClearedCleanly,
    itMatchesUpper: itMatcher.matches("IT Engineer Career") && itMatcher.matches("日本IT業界の現実"),
    itMatchesDomain: itMatcher.matches("TypeScript 5.8 Deep Dive") && itMatcher.matches("手写 LLM 推理框架") && itMatcher.matches("KernelCraft Deep Dive"),
    itMatchesCustomAndSub: itMatcher.matches("Kubernetes Cluster") && itMatcher.matches("Intro to Vulkan Shader") && itMatcher.matches("Linux eBPF Tracing"),
    itRejectsStopwordsAndSubstrings:
      !itMatcher.matches("How it works with cooking") &&
      !itMatcher.matches("It is simple") &&
      !itMatcher.matches("It works every time") &&
      !itMatcher.matches("IT'S A TRAP") &&
      !itMatcher.matches("Split Screen Gameplay") &&
      !itMatcher.matches("Official Channel TV Showcase"),
    vtMatches: vtMatcher.matches("【歌枠】深夜の弾き語り配信") && vtMatcher.matches("Hololive Moments"),
    galMatchesAndBounds:
      galMatcher.matches("2026年新作美少女ゲーム") &&
      galMatcher.matches("Best Visual Novel ADV") &&
      !galMatcher.matches("Outdoor Adventure Vlog") &&
      !galMatcher.matches("Art Gallery Walk"),
    cryptoMatchesAndBounds:
      cryptoMatcher.matches("ETH Staking Guide") &&
      cryptoMatcher.matches("区块链技术原理") &&
      !cryptoMatcher.matches("Cooking Method Tutorial"),
  };
});
check(
  "group & subgroup keywords round-trip through storage.sync v2 shards, JSON export/import, strict validation, and commutative LWW merge",
  topicStoreRes.legacyGroupOmitsKeywords &&
    JSON.stringify(topicStoreRes.restoredItKw) === JSON.stringify(["Kubernetes", "/vulkan\\s+shader/i"]) &&
    JSON.stringify(topicStoreRes.restoredSubKw) === JSON.stringify(["eBPF"]) &&
    topicStoreRes.badKwRejected &&
    topicStoreRes.kwCommutative &&
    topicStoreRes.kwClearedCleanly,
  topicStoreRes,
);
check(
  "buildTopicMatcher enforces ALL-CAPS English stopword rule for IT, <=4 ASCII boundaries, multilingual domain expansion, and channel noise stripping",
  topicStoreRes.itMatchesUpper &&
    topicStoreRes.itMatchesDomain &&
    topicStoreRes.itMatchesCustomAndSub &&
    topicStoreRes.itRejectsStopwordsAndSubstrings &&
    topicStoreRes.vtMatches &&
    topicStoreRes.galMatchesAndBounds &&
    topicStoreRes.cryptoMatchesAndBounds,
  topicStoreRes,
);

// ---- Home topic mode UI, keywords drawer, focus preservation, and mode toggle ----------
await page.goto("https://www.youtube.com/");
await page.waitForSelector(".ytt-filter-bar .ytt-group-tabs");
// Populate synthetic Home feed cards with member, topic-matched, stopword-trap, and unrelated videos.
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  contents.innerHTML = [
    '<ytd-rich-item-renderer class="video" id="h-member"><a href="/watch?v=hm">t</a><h3>Weekly Channel Update</h3><a href="/@it_member">KernelCraft Official Channel TV</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-it-domain"><a href="/watch?v=hd">t</a><h3>Building a Rust Compiler</h3><a href="/@unsub_dev">Unsubscribed Dev</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-it-caps"><a href="/watch?v=hc">t</a><h3>日本IT業界の現実</h3><a href="/@unsub_jp">Tokyo Talks</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-it-trap1"><a href="/watch?v=ht1">t</a><h3>How it works with baking bread</h3><a href="/@baker">Bread Baker</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-it-trap2"><a href="/watch?v=ht2">t</a><h3>It is simple gardening</h3><a href="/@garden">Garden Tips</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-custom-plain"><a href="/watch?v=hcp">t</a><h3>Zig Allocators Explained</h3><a href="/@unsub_zig">LowLevel</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-custom-re"><a href="/watch?v=hcr">t</a><h3>WebGPU Compute Pipeline</h3><a href="/@unsub_gpu">ShaderLab</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-vtuber"><a href="/watch?v=hvt">t</a><h3>【歌枠】深夜の弾き語り配信</h3><a href="/@unsub_vt">Virtual Singer</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-gal"><a href="/watch?v=hgal">t</a><h3>新作美少女ゲームレビュー</h3><a href="/@unsub_gal">VN Review</a></ytd-rich-item-renderer>',
    '<ytd-rich-item-renderer class="video" id="h-adv-trap"><a href="/watch?v=hadv">t</a><h3>Mountain Adventure Vlog</h3><a href="/@hiker">Trail Hiker</a></ytd-rich-item-renderer>',
  ].join("");
});
const visibleHome = () =>
  page.evaluate(() => [...document.querySelectorAll('ytd-browse[page-subtype="home"] .video')].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.id));

await page.locator('.ytt-group-tab', { hasText: "IT" }).click();
await page.waitForSelector(".ytt-filter-subbar");
const itHomeInitial = await visibleHome();
const topicMarkCheck = await page.evaluate(() => ({
  memberHasTopicAttr: document.getElementById("h-member").hasAttribute("data-ytt-topic-match"),
  domainHasTopicAttr: document.getElementById("h-it-domain").hasAttribute("data-ytt-topic-match"),
}));
check(
  "Home topic mode matches member channel + IT domain/ALL-CAPS videos while rejecting 'How it works' and 'It is simple'",
  itHomeInitial.join() === "h-member,h-it-domain,h-it-caps" && !topicMarkCheck.memberHasTopicAttr && topicMarkCheck.domainHasTopicAttr,
  { itHomeInitial, topicMarkCheck },
);

// Open 主题词 drawer, verify auto tags, test focus/value preservation across background DOM mutations,
// then add custom plain + regex keywords and delete one.
await page.locator('[data-ytt-action="toggle-keywords"]').click();
await page.waitForSelector(".ytt-filter-keywords .ytt-keyword-input");
const autoTagCount = await page.locator(".ytt-filter-keywords .ytt-keyword-tag").count();
await page.locator(".ytt-keyword-input").focus();
await page.locator(".ytt-keyword-input").fill("Zi");
// Simulate background YouTube feed cards arriving while user is mid-typing.
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  contents.insertAdjacentHTML(
    "beforeend",
    '<ytd-rich-item-renderer class="video" id="h-bg-arrived"><a href="/watch?v=hbg">t</a><h3>Linux Kernel 7.0 Release</h3><a href="/@unsub_lin">SysDaily</a></ytd-rich-item-renderer>',
  );
});
await page.waitForFunction(() => document.querySelector(".ytt-filter-bar-meta")?.textContent.includes("显示 4 个视频"));
const draftPreserved = await page.evaluate(() => {
  const inp = document.querySelector(".ytt-keyword-input");
  return { value: inp?.value, focused: document.activeElement === inp };
});
check(
  "主题词 drawer displays auto-expanded tags and preserves keyword input focus & draft across live feed DOM mutations",
  autoTagCount >= 5 && draftPreserved.value === "Zi" && draftPreserved.focused,
  { autoTagCount, draftPreserved },
);

await page.locator(".ytt-keyword-input").fill("Zig");
await page.locator(".ytt-keyword-input").press("Enter");
await page.waitForFunction(() => !document.getElementById("h-custom-plain")?.hasAttribute("data-ytt-group-hidden"));
await page.locator(".ytt-keyword-input").fill("/webgpu\\s+compute/i");
await page.locator(".ytt-keyword-input").press("Enter");
await page.waitForFunction(() => !document.getElementById("h-custom-re")?.hasAttribute("data-ytt-group-hidden"));
const kwActionLabel = await page.locator('[data-ytt-action="toggle-keywords"]').textContent();
check(
  "adding plain and /regex/i keywords in 主题词 drawer matches Home cards immediately and updates count badge",
  kwActionLabel === "主题词 (4)" && (await visibleHome()).includes("h-custom-plain") && (await visibleHome()).includes("h-custom-re"),
  { kwActionLabel, visible: await visibleHome() },
);

// Remove custom keyword "Zig" via × button.
await page.locator('.ytt-keyword-chip[data-keyword="Zig"] .ytt-keyword-chip-remove').click();
await page.waitForFunction(() => document.getElementById("h-custom-plain")?.hasAttribute("data-ytt-group-hidden"));
check("removing a custom keyword via × updates Home filtering immediately", !(await visibleHome()).includes("h-custom-plain"), await visibleHome());

// Verify topic matcher cache invalidates when an LWW merge updates IT keywords with a timestamp
// older than state.updatedAt (so merged state.updatedAt does not increase).
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  contents.insertAdjacentHTML(
    "beforeend",
    '<ytd-rich-item-renderer class="video" id="h-lww-kw"><a href="/watch?v=hlww">t</a><h3>Haskell Monads Explained</h3><a href="/@unsub_hs">FP Lab</a></ytd-rich-item-renderer>',
  );
});
await page.waitForFunction(() => document.getElementById("h-lww-kw")?.hasAttribute("data-ytt-group-hidden"));
const sameUpdatedAtMerge = await popup.evaluate(async () => {
  const cur = await YTTGroups.getLocal();
  const baseTs = cur.updatedAt;
  const itGroup = cur.groups.find((g) => g.id === "g_it");
  // Bump an unrelated group far ahead so state.updatedAt stays fixed at baseTs + 50000.
  await YTTGroups.importJson({
    version: 1,
    updatedAt: baseTs + 50000,
    groups: [{ id: "g_legacy", name: "Legacy Bumped", order: 4, collapsed: false, updatedAt: baseTs + 50000, subgroups: [] }],
    channels: {},
    tombstones: {},
  });
  const tsBefore = (await YTTGroups.getLocal()).updatedAt;
  // Now merge an IT keyword update whose timestamp is newer than g_it.updatedAt but strictly < state.updatedAt.
  await YTTGroups.importJson({
    version: 1,
    updatedAt: itGroup.updatedAt + 100,
    groups: [{ ...itGroup, keywords: [...(itGroup.keywords || []), "Haskell"], updatedAt: itGroup.updatedAt + 100 }],
    channels: {},
    tombstones: {},
  });
  const tsAfter = (await YTTGroups.getLocal()).updatedAt;
  return { tsBefore, tsAfter };
});
await page.waitForFunction(() => !document.getElementById("h-lww-kw")?.hasAttribute("data-ytt-group-hidden"));
check(
  "topic matcher cache invalidates after LWW merge even when state.updatedAt stays unchanged",
  sameUpdatedAtMerge.tsBefore === sameUpdatedAtMerge.tsAfter && (await visibleHome()).includes("h-lww-kw"),
  sameUpdatedAtMerge,
);

// Toggle to 仅组内频道 -> hides all non-member topic-matched videos.
await page.locator('[data-ytt-mode="channels"]').click();
await page.waitForFunction(() => document.getElementById("h-it-domain")?.hasAttribute("data-ytt-group-hidden"));
check("switching Home mode to 仅组内频道 hides unsubscribed topic videos and keeps only member channels", (await visibleHome()).join() === "h-member", await visibleHome());

// Toggle back to 含同主题推荐 and verify VTuber & Galgame domain expansion.
await page.locator('[data-ytt-mode="topic"]').click();
await page.locator('.ytt-group-tab', { hasText: "VTuber" }).click();
await page.waitForFunction(() => !document.getElementById("h-vtuber")?.hasAttribute("data-ytt-group-hidden"));
const vtVisible = await visibleHome();
await page.locator('.ytt-group-tab', { hasText: "Galgame" }).click();
await page.waitForFunction(() => !document.getElementById("h-gal")?.hasAttribute("data-ytt-group-hidden"));
const galVisible = await visibleHome();
check(
  "switching top tabs applies VTuber and Galgame domain expansions without false-matching Adventure",
  vtVisible.join() === "h-vtuber" && galVisible.join() === "h-gal",
  { vtVisible, galVisible },
);

// Subscriptions defaults to 仅组内频道 and can be toggled to 含同主题推荐 on demand.
await page.locator('.ytt-group-tab', { hasText: "全部" }).click();
await page.goto("https://www.youtube.com/feed/subscriptions");
await page.waitForSelector(".ytt-filter-bar .ytt-group-tabs");
await page.evaluate(() => {
  const c = document.querySelector('ytd-browse[page-subtype="subscriptions"] #contents');
  c.insertAdjacentHTML(
    "afterbegin",
    '<ytd-rich-item-renderer class="video" id="sub-topic-rust"><a href="/watch?v=sr">v</a><h3>Rust Async Internals</h3><a href="/@other_rust">Other Rust</a></ytd-rich-item-renderer>',
  );
});
await page.locator('.ytt-group-tab', { hasText: "IT" }).click();
await page.waitForSelector(".ytt-filter-subbar");
const subsDefaultMode = await page.evaluate(() => ({
  mode: document.querySelector(".ytt-mode-btn.ytt-active")?.dataset.yttMode,
  rustHidden: document.getElementById("sub-topic-rust").hasAttribute("data-ytt-group-hidden"),
}));
await page.locator('[data-ytt-mode="topic"]').click();
await page.waitForFunction(() => !document.getElementById("sub-topic-rust")?.hasAttribute("data-ytt-group-hidden"));
check(
  "Subscriptions defaults to 仅组内频道 and can toggle 含同主题推荐 on demand",
  subsDefaultMode.mode === "channels" && subsDefaultMode.rustHidden,
  subsDefaultMode,
);
await page.locator('.ytt-group-tab', { hasText: "全部" }).click();

// ---- cross-world bounded auto-continuation pump (grid.js MAIN <-> groups.js ISOLATED) --
// Case 1: Initial feed has only 2 matching cards; mock Polymer continuation appends 4 matching
// cards per batch asynchronously -> automatically pumps until >= 16 visible matches and stops cleanly.
await page.goto("https://www.youtube.com/");
await page.waitForSelector(".ytt-filter-bar .ytt-group-tabs");
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  const card = (id, title, href, author) =>
    `<ytd-rich-item-renderer class="video" id="${id}"><a href="/watch?v=${id}">t</a><h3>${title}</h3><a href="${href}">${author}</a></ytd-rich-item-renderer>`;
  const initial = [];
  for (let i = 0; i < 2; i++) initial.push(card(`p-init-m-${i}`, `Rust Match Init ${i}`, `/@u_m_${i}`, `Dev ${i}`));
  for (let i = 0; i < 8; i++) initial.push(card(`p-init-x-${i}`, `Cooking Video ${i}`, `/@u_x_${i}`, `Chef ${i}`));
  contents.innerHTML = initial.join("");

  const cont = document.createElement("ytd-continuation-item-renderer");
  cont.id = "mock-cont-grow";
  window.__pumpGrowCalls = 0;
  let batchNo = 0;
  cont.polymerController = {
    spinnerActive: false,
    triggerContinuation() {
      window.__pumpGrowCalls++;
      const curBatch = ++batchNo;
      setTimeout(() => {
        const frag = document.createElement("div");
        const html = [];
        for (let i = 0; i < 4; i++) html.push(card(`p-b${curBatch}-m-${i}`, `TypeScript Batch ${curBatch}-${i}`, `/@u_bm_${curBatch}_${i}`, `Coder ${i}`));
        for (let i = 0; i < 6; i++) html.push(card(`p-b${curBatch}-x-${i}`, `Travel Vlog ${curBatch}-${i}`, `/@u_bx_${curBatch}_${i}`, `Traveler ${i}`));
        frag.innerHTML = html.join("");
        while (frag.firstElementChild) contents.insertBefore(frag.firstElementChild, cont);
      }, 60);
    },
  };
  contents.append(cont);
});
await page.locator('.ytt-group-tab', { hasText: "IT" }).click();
await page.waitForFunction(() => {
  const vis = [...document.querySelectorAll('ytd-browse[page-subtype="home"] .video')].filter((el) => getComputedStyle(el).display !== "none").length;
  const meta = document.querySelector(".ytt-filter-bar-meta")?.textContent || "";
  return vis >= 16 && !meta.includes("正在加载更多");
}, { timeout: 6000 });
const growCallsAtStop = await page.evaluate(() => window.__pumpGrowCalls);
await page.waitForTimeout(1100);
const growAfterSettle = await page.evaluate(() => ({
  callsAfterWait: window.__pumpGrowCalls,
  visibleCount: [...document.querySelectorAll('ytd-browse[page-subtype="home"] .video')].filter((el) => getComputedStyle(el).display !== "none").length,
  meta: document.querySelector(".ytt-filter-bar-meta")?.textContent || "",
}));
check(
  "cross-world auto-continuation pumps async batches until >= 16 visible videos and stops cleanly with no runaway calls",
  growCallsAtStop >= 4 && growAfterSettle.callsAfterWait === growCallsAtStop && growAfterSettle.visibleCount >= 16 && !growAfterSettle.meta.includes("正在加载更多"),
  { growCallsAtStop, ...growAfterSettle },
);
await page.locator('.ytt-group-tab', { hasText: "全部" }).click();

// Case 2: Stall guard — continuation renderer returns 0 new cards -> stops after 2 ticks cleanly.
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  contents.innerHTML =
    '<ytd-rich-item-renderer class="video" id="stall-m0"><a href="/watch?v=sm0">t</a><h3>Rust Stall Test</h3><a href="/@u_s0">Dev</a></ytd-rich-item-renderer>';
  const cont = document.createElement("ytd-continuation-item-renderer");
  cont.id = "mock-cont-stall";
  window.__pumpStallCalls = 0;
  cont.polymerController = {
    spinnerActive: false,
    triggerContinuation() {
      window.__pumpStallCalls++;
    },
  };
  contents.append(cont);
});
await page.locator('.ytt-group-tab', { hasText: "IT" }).click();
await page.waitForFunction(() => document.querySelector(".ytt-filter-bar-meta")?.textContent.includes("正在加载更多"));
await page.waitForFunction(() => !document.querySelector(".ytt-filter-bar-meta")?.textContent.includes("正在加载更多"), { timeout: 4000 });
const stallCallsAtStop = await page.evaluate(() => window.__pumpStallCalls);
await page.waitForTimeout(1000);
const stallCallsLater = await page.evaluate(() => window.__pumpStallCalls);
check(
  "continuation pump stops cleanly after 2 stalled ticks with no growth and clears loading indicator",
  stallCallsAtStop === 2 && stallCallsLater === 2,
  { stallCallsAtStop, stallCallsLater },
);
await page.locator('.ytt-group-tab', { hasText: "全部" }).click();

// Case 3: 6-batch cap + Scroll Trust Guard — each batch adds only 1 matching card (never reaches 16);
// pump must stop at 6 batches and synthetic window scroll events MUST NOT reset the cap.
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  contents.innerHTML =
    '<ytd-rich-item-renderer class="video" id="cap-m0"><a href="/watch?v=cm0">t</a><h3>Rust Cap Init</h3><a href="/@u_c0">Dev</a></ytd-rich-item-renderer>';
  const cont = document.createElement("ytd-continuation-item-renderer");
  cont.id = "mock-cont-cap";
  window.__pumpCapCalls = 0;
  cont.polymerController = {
    spinnerActive: false,
    triggerContinuation() {
      const n = ++window.__pumpCapCalls;
      setTimeout(() => {
        const div = document.createElement("div");
        div.innerHTML = `<ytd-rich-item-renderer class="video" id="cap-m${n}"><a href="/watch?v=cm${n}">t</a><h3>Rust Cap ${n}</h3><a href="/@u_c${n}">Dev</a></ytd-rich-item-renderer>`;
        contents.insertBefore(div.firstElementChild, cont);
      }, 40);
    },
  };
  contents.append(cont);
});
await page.locator('.ytt-group-tab', { hasText: "IT" }).click();
await page.waitForFunction(() => window.__pumpCapCalls >= 6, { timeout: 6000 });
await page.waitForFunction(() => !document.querySelector(".ytt-filter-bar-meta")?.textContent.includes("正在加载更多"), { timeout: 3000 });
const capCallsAtStop = await page.evaluate(() => window.__pumpCapCalls);
// Fire synthetic scroll events (isTrusted === false) to verify Scroll Trust Guard blocks cap reset.
await page.evaluate(() => {
  window.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("scroll"));
});
await page.waitForTimeout(1000);
const capCallsAfterSyntheticScroll = await page.evaluate(() => window.__pumpCapCalls);
check(
  "continuation pump caps at 6 batches and ignores synthetic scroll events (isTrusted guard)",
  capCallsAtStop === 6 && capCallsAfterSyntheticScroll === 6,
  { capCallsAtStop, capCallsAfterSyntheticScroll },
);
await page.locator('.ytt-group-tab', { hasText: "全部" }).click();

// Case 4: CSS-hidden matched cards (Shorts & Mixes hidden by content.css, PLUS matched cards
// nested inside hidden ytd-rich-section-renderer shelves) must NOT count toward visibleCount or
// satisfy the 16-video continuation target, AND a late-arriving continuation renderer must NOT
// find the pump budget prematurely exhausted.
await popup.uncheck("#hideShelves");
await page.waitForTimeout(100);
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  const html = [];
  // 2 visible matching videos + 8 Shorts + 8 Mixes + 14 matching cards nested inside 2 shelves (no continuation yet!).
  for (let i = 0; i < 2; i++) {
    html.push(`<ytd-rich-item-renderer class="video" id="css-vis-${i}"><a href="/watch?v=cv${i}">t</a><h3>Rust Visible ${i}</h3><a href="/@u_cv_${i}">Dev</a></ytd-rich-item-renderer>`);
  }
  for (let i = 0; i < 8; i++) {
    html.push(`<ytd-rich-item-renderer class="short" id="css-short-${i}"><a href="/shorts/rs${i}">t</a><h3>Rust Short ${i}</h3><a href="/@u_cs_${i}">Dev</a></ytd-rich-item-renderer>`);
  }
  for (let i = 0; i < 8; i++) {
    html.push(`<ytd-rich-item-renderer class="mix" id="css-mix-${i}"><a href="/watch?v=rm${i}&list=RDrm${i}">t</a><h3>Rust Mix ${i}</h3><a href="/@u_cm_${i}">Dev</a></ytd-rich-item-renderer>`);
  }
  for (let s = 0; s < 2; s++) {
    const shelfCards = [];
    for (let j = 0; j < 7; j++) {
      shelfCards.push(`<ytd-rich-item-renderer class="video" id="shelf-v-${s}-${j}"><a href="/watch?v=sv${s}_${j}">t</a><h3>Rust Shelf Card ${s}-${j}</h3><a href="/@u_sv_${s}_${j}">Dev</a></ytd-rich-item-renderer>`);
    }
    html.push(`<ytd-rich-section-renderer class="topic-shelf" id="nested-shelf-${s}"><ytd-rich-shelf-renderer>${shelfCards.join("")}</ytd-rich-shelf-renderer></ytd-rich-section-renderer>`);
  }
  contents.innerHTML = html.join("");
});
await page.locator('.ytt-group-tab', { hasText: "IT" }).click();
await page.waitForSelector(".ytt-filter-subbar");
await page.waitForTimeout(150);
const beforeLateContMeta = await page.locator(".ytt-filter-bar-meta").textContent();

// Mount continuation renderer AFTER initial filtering ran with no continuation element present.
await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] #contents');
  const cont = document.createElement("ytd-continuation-item-renderer");
  cont.id = "mock-cont-late";
  window.__pumpLateCalls = 0;
  let batchNo = 0;
  cont.polymerController = {
    spinnerActive: false,
    triggerContinuation() {
      window.__pumpLateCalls++;
      const curBatch = ++batchNo;
      setTimeout(() => {
        const div = document.createElement("div");
        const batchHtml = [];
        for (let i = 0; i < 5; i++) {
          batchHtml.push(`<ytd-rich-item-renderer class="video" id="late-v-${curBatch}-${i}"><a href="/watch?v=lv${curBatch}_${i}">t</a><h3>Rust Late Batch ${curBatch}-${i}</h3><a href="/@u_lb_${curBatch}_${i}">Dev</a></ytd-rich-item-renderer>`);
        }
        div.innerHTML = batchHtml.join("");
        while (div.firstElementChild) contents.insertBefore(div.firstElementChild, cont);
      }, 50);
    },
  };
  contents.append(cont);
});
await page.waitForFunction(() => {
  const vis = [...document.querySelectorAll('ytd-browse[page-subtype="home"] ytd-rich-item-renderer')].filter((el) => el.getClientRects().length > 0).length;
  const meta = document.querySelector(".ytt-filter-bar-meta")?.textContent || "";
  return vis >= 16 && !meta.includes("正在加载更多");
}, { timeout: 6000 });
const lateRes = await page.evaluate(() => ({
  calls: window.__pumpLateCalls,
  visibleCount: [...document.querySelectorAll('ytd-browse[page-subtype="home"] ytd-rich-item-renderer')].filter((el) => el.getClientRects().length > 0).length,
  meta: document.querySelector(".ytt-filter-bar-meta")?.textContent || "",
}));
check(
  "CSS-hidden Shorts/Mixes and nested hidden-shelf cards do not inflate visibleCount, and late-arriving continuation still pumps to >= 16 visible videos",
  beforeLateContMeta.includes("显示 2 个视频") && lateRes.calls >= 3 && lateRes.visibleCount >= 16 && !lateRes.meta.includes("正在加载更多"),
  { beforeLateContMeta, ...lateRes },
);
await popup.check("#hideShelves");
await page.locator('.ytt-group-tab', { hasText: "全部" }).click();

check("no errors on the page", errors.length === 0, errors);

await ctx.close();
server.close();
fs.rmSync(dir, { recursive: true, force: true });
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`);
process.exit(failed ? 1 : 0);
