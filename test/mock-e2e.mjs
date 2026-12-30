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
const MOCK_SAPISID = "SYNTHETIC_SAPISID_TEST_12345";
const MOCK_YTCFG_SCRIPT = `
document.cookie = "SAPISID=${MOCK_SAPISID}; path=/";
window.ytcfg = {
  data_: {
    INNERTUBE_API_KEY: "MOCK_KEY",
    INNERTUBE_CLIENT_NAME: 1,
    INNERTUBE_CLIENT_VERSION: "2.20261230.00.00",
    SESSION_INDEX: 0,
    VISITOR_DATA: "MOCK_VISITOR_DATA",
    INNERTUBE_CONTEXT: { client: { clientName: "WEB", clientVersion: "2.20261230.00.00", hl: "zh-CN", gl: "US" } },
  },
  get(k) { return this.data_[k]; },
};
`;

const PAGE = `<!doctype html><html><head><style>
body{margin:0;font-family:sans-serif}
ytd-rich-grid-renderer{display:block}
#contents{display:flex;flex-wrap:wrap}
ytd-rich-item-renderer{display:block;height:40px;width:calc(100%/var(--ytd-rich-grid-items-per-row))}
ytd-rich-section-renderer{display:flex;width:100%;height:40px}
yt-lockup-view-model,ytd-reel-shelf-renderer,ytd-compact-radio-renderer,ytd-horizontal-card-list-renderer{display:block;height:20px}
#movie_player{position:relative;width:800px;height:450px;background:#222}
.ytp-right-controls-left{display:flex;position:absolute;right:0;bottom:0;height:40px}
.ytp-button{height:40px}
ytd-feed-filter-chip-bar-renderer #chips{display:flex;align-items:center;overflow-x:auto;padding:0 16px}
yt-chip-cloud-chip-renderer{display:inline-flex;margin:12px 12px 12px 0}
.ytChipShapeButtonReset{border:0;background:transparent;padding:0;cursor:pointer}
.ytChipShapeChip{height:32px;padding:0 12px;border-radius:8px;display:inline-flex;align-items:center;background:rgba(0,0,0,0.05);color:#0f0f0f;font-size:14px}
.ytChipShapeChip.ytChipShapeActive{background:#0f0f0f;color:#fff}
</style></head><body>
<ytd-masthead><a id="logo" href="/">YouTube</a></ytd-masthead>
<input id="search" />
<ytd-browse page-subtype="home"><ytd-rich-grid-renderer>
<div id="header">
  <ytd-feed-filter-chip-bar-renderer>
    <iron-selector id="chips" activate-event="" role="tablist" selected-attribute="selected">
      <yt-chip-cloud-chip-renderer selected id="native-chip-all"><chip-shape><button class="ytChipShapeButtonReset" role="tab" aria-selected="true"><div class="ytChipShapeChip ytChipShapeActive"><div class="ytChipShapeText">全部</div></div></button></chip-shape></yt-chip-cloud-chip-renderer>
      <yt-chip-cloud-chip-renderer id="native-chip-music"><chip-shape><button class="ytChipShapeButtonReset" role="tab" aria-selected="false"><div class="ytChipShapeChip"><div class="ytChipShapeText">音乐</div></div></button></chip-shape></yt-chip-cloud-chip-renderer>
      <yt-chip-cloud-chip-renderer id="native-chip-gaming"><chip-shape><button class="ytChipShapeButtonReset" role="tab" aria-selected="false"><div class="ytChipShapeChip"><div class="ytChipShapeText">游戏</div></div></button></chip-shape></yt-chip-cloud-chip-renderer>
      <yt-chip-cloud-chip-renderer id="native-chip-recent"><chip-shape><button class="ytChipShapeButtonReset" role="tab" aria-selected="false"><div class="ytChipShapeChip"><div class="ytChipShapeText">最近上传</div></div></button></chip-shape></yt-chip-cloud-chip-renderer>
    </iron-selector>
  </ytd-feed-filter-chip-bar-renderer>
</div>
<div id="contents">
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
<ytd-guide-section-renderer class="subs-section">
  <a href="/feed/subscriptions">订阅内容</a>
  <a href="/feed/channels">全部订阅</a>
  <a href="/@gal_sub1"><span class="title">Gal Sub Studio</span></a>
  <a href="/@dom_sub_extra"><span class="title">DOM Guide Sub</span></a>
</ytd-guide-section-renderer>
</div></ytd-guide-renderer>
<script>
${MOCK_YTCFG_SCRIPT}
window.__nativeAllClicks = 0;
window.__nativeMusicClicks = 0;
const setNativeSelectedChip = (activeId) => {
  for (const chip of document.querySelectorAll("yt-chip-cloud-chip-renderer")) {
    const on = chip.id === activeId;
    chip.toggleAttribute("selected", on);
    chip.classList.toggle("iron-selected", on);
    chip.querySelector("button")?.setAttribute("aria-selected", String(on));
    chip.querySelector(".ytChipShapeChip")?.classList.toggle("ytChipShapeActive", on);
  }
};
document.getElementById("native-chip-all").addEventListener("click", () => { window.__nativeAllClicks++; setNativeSelectedChip("native-chip-all"); });
document.getElementById("native-chip-music").addEventListener("click", () => { window.__nativeMusicClicks++; setNativeSelectedChip("native-chip-music"); });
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

const GUIDE_HTML = `<ytd-masthead><a id="logo" href="/">YouTube</a></ytd-masthead><ytd-guide-renderer><div id="sections">
<ytd-guide-section-renderer class="primary-section"><a href="/">首页</a></ytd-guide-section-renderer>
<ytd-guide-section-renderer class="subs-section">
  <a href="/feed/subscriptions">订阅内容</a>
  <a href="/feed/channels">全部订阅</a>
  <a href="/@gal_sub1"><span class="title">Gal Sub Studio</span></a>
  <a href="/@dom_sub_extra"><span class="title">DOM Guide Sub</span></a>
</ytd-guide-section-renderer>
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

// ---- Mock InnerTube 2026 payload builders (lockupViewModel + videoRenderer) -----------
const innertubeLog = [];

const makeLockupItem = ({ videoId, title, channelName, channelId, handle, duration = "12:30", views = "2.4万次观看", published = "1天前", contentType = "LOCKUP_CONTENT_TYPE_VIDEO", badgeStyle = "", urlPrefix = "/watch?v=", withAvatar = true, playlistId = "", singleRowMeta = false, watchedPercent = 0, feedbackToken = "" }) => {
  const tapUrl = urlPrefix === "/shorts/" ? `/shorts/${videoId}` : playlistId ? `/watch?v=${videoId}&list=${playlistId}` : `/watch?v=${videoId}`;
  const onTapCmd =
    urlPrefix === "/shorts/"
      ? { commandMetadata: { webCommandMetadata: { url: tapUrl } }, reelWatchEndpoint: { videoId } }
      : { commandMetadata: { webCommandMetadata: { url: tapUrl } }, watchEndpoint: playlistId ? { videoId, playlistId } : { videoId } };
  const bareViews = String(views || "").replace(/次观看| views$/i, "").trim();
  const metadataRows = withAvatar
    ? singleRowMeta
      ? [
          {
            metadataParts: [
              { text: { content: channelName } },
              {
                leadingIcon: { sources: [{ clientResource: { imageName: "EYE" } }] },
                accessibilityLabel: views,
                text: { content: bareViews },
              },
              { text: { content: published } },
            ],
          },
        ]
      : [
          { metadataParts: [{ text: { content: channelName } }] },
          { metadataParts: [{ text: { content: views } }, { text: { content: published } }] },
        ]
    : [{ metadataParts: [{ text: { content: views } }, { text: { content: published } }] }];
  const lockupMeta = {
    title: { content: title },
    metadata: { contentMetadataViewModel: { metadataRows } },
  };
  if (feedbackToken) {
    lockupMeta.menuButton = {
      buttonViewModel: {
        onTap: {
          innertubeCommand: {
            showSheetCommand: {
              panelLoadingStrategy: {
                inlineContent: {
                  sheetViewModel: {
                    content: {
                      listViewModel: {
                        listItems: [
                          {
                            listItemViewModel: {
                              title: { content: "不推荐此频道" },
                              rendererContext: {
                                commandContext: {
                                  onTap: {
                                    serialCommand: {
                                      commands: [{ innertubeCommand: { feedbackEndpoint: { feedbackToken: `dont_rec_${videoId}` } } }],
                                    },
                                  },
                                },
                              },
                            },
                          },
                          {
                            listItemViewModel: {
                              // Match real YouTube FEsubscriptions menu label ("隐藏" without NOT_INTERESTED icon).
                              title: { content: "隐藏" },
                              rendererContext: {
                                commandContext: {
                                  onTap: {
                                    serialCommand: {
                                      commands: [{ innertubeCommand: { feedbackEndpoint: { feedbackToken } } }],
                                    },
                                  },
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
  }
  if (withAvatar) {
    lockupMeta.image = {
      decoratedAvatarViewModel: {
        avatar: { avatarViewModel: { image: { sources: [{ url: `https://example.com/${videoId}-av.jpg` }] } } },
        rendererContext: {
          commandContext: {
            onTap: {
              innertubeCommand: {
                commandMetadata: { webCommandMetadata: { url: handle || `/channel/${channelId}` } },
                browseEndpoint: { browseId: channelId || "", canonicalBaseUrl: handle || "" },
              },
            },
          },
        },
      },
    };
  }
  const bottomOverlay = {
    badges: [{ thumbnailBadgeViewModel: { text: duration, badgeStyle: badgeStyle || "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT" } }],
  };
  if (watchedPercent > 0) {
    bottomOverlay.progressBar = { thumbnailOverlayProgressBarViewModel: { startPercent: watchedPercent } };
  }
  return {
    richItemRenderer: {
      content: {
        lockupViewModel: {
          contentType,
          contentId: videoId,
          rendererContext: { commandContext: { onTap: { innertubeCommand: onTapCmd } } },
          contentImage: {
            thumbnailViewModel: {
              image: { sources: [{ url: `https://example.com/${videoId}-thumb.jpg` }] },
              overlays: [{ thumbnailBottomOverlayViewModel: bottomOverlay }],
            },
          },
          metadata: { lockupMetadataViewModel: lockupMeta },
        },
      },
    },
  };
};

const makeVideoRendererItem = ({ videoId, title, channelName, channelId, handle, duration = "15:20", views = "8.1万次观看", published = "3天前", urlPrefix = "/watch?v=", playlistId = "", watchedPercent = 0, feedbackToken = "", feedbackLabel = "不感兴趣", feedbackIcon = "NOT_INTERESTED" }) => {
  const navUrl = urlPrefix === "/shorts/" ? `/shorts/${videoId}` : playlistId ? `/watch?v=${videoId}&list=${playlistId}` : `/watch?v=${videoId}`;
  const vr = {
    videoId,
    title: { runs: [{ text: title }] },
    thumbnail: { thumbnails: [{ url: `https://example.com/${videoId}-vr.jpg` }] },
    lengthText: { simpleText: duration },
    shortViewCountText: { simpleText: views },
    publishedTimeText: { simpleText: published },
    navigationEndpoint:
      urlPrefix === "/shorts/"
        ? { commandMetadata: { webCommandMetadata: { url: navUrl } }, reelWatchEndpoint: { videoId } }
        : { commandMetadata: { webCommandMetadata: { url: navUrl } }, watchEndpoint: playlistId ? { videoId, playlistId } : { videoId } },
    ownerText: {
      runs: [
        {
          text: channelName,
          navigationEndpoint: {
            commandMetadata: { webCommandMetadata: { url: handle || `/channel/${channelId}` } },
            browseEndpoint: { browseId: channelId || "", canonicalBaseUrl: handle || "" },
          },
        },
      ],
    },
    channelThumbnailSupportedRenderers: {
      channelThumbnailWithLinkRenderer: {
        thumbnail: { thumbnails: [{ url: `https://example.com/${videoId}-ch.jpg` }] },
      },
    },
  };
  if (watchedPercent > 0) {
    vr.thumbnailOverlays = [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: watchedPercent } }];
  }
  if (feedbackToken) {
    vr.menu = {
      menuRenderer: {
        items: [
          {
            menuServiceItemRenderer: {
              text: { runs: [{ text: feedbackLabel }] },
              icon: { iconType: feedbackIcon },
              serviceEndpoint: { feedbackEndpoint: { feedbackToken } },
            },
          },
        ],
      },
    };
  }
  return { videoRenderer: vr };
};

const makeContItem = (token) => ({
  continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } },
});

const SUBS_PAGE_1_ITEMS = [
  makeLockupItem({ videoId: "sub_gal_1", title: "Gal Sub 2026 Review Ep 1", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "18:45", singleRowMeta: true, views: "367次观看", published: "2小时前", feedbackToken: "tok_sub_gal_1" }),
  makeLockupItem({ videoId: "sub_gal_2", title: "Gal Sub Visual Novel Deep Dive", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "24:10", watchedPercent: 40 }),
  makeLockupItem({ videoId: "sub_gal_watched_100", title: "Gal Sub Already Finished Ep", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "31:00", singleRowMeta: true, views: "1.2万次观看", published: "5天前", watchedPercent: 100 }),
  // Progress-less FEsubscriptions item whose /search duplicate carries 95% watched progress: must still be filtered under hide_85/hide_any and show 95% bar + member badge under show_all.
  makeLockupItem({ videoId: "sub_gal_late_w95", title: "Gal Sub Watched on Search Only", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "19:20", singleRowMeta: true, views: "4,200次观看", published: "1天前", watchedPercent: 0 }),
  // Watched-100% video of Gal LowFreq Archive: must stay excluded even when channel backfill omits progress.
  makeLockupItem({ videoId: "lowfreq_watched_100", title: "Gal LowFreq Already Watched", channelName: "Gal LowFreq Archive", channelId: "UCGALLOWFREQ0000000001", handle: "/@gal_lowfreq", duration: "25:00", watchedPercent: 100 }),
  makeLockupItem({ videoId: "sub_gal_3", title: "VN Music OST Commentary", channelName: "Gal Sub Two", channelId: "UCGALSUB00000000000002", handle: "/@gal_sub2", duration: "14:05" }),
  // Noise inside FEsubscriptions that MUST be filtered out (Short <60s & Playlist).
  makeLockupItem({ videoId: "sub_gal_short", title: "Gal Short Clip", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "0:42", badgeStyle: "THUMBNAIL_OVERLAY_BADGE_STYLE_SHORTS", urlPrefix: "/shorts/" }),
  makeLockupItem({ videoId: "sub_gal_list", title: "Gal Mix Playlist", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST", playlistId: "PLGAL99" }),
  // IT member & batch channels.
  makeLockupItem({ videoId: "sub_it_1", title: "Rust Async Runtime Architecture", channelName: "KernelCraft Official Channel TV", channelId: "UCITMEM000000000000001", handle: "/@it_member", duration: "22:00" }),
  makeLockupItem({ videoId: "sub_batch_1", title: "Batch Channel One Episode", channelName: "Batch Creator Alpha", channelId: "UCBATCH000000000000001", handle: "/@batch_ch1", duration: "16:12" }),
  makeLockupItem({ videoId: "sub_batch_2", title: "Batch Channel Two Episode", channelName: "Batch Creator Beta", channelId: "UCBATCH000000000000002", handle: "/@batch_ch2", duration: "19:33" }),
  // Handleless UC title-fallback video + same-named cross-UC impostor in FEsubscriptions.
  makeLockupItem({ videoId: "sub_hl_gal_1", title: "Handleless Gal Member Episode", channelName: "Handleless Gal Member", channelId: "", handle: "/@hl_gal_mem", duration: "15:10" }),
  makeLockupItem({ videoId: "sub_same_name_other_uc", title: "Impostor Same Name Different UC", channelName: "Handleless Gal Member", channelId: "UCOTHERNAME00000000009", handle: "/@impostor_gal", duration: "16:20" }),
  // PocketTube handleless UC title-fallback videos (expose only /@c3, /@c4, /@shared_hdl).
  makeLockupItem({ videoId: "sub_pt_c3", title: "Rust Borrow Checker Notes", channelName: "Channel 3", channelId: "", handle: "/@c3", duration: "11:20" }),
  makeLockupItem({ videoId: "sub_pt_c4", title: "Web CSS Grid Layout Tricks", channelName: "Channel 4", channelId: "", handle: "/@c4", duration: "13:40" }),
  makeLockupItem({ videoId: "sub_pt_ambig", title: "Shared Title Broadcast", channelName: "Shared Title", channelId: "", handle: "/@shared_hdl", duration: "10:15" }),
  // Unrelated subscribed channel (must never appear in gal or IT workspaces).
  makeLockupItem({ videoId: "sub_other_1", title: "Weekend Baking Sourdough", channelName: "Baker Daily", channelId: "UCBAKER000000000000001", handle: "/@baker_daily", duration: "17:00" }),
  makeContItem("subs_cont_p2"),
];

const SUBS_PAGE_2_ITEMS = [
  makeLockupItem({ videoId: "sub_gal_p2_1", title: "Gal Sub Page 2 Deep Dive", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "21:15" }),
  makeLockupItem({ videoId: "sub_gal_p2_2", title: "Gal Sub Two Page 2 Soundtrack", channelName: "Gal Sub Two", channelId: "UCGALSUB00000000000002", handle: "/@gal_sub2", duration: "15:50" }),
  makeLockupItem({ videoId: "sub_other_p2", title: "Garden Pruning Tips", channelName: "Garden Life", channelId: "UCGARDEN00000000000001", handle: "/@garden_life", duration: "12:10" }),
];

let mockFailWatchLater = false;
let mockFailFeedbackStatus = 0;

const handleInnerTube = (pathname, req, body) => {
  innertubeLog.push({ endpoint: pathname, headers: { ...req.headers }, body });

  if (pathname === "/youtubei/v1/navigation/resolve_url") {
    const urlStr = String(body?.url || "");
    if (urlStr.includes("/@gal_lowfreq")) {
      return { endpoint: { browseEndpoint: { browseId: "UCGALLOWFREQ0000000001", params: "EgZ2aWRlb3PyBgQKAjoA" } } };
    }
    if (urlStr.includes("/@batch_ch1")) {
      return { endpoint: { browseEndpoint: { browseId: "UCBATCH000000000000001", params: "EgZ2aWRlb3PyBgQKAjoA" } } };
    }
    return { endpoint: { browseEndpoint: { browseId: "UCFALLBACK000000000001", params: "EgZ2aWRlb3PyBgQKAjoA" } } };
  }

  if (pathname === "/youtubei/v1/browse") {
    if (body?.continuation === "subs_cont_p2") {
      return { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: SUBS_PAGE_2_ITEMS } }] };
    }
    if (body?.continuation === "ch_lowfreq_p2") {
      return {
        metadata: {
          channelMetadataRenderer: {
            title: "Gal LowFreq Archive",
            externalId: "UCGALLOWFREQ0000000001",
            vanityChannelUrl: "http://www.youtube.com/@gal_lowfreq",
            avatar: { thumbnails: [{ url: "https://example.com/lowfreq-av.jpg" }] },
          },
        },
        onResponseReceivedActions: [
          {
            appendContinuationItemsAction: {
              continuationItems: [
                makeLockupItem({ videoId: "lowfreq_v3", title: "LowFreq Retro VN Retrospective Pt 3", withAvatar: false, duration: "27:00" }),
              ],
            },
          },
        ],
      };
    }
    if (body?.browseId === "FEsubscriptions") {
      return {
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [{ tabRenderer: { content: { richGridRenderer: { contents: SUBS_PAGE_1_ITEMS } } } }],
          },
        },
      };
    }
    if (body?.browseId === "FEchannels") {
      const makeCh = (cid, handle, title) => ({
        channelRenderer: {
          channelId: cid,
          title: { simpleText: title },
          thumbnail: { thumbnails: [{ url: `https://example.com/${cid}.jpg` }] },
          navigationEndpoint: {
            commandMetadata: { webCommandMetadata: { url: handle } },
            browseEndpoint: { browseId: cid, canonicalBaseUrl: handle },
          },
        },
      });
      return {
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [
              {
                tabRenderer: {
                  content: {
                    sectionListRenderer: {
                      contents: [
                        {
                          itemSectionRenderer: {
                            contents: [
                              makeCh("UCGALSUB00000000000001", "/@gal_sub1", "Gal Sub Studio"),
                              makeCh("UCGALSUB00000000000002", "/@gal_sub2", "Gal Sub Two"),
                              makeCh("UCGALLOWFREQ0000000001", "/@gal_lowfreq", "Gal LowFreq Archive"),
                              makeCh("UCBATCH000000000000001", "/@batch_ch1", "Batch Creator Alpha"),
                              makeCh("UCBATCH000000000000002", "/@batch_ch2", "Batch Creator Beta"),
                              makeCh("UCHLIMP000000000000001", "/@hl_imp_handle", "Handleless Imported"),
                              makeCh("UCITMEM000000000000001", "/@it_member", "KernelCraft Official Channel TV"),
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      };
    }
    if (String(body?.browseId || "").startsWith("UC")) {
      const bid = body.browseId;
      // 2026 single-channel /videos browse uses lockupViewModel WITHOUT decoratedAvatarViewModel;
      // channel metadata comes from top-level metadata.channelMetadataRenderer.
      const channelMetaMap = {
        UCGALLOWFREQ0000000001: { title: "Gal LowFreq Archive", handle: "/@gal_lowfreq", prefix: "lowfreq" },
        UCBATCH000000000000001: { title: "Batch Creator Alpha", handle: "/@batch_ch1", prefix: "batch1" },
      };
      const meta = channelMetaMap[bid];
      if (!meta) {
        return {
          contents: {
            twoColumnBrowseResultsRenderer: {
              tabs: [{ tabRenderer: { content: { richGridRenderer: { contents: [] } } } }],
            },
          },
        };
      }
      const items = [
        makeLockupItem({ videoId: `${meta.prefix}_v1`, title: `${meta.title} Backfill Video 1`, withAvatar: false, duration: "20:15" }),
        makeLockupItem({ videoId: `${meta.prefix}_v2`, title: `${meta.title} Backfill Video 2`, withAvatar: false, duration: "18:05" }),
        ...(bid === "UCGALLOWFREQ0000000001"
          ? [makeLockupItem({ videoId: "lowfreq_watched_100", title: "Gal LowFreq Already Watched (Backfill No Progress)", withAvatar: false, duration: "25:00" })]
          : []),
        makeLockupItem({ videoId: `${meta.prefix}_short`, title: `${meta.title} Short`, withAvatar: false, duration: "0:30" }),
        // Foreign collab video with explicit author & channel-recommendation lockup must never leak into workspace.
        makeLockupItem({ videoId: "foreign_collab_v1", title: "Foreign Collab Featured", channelName: "Foreign Collab", channelId: "UCFOREIGN0000000000001", handle: "/@foreign_collab", withAvatar: true, duration: "14:00" }),
        {
          richItemRenderer: {
            content: {
              lockupViewModel: {
                contentType: "LOCKUP_CONTENT_TYPE_CHANNEL",
                contentId: "UCCHANREC0000000000001",
                metadata: { lockupMetadataViewModel: { title: { content: "Recommended Channel Card" } } },
              },
            },
          },
        },
      ];
      if (bid === "UCGALLOWFREQ0000000001") items.push(makeContItem("ch_lowfreq_p2"));
      return {
        metadata: {
          channelMetadataRenderer: {
            title: meta.title,
            externalId: bid,
            vanityChannelUrl: `http://www.youtube.com${meta.handle}`,
            avatar: { thumbnails: [{ url: `https://example.com/${meta.prefix}-av.jpg` }] },
          },
        },
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [{ tabRenderer: { content: { richGridRenderer: { contents: items } } } }],
          },
        },
      };
    }
  }

  if (pathname === "/youtubei/v1/browse/edit_playlist") {
    return mockFailWatchLater ? { status: "STATUS_FAILED" } : { status: "STATUS_SUCCEEDED" };
  }

  if (pathname === "/youtubei/v1/feedback") {
    return { feedbackResponses: [{ isProcessed: true }] };
  }

  if (pathname === "/youtubei/v1/search") {
    if (body?.continuation) {
      const m = /^search_p(\d+)_(.+)$/.exec(body.continuation);
      const pageNo = m ? Number(m[1]) : 2;
      const slug = m ? m[2] : "more";
      const items = [];
      for (let i = 0; i < 12; i++) {
        items.push(
          makeVideoRendererItem({
            videoId: `sr_${slug}_p${pageNo}_${i}`,
            title: `Search Page ${pageNo} [${slug}] Video ${i}`,
            channelName: `Explore Creator ${pageNo}-${i}`,
            channelId: `UCEXP${pageNo}${String(i).padStart(17, "0")}`,
            handle: `/@explore_${slug}_${pageNo}_${i}`,
            duration: "14:25",
          }),
        );
      }
      const contItems = [{ itemSectionRenderer: { contents: items } }];
      if (pageNo < 3) contItems.push(makeContItem(`search_p${pageNo + 1}_${slug}`));
      return { onResponseReceivedCommands: [{ appendContinuationItemsAction: { continuationItems: contItems } }] };
    }

    const q = String(body?.query || "default");
    const spKindMap = {
      "EgIIBA==": "fresh",
      CAMSAggE: "pop",
      "EgIIAw==": "relw",
      CAMSAggD: "vieww",
      "EgIIBQ==": "rely",
      CAMSAggF: "viewy",
      "CAM=": "viewa",
    };
    const kind = spKindMap[body?.params || ""] || "rela";
    const isRel = kind === "fresh" || kind.startsWith("rel");
    const slug = `${kind}${createHash("md5").update(q).digest("hex").slice(0, 6)}`;
    const items = [
      // Intentional duplicate of FEsubscriptions video to verify deduplication keeps member badge.
      makeVideoRendererItem({ videoId: "sub_gal_1", title: "Gal Sub 2026 Review Ep 1 (Search Dup)", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "18:45" }),
      // Progress-less /search duplicate of a 100%-watched FEsubscriptions video must still stay hidden.
      makeVideoRendererItem({ videoId: "sub_gal_watched_100", title: "Gal Sub Already Finished Ep (Search Dup)", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "31:00" }),
      // /search duplicate carrying 95% watched progress for a progress-less FEsubscriptions member video.
      makeVideoRendererItem({ videoId: "sub_gal_late_w95", title: "Gal Sub Watched on Search Only (Search Dup)", channelName: "Gal Sub Studio", channelId: "UCGALSUB00000000000001", handle: "/@gal_sub1", duration: "19:20", watchedPercent: 95 }),
      // Search video sharing a handleless member's title MUST NOT match as member or learn handle.
      makeVideoRendererItem({ videoId: `sr_${slug}_impostor`, title: `Search Same Name Trap for ${q}`, channelName: "Handleless Search Only", channelId: "UCSRIMPOSTOR0000000001", handle: "/@sr_impostor", duration: "13:10" }),
      // Noise items that MUST be filtered out: Short (<60s), Playlist (list=), and blockWords hit.
      makeVideoRendererItem({ videoId: `sr_${slug}_short`, title: `Short for ${q}`, channelName: "Short Maker", channelId: "UCSHORT000000000000001", handle: "/@short_maker", duration: "0:35", urlPrefix: "/shorts/" }),
      makeVideoRendererItem({ videoId: `sr_${slug}_list`, title: `Playlist for ${q}`, channelName: "Mix Channel", channelId: "UCMIX00000000000000001", handle: "/@mix_ch", duration: "45:00", playlistId: "PLMIX1" }),
      makeVideoRendererItem({ videoId: `sr_${slug}_blocked`, title: `BlockedSpoiler Review for ${q}`, channelName: "Spoiler Guy", channelId: "UCSPOIL000000000000001", handle: "/@spoiler_guy", duration: "16:00" }),
      // Watched progress test items: 95% hidden by default hide_85, 40% kept with progress bar.
      makeVideoRendererItem({ videoId: `sr_${slug}_w95`, title: `Watched 95% [${q}]`, channelName: "Watched Creator", channelId: "UCWATCHED0000000000001", handle: "/@watched_creator", duration: "14:00", views: "12万次观看", watchedPercent: 95 }),
      makeVideoRendererItem({ videoId: `sr_${slug}_w40`, title: `Watched 40% [${q}]`, channelName: "Halfway Creator", channelId: "UCHALFWAY0000000000001", handle: "/@halfway_creator", duration: "14:00", views: "9万次观看", watchedPercent: 40, feedbackToken: `tok_${slug}_w40` }),
    ];
    for (let i = 0; i < 13; i++) {
      const isNoisyCh = !isRel && i < 2;
      const isUnknownFeedback = !isRel && i === 3;
      const cidPrefix = slug.toUpperCase().replace(/[^A-Z0-9]/g, "X").padEnd(16, "0").slice(0, 16);
      items.push(
        makeVideoRendererItem({
          videoId: `sr_${slug}_1_${i}`,
          title: `Explore [${q}] Result #${i}`,
          channelName: isNoisyCh ? "Noisy Explore Channel" : `Discovery ${slug} #${i}`,
          channelId: isNoisyCh ? "UCNOISYEXP000000000001" : `UCDISC${cidPrefix.slice(0, 12)}${String(i).padStart(4, "0")}`,
          handle: isNoisyCh ? "/@noisy_explore_ch" : `/@disc_${slug}_${i}`,
          duration: `${10 + (i % 9)}:15`,
          views: isRel ? `${(i * 37) % 500 + 1}次观看` : `${60 - i}万次观看`,
          feedbackToken: isUnknownFeedback ? `tok_remove_history_${slug}` : `tok_${slug}_${i}`,
          feedbackLabel: isUnknownFeedback ? "从观看记录中移除" : "不感兴趣",
          feedbackIcon: isUnknownFeedback ? "DELETE" : "NOT_INTERESTED",
        }),
      );
    }
    return {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [{ itemSectionRenderer: { contents: items } }, makeContItem(`search_p2_${slug}`)],
            },
          },
        },
      },
    };
  }

  return {};
};

const server = https.createServer({ key: fs.readFileSync(dir + "/k.pem"), cert: fs.readFileSync(dir + "/c.pem") }, (req, res) => {
  const pathname = new URL(req.url, "https://www.youtube.com").pathname;
  if (pathname === "/favicon.ico") return res.writeHead(204).end();
  if (pathname.startsWith("/youtubei/v1/")) {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        body = {};
      }
      const payload = handleInnerTube(pathname, req, body);
      const status = pathname === "/youtubei/v1/feedback" && mockFailFeedbackStatus ? mockFailFeedbackStatus : 200;
      res.writeHead(status, { "content-type": "application/json;charset=utf-8" }).end(JSON.stringify(payload));
    });
    return;
  }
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
const sidebarPlacement = await page.evaluate(() => document.querySelector("#ytt-guide-groups")?.previousElementSibling?.getAttribute("href") === "/");
check("sidebar #ytt-guide-groups sits right below the 首页 entry", sidebarPlacement);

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

// Clicking a sidebar group on /watch navigates to Home (/) and opens #ytt-group-workspace.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "科技" }).locator(".ytt-guide-main").click();
await page.waitForSelector("#ytt-group-workspace");
const watchToWorkspace = await page.evaluate(() => ({
  pathname: location.pathname,
  hash: location.hash,
  title: document.querySelector("#ytt-group-workspace .ytt-ws-title")?.textContent?.trim(),
  hasLegacyFilterBar: Boolean(document.querySelector(".ytt-filter-bar")),
  nativeHidden: document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents')?.hidden === true,
}));
check(
  "clicking sidebar group on /watch navigates to / and opens #ytt-group-workspace with zero legacy .ytt-filter-bar",
  watchToWorkspace.pathname === "/" &&
    watchToWorkspace.hash.startsWith("#ytt-group=") &&
    watchToWorkspace.title === "科技" &&
    !watchToWorkspace.hasLegacyFilterBar &&
    watchToWorkspace.nativeHidden,
  watchToWorkspace,
);

// Clicking sidebar 首页 exits #ytt-group-workspace cleanly and restores Home native feed.
await page.locator('ytd-guide-renderer a[href="/"]').click();
await page.waitForFunction(() => !document.getElementById("ytt-group-workspace") && document.querySelector('ytd-browse[page-subtype="home"] #contents')?.hidden === false);
check(
  "clicking sidebar Home exits #ytt-group-workspace and restores native Home with .ytt-native-chip tabs",
  await page.evaluate(() => {
    const chips = [...document.querySelectorAll(".ytt-native-chip")].map((b) => b.textContent.trim());
    return !location.hash && JSON.stringify(chips) === JSON.stringify(["科技", "生活"]) && !document.querySelector(".ytt-filter-bar");
  }),
);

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

// Open Dev & Code workspace on Home -> FEsubscriptions returns /@c3 & /@c4 (no UC IDs),
// matched by normalized channel title, rendered in #ytt-group-workspace, and lazily backfilled.
await page.goto("https://www.youtube.com/");
await page.waitForSelector("#ytt-guide-groups");
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "Dev & Code" }).locator(".ytt-guide-main").click();
await page.waitForSelector("#ytt-group-workspace .ytt-video-card");
const ptWorkspaceIds = await page.evaluate(() => [...document.querySelectorAll("#ytt-group-workspace .ytt-video-card")].map((c) => c.dataset.videoId));
check(
  "handleless imported UC channels match /@handle FEsubscriptions items by normalized channel title inside #ytt-group-workspace",
  ptWorkspaceIds.includes("sub_pt_c3") && ptWorkspaceIds.includes("sub_pt_c4") && !ptWorkspaceIds.includes("sub_other_1"),
  ptWorkspaceIds,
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
  "workspace title match lazily backfills /@handle onto UC records in local and storage.sync without altering memberships",
  backfillCheck.ch1Handle === "/@c3" &&
    JSON.stringify(backfillCheck.ch1Mems) === JSON.stringify(["s_pt_rust", "g_pt_retro"]) &&
    backfillCheck.ch2Handle === "/@c4" &&
    backfillCheck.syncCh2Handle === "/@c4" &&
    backfillCheck.remainingHandleless === 0 &&
    backfillCheck.filterKeysHasC4,
  backfillCheck,
);

// Ambiguous duplicate-title channels still display in Ambig A workspace without corrupting storage handles.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id]', { hasText: "Ambig A" }).locator(".ytt-guide-main").click();
await page.waitForFunction(() => document.querySelector("#ytt-group-workspace .ytt-ws-title")?.textContent === "Ambig A");
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_pt_ambig"]');
await page.waitForTimeout(220);
const ambigState = await popup.evaluate(async () => {
  const local = await YTTGroups.getLocal();
  return {
    aHandle: local.channels["/channel/UC10000000000000000004dd"]?.handle || null,
    bHandle: local.channels["/channel/UC10000000000000000005ee"]?.handle || null,
  };
});
check(
  "duplicate handleless channel titles across groups still render in workspace without binding an ambiguous handle",
  ambigState.aHandle === null && ambigState.bHandle === null,
  ambigState,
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
      { id: "g_skill", name: "Skill", order: 4, collapsed: false, updatedAt: ts, subgroups: [] },
      { id: "g_legacy", name: "Legacy No Keywords", order: 5, collapsed: false, updatedAt: ts, subgroups: [] },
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
  const skillMatcher = YTTGroups.buildTopicMatcher(restored, "g_skill");
  const galQueries = YTTGroups.buildDirectionQueries(restored, "g_gal");
  const skillQueries = YTTGroups.buildDirectionQueries(restored, "g_skill");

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
      galMatcher.matches("おすすめビジュアルノベル") &&
      galMatcher.matches("Best Visual Novel ADV") &&
      !galMatcher.matches("Outdoor Adventure Vlog") &&
      !galMatcher.matches("Art Gallery Walk"),
    cryptoMatchesAndBounds:
      cryptoMatcher.matches("ETH Staking Guide") &&
      cryptoMatcher.matches("区块链技术原理") &&
      !cryptoMatcher.matches("Cooking Method Tutorial"),
    skillMatches: skillMatcher.matches("完整工作流实战教程") && skillMatcher.matches("Workflow Guide"),
    galQueries,
    skillQueries,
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
  "buildTopicMatcher and buildDirectionQueries cover IT stopword/bounds, gal ビジュアルノベル, skill domain, and channel noise stripping",
  topicStoreRes.itMatchesUpper &&
    topicStoreRes.itMatchesDomain &&
    topicStoreRes.itMatchesCustomAndSub &&
    topicStoreRes.itRejectsStopwordsAndSubstrings &&
    topicStoreRes.vtMatches &&
    topicStoreRes.galMatchesAndBounds &&
    topicStoreRes.cryptoMatchesAndBounds &&
    topicStoreRes.skillMatches &&
    topicStoreRes.galQueries.join(" ").includes("ビジュアルノベル") &&
    topicStoreRes.skillQueries.length >= 1,
  topicStoreRes,
);

// ---- Phase 3 Mind-set 1: Home Native Top Chips + #ytt-direction-stage (Mock InnerTube) ----
await popup.evaluate(async () => {
  await chrome.storage.local.remove([YTTGroups.LOCAL_KEY, YTTGroups.SYNC_ERROR_KEY]);
  await chrome.storage.sync.clear();
});
await popup.waitForFunction(() => YTTGroups.getCached().groups.length === 0);
await popup.evaluate(async () => {
  const ts = Date.now();
  await YTTGroups.importJson({
    version: 1,
    updatedAt: ts,
    groups: [
      { id: "g_gal", name: "gal", order: 0, collapsed: false, updatedAt: ts, subgroups: [] },
      { id: "g_it", name: "IT", order: 1, collapsed: false, updatedAt: ts, subgroups: [] },
      { id: "g_skill", name: "Skill", order: 2, collapsed: false, updatedAt: ts, subgroups: [] },
    ],
    channels: {
      "/@gal_sub1": { key: "/@gal_sub1", handle: "/@gal_sub1", channelId: "/channel/UCGALSUB00000000000001", name: "Gal Sub Studio", memberships: ["g_gal"], updatedAt: ts },
      "/@gal_sub2": { key: "/@gal_sub2", handle: "/@gal_sub2", channelId: "/channel/UCGALSUB00000000000002", name: "Gal Sub Two", memberships: ["g_gal"], updatedAt: ts },
      "/@gal_lowfreq": { key: "/@gal_lowfreq", handle: "/@gal_lowfreq", name: "Gal LowFreq Archive", memberships: ["g_gal"], updatedAt: ts },
      "/channel/UCGALHL000000000000001": { key: "/channel/UCGALHL000000000000001", channelId: "/channel/UCGALHL000000000000001", name: "Handleless Gal Member", memberships: ["g_gal"], updatedAt: ts },
      "/channel/UCGALHL000000000000002": { key: "/channel/UCGALHL000000000000002", channelId: "/channel/UCGALHL000000000000002", name: "Handleless Search Only", memberships: ["g_gal"], updatedAt: ts },
      "/channel/UCHLIMP000000000000001": { key: "/channel/UCHLIMP000000000000001", channelId: "/channel/UCHLIMP000000000000001", name: "Handleless Imported", memberships: ["g_gal"], updatedAt: ts },
      "/@unsub_grouped_only": { key: "/@unsub_grouped_only", handle: "/@unsub_grouped_only", name: "Unsubscribed Grouped Only", memberships: ["g_gal"], updatedAt: ts },
      "/@it_member": { key: "/@it_member", handle: "/@it_member", channelId: "/channel/UCITMEM000000000000001", name: "KernelCraft Official Channel TV", memberships: ["g_it"], updatedAt: ts },
    },
    tombstones: {},
  });
  await chrome.storage.local.set({ blockWords: ["BlockedSpoiler"] });
  await YTTGroups.flushSync();
});

innertubeLog.length = 0;
await page.goto("https://www.youtube.com/");
await page.waitForSelector(".ytt-native-chip");

const chipPlacement = await page.evaluate(() => {
  const chips = [...document.querySelectorAll("ytd-feed-filter-chip-bar-renderer #chips > *")];
  const labels = chips.map((el) => el.textContent.replace(/\s+/g, " ").trim());
  return {
    legacyFilterBars: document.querySelectorAll(".ytt-filter-bar").length,
    labels,
    firstNativeId: chips[0]?.id,
    afterGalId: chips[4]?.id,
  };
});
check(
  "Home injects .ytt-native-chip right after native 全部 and before 音乐 with zero legacy .ytt-filter-bar",
  chipPlacement.legacyFilterBars === 0 &&
    chipPlacement.firstNativeId === "native-chip-all" &&
    chipPlacement.afterGalId === "native-chip-music" &&
    JSON.stringify(chipPlacement.labels) === JSON.stringify(["全部", "gal", "IT", "Skill", "音乐", "游戏", "最近上传"]),
  chipPlacement,
);

// Click gal direction chip -> concurrent FEsubscriptions + search, SAPISIDHASH, >=20 deduped cards in one batch.
await page.locator('.ytt-native-chip[data-ytt-group-id="g_gal"]').click();
await page.waitForSelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]');
await page.waitForFunction(() => document.querySelectorAll("#ytt-direction-stage .ytt-video-card").length >= 20);

const galStageCheck = await page.evaluate(() => {
  const cards = [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")];
  const ids = cards.map((c) => c.dataset.videoId);
  const uniqueIds = new Set(ids);
  const memberCards = cards.filter((c) => c.dataset.member === "true");
  const memberBadges = document.querySelectorAll("#ytt-direction-stage .ytt-card-member-badge").length;
  const titles = cards.map((c) => c.querySelector(".ytt-card-title")?.textContent || "");
  const allChip = document.getElementById("native-chip-all");
  const allActiveBg = getComputedStyle(allChip.querySelector(".ytChipShapeChip")).backgroundColor;
  const gridCols = getComputedStyle(document.querySelector("#ytt-direction-stage .ytt-video-grid")).getPropertyValue("--ytt-cols").trim();
  const nativeContents = document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents');
  return {
    cardCount: cards.length,
    uniqueCount: uniqueIds.size,
    memberCount: memberCards.length,
    memberBadges,
    exploreCount: cards.length - memberCards.length,
    hasShort: ids.some((id) => id.includes("short")),
    hasList: ids.some((id) => id.includes("list")),
    hasBlocked: titles.some((t) => t.includes("BlockedSpoiler")),
    hasImpostorSubAsMember: Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_same_name_other_uc"]')),
    searchImpostorMarkedMember: [...document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-video-id*="_impostor"]')].some((c) => c.dataset.member === "true"),
    nativeContentsHidden: nativeContents?.hidden === true && getComputedStyle(nativeContents).display === "none",
    allChipDimmed: allChip.hasAttribute("data-ytt-native-dimmed") && allChip.hasAttribute("selected"),
    allActiveBg,
    gridCols: Number(gridCols),
    noExtraToolbar: !document.querySelector("#ytt-direction-stage .ytt-filter-bar, #ytt-direction-stage .ytt-ws-chrome"),
  };
});

// Validate SAPISIDHASH SHA-1 header on InnerTube requests.
const authReqs = innertubeLog.filter((r) => r.headers.authorization);
const validSapisidHash =
  authReqs.length >= 2 &&
  authReqs.every((r) => {
    const m = /^SAPISIDHASH (\d+)_([0-9a-f]{40})$/.exec(r.headers.authorization || "");
    if (!m) return false;
    const expected = createHash("sha1").update(`${m[1]} ${MOCK_SAPISID} https://www.youtube.com`).digest("hex");
    return m[2] === expected && r.headers["x-origin"] === "https://www.youtube.com" && r.headers["x-goog-authuser"] === "0";
  });
const subsReqCountAfterGal = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/browse" && r.body?.browseId === "FEsubscriptions").length;
const galSearchQueries = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search" && r.body?.query).map((r) => r.body.query);

const dualStreamCheck = await page.evaluate(() => {
  const cards = [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")];
  const freshViews = cards
    .filter((c) => c.dataset.videoId.startsWith("sr_fresh"))
    .map((c) => {
      const m = /([\d.]+)(万?)次观看/.exec(c.querySelector(".ytt-card-stats")?.textContent || "");
      return m ? Number(m[1]) * (m[2] ? 1e4 : 1) : -1;
    });
  const sub1Stats = document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"] .ytt-card-stats')?.textContent?.trim() || "";
  const sub2Progress = document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_2"] .ytt-card-progress-fill')?.style.width || "";
  const hasWatched100 = Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_watched_100"]'));
  const hasSearchW95 = cards.some((c) => c.dataset.videoId.endsWith("_w95"));
  const searchW40Progress = document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id$="_w40"] .ytt-card-progress-fill')?.style.width || "";
  return {
    popCount: cards.filter((c) => c.dataset.videoId.startsWith("sr_pop")).length,
    freshCount: freshViews.length,
    freshViews,
    sub1Stats,
    sub2Progress,
    hasWatched100,
    hasSearchW95,
    searchW40Progress,
  };
});
const galSearchParams = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search" && r.body?.query).map((r) => `${r.body.query}::${r.body.params || ""}`);
const galQueryList = [...new Set(galSearchQueries)];
const fv = dualStreamCheck.freshViews;
check(
  "Home direction defaults to Stream A (EgIIBA==) + Stream B (CAMSAggE) per query, mixes ~1:1, alternates high/low views on Stream A, renders single-row lockupViewModel stats, and hides >=85% watched videos while showing 40% progress bar",
  galQueryList.length >= 1 &&
    galQueryList.every((q) => galSearchParams.includes(`${q}::EgIIBA==`) && galSearchParams.includes(`${q}::CAMSAggE`)) &&
    galSearchParams.length === galQueryList.length * 2 &&
    dualStreamCheck.popCount >= 6 &&
    dualStreamCheck.freshCount >= 6 &&
    Math.abs(dualStreamCheck.popCount - dualStreamCheck.freshCount) <= 2 &&
    fv.length >= 4 && fv[0] > fv[1] && fv[1] < fv[2] && fv[2] > fv[3] &&
    dualStreamCheck.sub1Stats === "367次观看 · 2小时前" &&
    dualStreamCheck.sub2Progress === "40%" &&
    !dualStreamCheck.hasWatched100 &&
    !dualStreamCheck.hasSearchW95 &&
    dualStreamCheck.searchW40Progress === "40%",
  { galSearchParams, ...dualStreamCheck },
);

check(
  "clicking gal direction chip sends valid SAPISIDHASH InnerTube requests, filters Shorts/lists/blockWords, deduplicates & interleaves >=20 cards with member badges, dims native 全部, and obeys --ytt-cols",
  validSapisidHash &&
    subsReqCountAfterGal === 1 &&
    galSearchQueries.join(" ").includes("ビジュアルノベル") &&
    galStageCheck.cardCount >= 20 &&
    galStageCheck.cardCount <= 24 &&
    galStageCheck.uniqueCount === galStageCheck.cardCount &&
    galStageCheck.memberCount >= 3 &&
    galStageCheck.memberBadges === galStageCheck.memberCount &&
    galStageCheck.exploreCount >= 15 &&
    !galStageCheck.hasShort &&
    !galStageCheck.hasList &&
    !galStageCheck.hasBlocked &&
    !galStageCheck.hasImpostorSubAsMember &&
    !galStageCheck.searchImpostorMarkedMember &&
    galStageCheck.nativeContentsHidden &&
    galStageCheck.allChipDimmed &&
    galStageCheck.allActiveBg !== "rgb(15, 15, 15)" &&
    galStageCheck.gridCols === 5 &&
    galStageCheck.noExtraToolbar,
  { validSapisidHash, subsReqCountAfterGal, galSearchQueries, ...galStageCheck },
);

// Regression #1 & #3: Wait for passive @handle backfill on Handleless Gal Member, assert search/cross-UC impostors
// were NEVER learned, AND confirm scrolling the STILL-OPEN gal direction stage paginates without losing session!
await popup.waitForFunction(() => YTTGroups.getCached().channels["/channel/UCGALHL000000000000001"]?.handle === "/@hl_gal_mem");
const impostorLearnCheck = await popup.evaluate(async () => {
  const local = await YTTGroups.getLocal();
  return {
    legitBackfilled: local.channels["/channel/UCGALHL000000000000001"]?.handle === "/@hl_gal_mem",
    searchImpostorNotLearned: !local.channels["/channel/UCGALHL000000000000002"]?.handle,
  };
});
const galCountBeforeScroll = await page.locator("#ytt-direction-stage .ytt-video-card").count();
await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
await page.waitForFunction((prev) => document.querySelectorAll("#ytt-direction-stage .ytt-video-card").length >= prev + 16, galCountBeforeScroll, { timeout: 6000 });
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForFunction(() => !document.querySelector("#ytt-direction-stage .ytt-stage-footer")?.textContent?.includes("正在加载"));
check(
  "passive @handle backfill ignores search/cross-UC impostors and preserves active Home direction pagination session",
  impostorLearnCheck.legitBackfilled && impostorLearnCheck.searchImpostorNotLearned && (await page.locator("#ytt-direction-stage .ytt-video-card").count()) >= galCountBeforeScroll + 16,
  { ...impostorLearnCheck, galCountBeforeScroll, galCountAfterScroll: await page.locator("#ytt-direction-stage .ytt-video-card").count() },
);

// Regression #5 (Direction stage): YouTube SPA replacing ytd-rich-grid-renderer re-parents #ytt-direction-stage cleanly
// and hides the rebuilt native #contents with display:none!
// Settle any sentinel-triggered pagination (scroll is still at the bottom) before counting.
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForFunction(() => !document.querySelector("#ytt-direction-stage .ytt-stage-footer")?.textContent?.includes("正在加载"));
await page.waitForTimeout(300);
const galCountBeforeRebuild = await page.locator("#ytt-direction-stage .ytt-video-card").count();
await page.evaluate(() => {
  const browse = document.querySelector('ytd-browse[page-subtype="home"]');
  const oldGrid = browse.querySelector("ytd-rich-grid-renderer");
  const header = oldGrid.querySelector("#header");
  const newGrid = document.createElement("ytd-rich-grid-renderer");
  newGrid.id = "rebuilt-grid-dir";
  if (header) newGrid.append(header);
  const newContents = document.createElement("div");
  newContents.id = "contents";
  newContents.innerHTML = '<ytd-rich-item-renderer class="video"><h3>Rebuilt Native</h3></ytd-rich-item-renderer>';
  newGrid.append(newContents);
  oldGrid.replaceWith(newGrid);
});
await page.waitForFunction(() => document.querySelector("#rebuilt-grid-dir > #ytt-direction-stage .ytt-video-card"));
const dirRebuildCheck = await page.evaluate(() => {
  const contents = document.querySelector("#rebuilt-grid-dir > #contents");
  return {
    cardsPreserved: document.querySelectorAll("#rebuilt-grid-dir > #ytt-direction-stage .ytt-video-card").length,
    rebuiltNativeDisplay: contents ? getComputedStyle(contents).display : "",
  };
});
check(
  "rebuilding ytd-rich-grid-renderer re-parents #ytt-direction-stage with cards intact and keeps rebuilt native #contents display:none",
  dirRebuildCheck.cardsPreserved === galCountBeforeRebuild && dirRebuildCheck.rebuiltNativeDisplay === "none",
  { galCountBeforeRebuild, ...dirRebuildCheck },
);

// Switch to IT direction chip -> FEsubscriptions 60s cache MUST be reused (0 extra FEsubscriptions requests!).
await page.locator('.ytt-native-chip[data-ytt-group-id="g_it"]').click();
await page.waitForSelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_it_1"]');
const subsReqCountAfterIt = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/browse" && r.body?.browseId === "FEsubscriptions").length;
check(
  "switching to IT direction chip reuses the 60s FEsubscriptions memory cache with zero redundant browse requests",
  subsReqCountAfterIt === 1,
  { subsReqCountAfterGal, subsReqCountAfterIt },
);

// Scroll near bottom of #ytt-direction-stage -> batch continuation appends 16~20 new deduped cards.
const countBeforeScroll = await page.locator("#ytt-direction-stage .ytt-video-card").count();
await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
await page.waitForFunction((prev) => document.querySelectorAll("#ytt-direction-stage .ytt-video-card").length >= prev + 16, countBeforeScroll, { timeout: 6000 });
const afterScrollStats = await page.evaluate(() => {
  const ids = [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].map((c) => c.dataset.videoId);
  return { total: ids.length, unique: new Set(ids).size };
});
check(
  "scrolling to bottom of #ytt-direction-stage fetches continuation pages and appends 16~20 new deduped cards",
  afterScrollStats.total >= countBeforeScroll + 16 && afterScrollStats.unique === afterScrollStats.total,
  { countBeforeScroll, ...afterScrollStats },
);

// Clicking native 全部 restores Home #contents in 0ms AND intercepts redundant native click.
await page.evaluate(() => window.scrollTo(0, 0));
await page.locator("#native-chip-all button").click();
await page.waitForFunction(() => !document.getElementById("ytt-direction-stage"));
const restoreAllCheck = await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents');
  return {
    stageGone: !document.getElementById("ytt-direction-stage"),
    nativeVisible: contents?.hidden === false && getComputedStyle(contents).display !== "none",
    allUnDimmed: !document.getElementById("native-chip-all").hasAttribute("data-ytt-native-dimmed"),
    nativeAllClicks: window.__nativeAllClicks,
  };
});
check(
  "clicking native 全部 restores native Home #contents in 0ms and intercepts redundant YouTube reload",
  restoreAllCheck.stageGone && restoreAllCheck.nativeVisible && restoreAllCheck.allUnDimmed && restoreAllCheck.nativeAllClicks === 0,
  restoreAllCheck,
);

// Re-open gal, then click native 音乐 -> exits stage immediately, unmounts chip-bar 高级 slot, AND lets YouTube's native 音乐 click fire!
await page.locator('.ytt-native-chip[data-ytt-group-id="g_gal"]').click();
await page.waitForSelector("#ytt-direction-stage .ytt-video-card");
await page.locator("#native-chip-music button").click();
await page.waitForFunction(() => !document.getElementById("ytt-direction-stage"));
const restoreMusicCheck = await page.evaluate(() => ({
  nativeVisible: document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents')?.hidden === false,
  nativeMusicClicks: window.__nativeMusicClicks,
  advSlotGone: !document.querySelector(".ytt-chipbar-adv-slot"),
  musicActiveBg: getComputedStyle(document.querySelector("#native-chip-music .ytChipShapeChip")).backgroundColor,
  galActive: document.querySelector('.ytt-native-chip[data-ytt-group-id="g_gal"]')?.classList.contains("ytt-active"),
}));
check(
  "clicking another native chip (音乐) closes #ytt-direction-stage, unmounts chip-bar 高级 toggle, and lights only 音乐",
  restoreMusicCheck.nativeVisible && restoreMusicCheck.nativeMusicClicks === 1 && restoreMusicCheck.advSlotGone && restoreMusicCheck.musicActiveBg === "rgb(15, 15, 15)" && !restoreMusicCheck.galActive,
  restoreMusicCheck,
);

// Now switch from selected native 音乐 -> group tab gal -> back to already-selected 音乐: NEVER two tabs lit at once!
await page.locator('.ytt-native-chip[data-ytt-group-id="g_gal"]').click();
await page.waitForSelector("#ytt-direction-stage .ytt-video-card");
const fromMusicToGalCheck = await page.evaluate(() => ({
  musicDimmedAttr: document.getElementById("native-chip-music").hasAttribute("data-ytt-native-dimmed"),
  musicBgWhileGalActive: getComputedStyle(document.querySelector("#native-chip-music .ytChipShapeChip")).backgroundColor,
  galBg: getComputedStyle(document.querySelector('.ytt-native-chip[data-ytt-group-id="g_gal"]')).backgroundColor,
}));
await page.locator("#native-chip-music button").click();
await page.waitForFunction(() => !document.getElementById("ytt-direction-stage"));
const backToMusicCheck = await page.evaluate(() => ({
  nativeMusicClicks: window.__nativeMusicClicks,
  musicBgAfterReturn: getComputedStyle(document.querySelector("#native-chip-music .ytChipShapeChip")).backgroundColor,
  galActive: document.querySelector('.ytt-native-chip[data-ytt-group-id="g_gal"]')?.classList.contains("ytt-active"),
}));
check(
  "switching between a non-All native chip (音乐) and a group chip dims 音乐 while group is open and restores 音乐 in 0ms without dual-active tabs",
  fromMusicToGalCheck.musicDimmedAttr &&
    fromMusicToGalCheck.musicBgWhileGalActive !== "rgb(15, 15, 15)" &&
    fromMusicToGalCheck.galBg === "rgb(15, 15, 15)" &&
    backToMusicCheck.nativeMusicClicks === 1 &&
    backToMusicCheck.musicBgAfterReturn === "rgb(15, 15, 15)" &&
    !backToMusicCheck.galActive,
  { fromMusicToGalCheck, backToMusicCheck },
);

// ---- Phase 3 Mind-set 2: Left Sidebar #ytt-group-workspace + Full Management Panel ----
innertubeLog.length = 0;
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_gal"] .ytt-guide-main').click();
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="lowfreq_v1"]');

const wsPureCheck = await page.evaluate(() => {
  const cards = [...document.querySelectorAll("#ytt-group-workspace .ytt-video-card")];
  const ids = cards.map((c) => c.dataset.videoId);
  const channels = cards.map((c) => c.dataset.channelKey);
  const allowed = new Set(["/@gal_sub1", "/@gal_sub2", "/@gal_lowfreq", "/@hl_gal_mem"]);
  const lowFreqTitle = document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="lowfreq_v1"] .ytt-card-channel')?.textContent?.trim();
  const wsSub1Stats = document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_1"] .ytt-card-stats')?.textContent?.trim() || "";
  const wsSub2Progress = document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_2"] .ytt-card-progress-fill')?.style.width || "";
  const wsHasWatched100 = ids.includes("sub_gal_watched_100") || ids.includes("lowfreq_watched_100");
  const nativeContents = document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents');
  return {
    hash: location.hash,
    ids,
    allPureMembers: cards.length >= 6 && channels.every((k) => allowed.has(k)),
    hasShort: ids.some((id) => id.includes("short")),
    hasList: ids.some((id) => id.includes("list")),
    hasForeignCollab: ids.includes("foreign_collab_v1"),
    hasChannelLockup: ids.includes("UCCHANREC0000000000001"),
    nativeContentsDisplayNone: nativeContents ? getComputedStyle(nativeContents).display === "none" : false,
    lowFreqTitle,
    wsSub1Stats,
    wsSub2Progress,
    wsHasWatched100,
    stats: document.querySelector("#ytt-group-workspace .ytt-ws-stats")?.textContent?.trim(),
  };
});
const wsSearchCalls = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search").length;
const wsResolveCalls = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/navigation/resolve_url" && r.body?.url?.includes("/@gal_lowfreq")).length;
check(
  "workspace video stream is 100% pure member channels (zero /search calls), renders single-row lockupViewModel stats, obeys default hide_85 watched filter, hides native #contents with display:none, and rejects foreign collab & channel-recommendation lockups during backfill",
  wsSearchCalls === 0 &&
    wsResolveCalls >= 1 &&
    wsPureCheck.hash === "#ytt-group=g_gal" &&
    wsPureCheck.allPureMembers &&
    !wsPureCheck.hasShort &&
    !wsPureCheck.hasList &&
    !wsPureCheck.hasForeignCollab &&
    !wsPureCheck.hasChannelLockup &&
    wsPureCheck.nativeContentsDisplayNone &&
    wsPureCheck.lowFreqTitle === "Gal LowFreq Archive" &&
    wsPureCheck.wsSub1Stats === "367次观看 · 2小时前" &&
    wsPureCheck.wsSub2Progress === "40%" &&
    !wsPureCheck.wsHasWatched100,
  { wsSearchCalls, wsResolveCalls, ...wsPureCheck },
);

// Scroll near bottom of #ytt-group-workspace -> loads lowfreq channel continuation (lowfreq_v3) with zero /search calls.
await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="lowfreq_v3"]', { timeout: 6000 });
await page.evaluate(() => window.scrollTo(0, 0));
check(
  "scrolling #ytt-group-workspace paginates member channel continuations without ever calling /search",
  innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search").length === 0,
);

// Expand Management Panel -> test two-column batch-add, subgroup CRUD, channel move, remove, keywords & reorder.
await page.locator('[data-ytt-ws-action="toggle-panel"]').click();
await page.waitForSelector(".ytt-ws-panel .ytt-ws-batch-item");
await page.waitForSelector('.ytt-ws-batch-item[data-channel-key="/@batch_ch1"]');
const rosterSourcesOk = await page.evaluate(() => ({
  hasDomSub: Boolean(document.querySelector('.ytt-ws-batch-item[data-channel-key="/@dom_sub_extra"]')),
  hasFeChannelsSub: Boolean(document.querySelector('.ytt-ws-batch-item[data-channel-key="/@batch_ch1"]')),
  hasBatch2: Boolean(document.querySelector('.ytt-ws-batch-item[data-channel-key="/@batch_ch2"]')),
  excludesUnsubGrouped: !document.querySelector('.ytt-ws-batch-item[data-channel-key="/@unsub_grouped_only"]'),
  unsubInMemberList: Boolean(document.querySelector('.ytt-ws-member-row[data-channel-key="/@unsub_grouped_only"]')),
  noLiteralNullInKeywords: !document.querySelector(".ytt-ws-keywords-body")?.textContent?.includes("null"),
  noLiteralNullInSidebar: !document.getElementById("ytt-guide-groups")?.textContent?.includes("null"),
}));
check(
  "management panel aggregates strictly subscribed sources (excluding unsubscribed grouped channels) and renders zero literal 'null' text",
  rosterSourcesOk.hasDomSub &&
    rosterSourcesOk.hasFeChannelsSub &&
    rosterSourcesOk.hasBatch2 &&
    rosterSourcesOk.excludesUnsubGrouped &&
    rosterSourcesOk.unsubInMemberList &&
    rosterSourcesOk.noLiteralNullInKeywords &&
    rosterSourcesOk.noLiteralNullInSidebar,
  rosterSourcesOk,
);

// Regression #6: Unchecking a handleless imported UC channel via its @handle roster entry removes it cleanly!
const hlImpCheckbox = page.locator('.ytt-ws-batch-item[data-channel-key="/@hl_imp_handle"] input[type="checkbox"]');
const hlImpCheckedBefore = await hlImpCheckbox.isChecked();
await hlImpCheckbox.uncheck();
await page.waitForFunction(() => !document.querySelector('.ytt-ws-member-row[data-channel-key="/channel/UCHLIMP000000000000001"]'));
check("unchecking a handleless imported UC channel by its @handle roster row removes it from the group", hlImpCheckedBefore && !(await hlImpCheckbox.isChecked()));

// Regression #5 (Workspace): Rebuilding ytd-rich-grid-renderer re-parents #ytt-group-workspace with panel & cards intact!
const wsCardsBeforeRebuild = await page.locator("#ytt-group-workspace .ytt-video-card").count();
await page.evaluate(() => {
  const browse = document.querySelector('ytd-browse[page-subtype="home"]');
  const oldGrid = browse.querySelector("ytd-rich-grid-renderer");
  const header = oldGrid.querySelector("#header");
  const newGrid = document.createElement("ytd-rich-grid-renderer");
  newGrid.id = "rebuilt-grid-ws";
  if (header) newGrid.append(header);
  const newContents = document.createElement("div");
  newContents.id = "contents";
  newContents.innerHTML = '<ytd-rich-item-renderer class="video"><h3>Rebuilt Native WS</h3></ytd-rich-item-renderer>';
  newGrid.append(newContents);
  oldGrid.replaceWith(newGrid);
});
await page.waitForFunction(() => document.querySelector("#rebuilt-grid-ws > #ytt-group-workspace .ytt-ws-panel"));
const wsRebuildCheck = await page.evaluate(() => {
  const contents = document.querySelector("#rebuilt-grid-ws > #contents");
  return {
    cardsPreserved: document.querySelectorAll("#rebuilt-grid-ws > #ytt-group-workspace .ytt-video-card").length,
    panelPreserved: Boolean(document.querySelector("#rebuilt-grid-ws > #ytt-group-workspace .ytt-ws-panel")),
    rebuiltNativeDisplay: contents ? getComputedStyle(contents).display : "",
  };
});
check(
  "rebuilding ytd-rich-grid-renderer re-parents #ytt-group-workspace with cards and open panel intact while keeping rebuilt native #contents display:none",
  wsRebuildCheck.cardsPreserved === wsCardsBeforeRebuild && wsRebuildCheck.panelPreserved && wsRebuildCheck.rebuiltNativeDisplay === "none",
  { wsCardsBeforeRebuild, ...wsRebuildCheck },
);

// Search subscribed channels -> check /@batch_ch1 -> one-click batch add remaining /@batch_ch2.
await page.locator(".ytt-ws-sub-search").fill("Batch Creator");
await page.waitForFunction(() => document.querySelectorAll(".ytt-ws-batch-item").length === 2);
await page.locator('.ytt-ws-batch-item[data-channel-key="/@batch_ch1"] input[type="checkbox"]').check();
await page.waitForSelector('.ytt-ws-member-row[data-channel-key="/@batch_ch1"]');
await page.locator(".ytt-ws-batch-add-all").click();
await page.waitForSelector('.ytt-ws-member-row[data-channel-key="/@batch_ch2"]');
check(
  "checking and batch-adding subscribed channels in management panel immediately updates member list and channel count",
  (await page.locator("#ytt-group-workspace .ytt-ws-stats").textContent()).includes("8 个频道"),
  await page.locator("#ytt-group-workspace .ytt-ws-stats").textContent(),
);

// Create subgroup "悬疑ADV", move /@batch_ch1 into it via dropdown, switch to subgroup, rename & two-click delete subgroup, remove /@batch_ch2.
await page.locator('[data-ytt-ws-action="new-subgroup"]').click();
await page.locator(".ytt-ws-sub-create-form input").fill("悬疑ADV");
await page.locator(".ytt-ws-sub-create-form input").press("Enter");
await page.waitForSelector('.ytt-ws-pill:has-text("悬疑ADV")');

const advSubId = await page.evaluate(() => [...document.querySelectorAll(".ytt-ws-pill")].find((b) => b.textContent === "悬疑ADV")?.dataset.yttSubPill);
await page.locator('.ytt-ws-member-row[data-channel-key="/@batch_ch1"] .ytt-ws-subgroup-select').selectOption(advSubId);
await page.waitForTimeout(150);

// Switch to subgroup capsule -> pure subgroup videos only!
await page.locator(`.ytt-ws-pill[data-ytt-sub-pill="${advSubId}"]`).click();
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_batch_1"]');
const subPureIds = await page.evaluate(() => [...document.querySelectorAll("#ytt-group-workspace .ytt-video-card")].map((c) => c.dataset.videoId));
check(
  "moving a channel to a newly created subgroup and switching subgroup capsule filters workspace to that subgroup only",
  subPureIds.includes("sub_batch_1") && !subPureIds.includes("sub_gal_1"),
  subPureIds,
);

// Rename subgroup inline -> "推理视觉小说" -> two-click delete subgroup -> returns cleanly to parent group gal.
await page.locator('[data-ytt-ws-action="rename-subgroup"]').click();
await page.locator(".ytt-ws-sub-rename-input").fill("推理视觉小说");
await page.locator(".ytt-ws-sub-rename-input").press("Enter");
await page.waitForSelector('.ytt-ws-pill:has-text("推理视觉小说")');

await page.locator('[data-ytt-ws-action="delete-subgroup"]').click();
await page.waitForFunction(() => document.querySelector('[data-ytt-ws-action="delete-subgroup"]')?.textContent === "确认删除子组?");
await page.locator('[data-ytt-ws-action="delete-subgroup"]').click();
await page.waitForFunction(
  () => location.hash === "#ytt-group=g_gal" && ![...document.querySelectorAll(".ytt-ws-pill")].some((b) => b.textContent === "推理视觉小说"),
);

// Remove /@batch_ch2 via × button in left column.
await page.locator('.ytt-ws-member-row[data-channel-key="/@batch_ch2"] .ytt-ws-member-remove').click();
await page.waitForFunction(() => !document.querySelector('.ytt-ws-member-row[data-channel-key="/@batch_ch2"]'));
check("subgroup inline rename, two-click delete, and one-click member removal all work without blocking dialogs", true);

// Edit Home direction keywords (plain + /regex/i) inside workspace panel -> preview updates -> verify Home /search query sync!
await page.locator(".ytt-ws-keyword-input").fill("Key社");
await page.locator(".ytt-ws-keyword-input").press("Enter");
await page.waitForSelector('.ytt-keyword-chip[data-keyword="Key社"]');
await page.locator(".ytt-ws-keyword-input").fill("/visual\\s+novel\\s+ost/i");
await page.locator(".ytt-ws-keyword-input").press("Enter");
await page.waitForSelector('.ytt-keyword-chip[data-keyword="/visual\\\\s+novel\\\\s+ost/i"]');
await page.locator('.ytt-keyword-chip[data-keyword="Key社"] .ytt-keyword-chip-remove').click();
await page.waitForFunction(() => !document.querySelector('.ytt-keyword-chip[data-keyword="Key社"]'));
await page.locator(".ytt-ws-keyword-input").fill("Nitroplus");
await page.locator(".ytt-ws-keyword-input").press("Enter");
await page.waitForSelector('.ytt-keyword-chip[data-keyword="Nitroplus"]');

const kwPreviewText = await page.evaluate(() => [...document.querySelectorAll(".ytt-ws-query-pill")].map((el) => el.textContent).join(" | "));
check("direction keywords editor updates search query preview live for both plain and /regex/i keywords", kwPreviewText.includes("Nitroplus") && kwPreviewText.includes("visual novel ost"), kwPreviewText);

// Reorder top-level group gal forward (gal -> after IT) and verify Home native chip bar sync + updated /search query!
await page.locator('[data-ytt-ws-action="move-group-next"]').click();
await page.waitForFunction(() => [...document.querySelectorAll("#ytt-guide-groups .ytt-guide-item[data-group-id] .ytt-guide-name")].map((e) => e.textContent).join() === "IT,gal,Skill");

// Exit back to Home via sidebar 首页 -> verify .ytt-native-chip order synced AND clicking gal uses new search query!
innertubeLog.length = 0;
await page.locator('ytd-guide-renderer a[href="/"]').click();
await page.waitForSelector(".ytt-native-chip");
const reorderedHomeChips = await page.evaluate(() => [...document.querySelectorAll(".ytt-native-chip")].map((b) => b.textContent.trim()));
await page.locator('.ytt-native-chip[data-ytt-group-id="g_gal"]').click();
await page.waitForSelector("#ytt-direction-stage .ytt-video-card");
const updatedSearchQueries = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search" && r.body?.query).map((r) => r.body.query);
check(
  "reordering groups and editing direction keywords in workspace immediately syncs Home .ytt-native-chip order and invalidates cache to query updated /search terms",
  JSON.stringify(reorderedHomeChips) === JSON.stringify(["IT", "gal", "Skill"]) &&
    updatedSearchQueries.some((q) => q.includes("Nitroplus") && q.includes("visual novel ost")),
  { reorderedHomeChips, updatedSearchQueries },
);

// Direct PocketTube import inside workspace + browser Back/Forward history navigation.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_it"] .ytt-guide-main').click();
await page.waitForFunction(() => location.hash === "#ytt-group=g_it");
const [wsPtChooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator('[data-ytt-ws-action="import"]').click()]);
await wsPtChooser.setFiles(ptBackupPath);
await page.waitForFunction(() => document.querySelector(".ytt-ws-status")?.textContent.includes("已导入并合并"));
check(
  "workspace quick import merges PocketTube backups directly in-page",
  await page.evaluate(() => [...document.querySelectorAll("#ytt-guide-groups .ytt-guide-name")].some((el) => el.textContent === "Dev & Code")),
);

// Browser Back/Forward history across workspaces and Home.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_skill"] .ytt-guide-main').click();
await page.waitForFunction(() => location.hash === "#ytt-group=g_skill" && document.querySelector(".ytt-ws-title")?.textContent === "Skill");
await page.goBack();
await page.waitForFunction(() => location.hash === "#ytt-group=g_it" && document.querySelector(".ytt-ws-title")?.textContent === "IT");
await page.goBack();
await page.waitForFunction(() => !location.hash && !document.getElementById("ytt-group-workspace") && document.querySelector('ytd-browse[page-subtype="home"] #contents')?.hidden === false);
await page.goForward();
await page.waitForFunction(() => location.hash === "#ytt-group=g_it" && document.querySelector(".ytt-ws-title")?.textContent === "IT");
await page.locator('ytd-masthead a#logo').click();
await page.waitForFunction(() => !location.hash && !document.getElementById("ytt-group-workspace"));
check("browser Back/Forward popstate and top logo click navigate cleanly in and out of #ytt-group-workspace", true);

// Clicking the already-open group in the sidebar again leaves its workspace.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_it"] .ytt-guide-main').click();
await page.waitForFunction(() => location.hash === "#ytt-group=g_it" && document.getElementById("ytt-group-workspace"));
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_it"] .ytt-guide-main').click();
await page.waitForFunction(() => !location.hash && !document.getElementById("ytt-group-workspace") && document.querySelector('ytd-browse[page-subtype="home"] #contents')?.hidden === false);
check("clicking the open sidebar group again closes #ytt-group-workspace and restores native Home", true);

// ---- Advanced panel (direction stage + workspace), watchedRule, & card ⋮ feedback menu ----
// 1) Workspace Advanced section is collapsed by default below .ytt-ws-keywords-section, and controls watchedRule.
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_gal"] .ytt-guide-main').click();
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_1"]');
if (!(await page.locator("#ytt-group-workspace .ytt-ws-panel").count())) {
  await page.locator('[data-ytt-ws-action="toggle-panel"]').click();
  await page.waitForSelector("#ytt-group-workspace .ytt-ws-panel");
}
const wsAdvLayout = await page.evaluate(() => {
  const kw = document.querySelector("#ytt-group-workspace .ytt-ws-keywords-section");
  const adv = document.querySelector("#ytt-group-workspace .ytt-ws-adv-section");
  return {
    advBelowKeywords: Boolean(kw && adv && kw.nextElementSibling === adv),
    collapsedByDefault: !document.querySelector("#ytt-group-workspace .ytt-ws-adv-host .ytt-adv-panel"),
  };
});
check("workspace management panel places Advanced section below keywords and keeps it collapsed by default", wsAdvLayout.advBelowKeywords && wsAdvLayout.collapsedByDefault, wsAdvLayout);

await page.locator('#ytt-group-workspace [data-ytt-adv-toggle="workspace"]').click();
await page.waitForSelector("#ytt-group-workspace .ytt-adv-panel");
await page.locator('#ytt-group-workspace [data-ytt-setting="watchedRule"]').selectOption("hide_any");
await page.waitForFunction(() => Boolean(document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_1"]')) && !document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_2"]'));
const wsHideAnyOk = await page.evaluate(() => ({
  has40: Boolean(document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_2"]')),
  has100: Boolean(document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_watched_100"]')),
  panelStillOpen: Boolean(document.querySelector("#ytt-group-workspace .ytt-adv-panel")),
}));
await page.locator('#ytt-group-workspace [data-ytt-setting="watchedRule"]').selectOption("show_all");
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_watched_100"]');
const wsShowAllOk = await page.evaluate(() => ({
  has40: Boolean(document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_2"]')),
  has100: Boolean(document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_watched_100"]')),
  w100Fill: document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_watched_100"] .ytt-card-progress-fill')?.style.width || "",
}));
await page.locator('#ytt-group-workspace [data-ytt-setting="watchedRule"]').selectOption("hide_85");
await page.waitForFunction(() => !document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_watched_100"]') && Boolean(document.querySelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_gal_2"]')));
check(
  "workspace Advanced panel switches watchedRule between hide_any, show_all (revealing 100% card), and hide_85 cleanly",
  !wsHideAnyOk.has40 && !wsHideAnyOk.has100 && wsHideAnyOk.panelStillOpen && wsShowAllOk.has40 && wsShowAllOk.has100 && wsShowAllOk.w100Fill === "100%",
  { wsHideAnyOk, wsShowAllOk },
);

// Exit workspace back to Home and open gal direction stage to test direction Advanced panel & card ⋮ menu.
await page.locator('ytd-guide-renderer a[href="/"]').click();
await page.waitForSelector('.ytt-native-chip[data-ytt-group-id="g_gal"]');
await page.locator('.ytt-native-chip[data-ytt-group-id="g_gal"]').click();
await page.waitForSelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]');

// 2) Open #ytt-direction-stage Advanced panel via right-pinned chip-bar toggle: test same-row alignment, sort/time, ratioA=100% skipping B, and minViews/maxViews explore-only filter.
await page.locator('.ytt-chipbar-adv-slot [data-ytt-adv-toggle="direction"]').click();
await page.waitForSelector("#ytt-direction-stage .ytt-adv-panel");
check(
  "direction Advanced toggle is pinned on the right side of the top chip bar on the same row as tabs, and expands .ytt-adv-panel above .ytt-video-grid",
  await page.evaluate(() => {
    const chip = document.querySelector('.ytt-native-chip[data-ytt-group-id="g_gal"]');
    const advBtn = document.querySelector('.ytt-chipbar-adv-slot [data-ytt-adv-toggle="direction"]');
    const chipRect = chip?.getBoundingClientRect();
    const advRect = advBtn?.getBoundingClientRect();
    const sameRow = Boolean(chipRect && advRect && Math.abs((chipRect.top + chipRect.height / 2) - (advRect.top + advRect.height / 2)) <= 2 && advRect.right > chipRect.right);
    const host = document.querySelector("#ytt-direction-stage .ytt-dir-adv-host");
    const grid = document.querySelector("#ytt-direction-stage .ytt-video-grid");
    return Boolean(sameRow && !document.querySelector(".ytt-dir-head") && host?.querySelector(".ytt-adv-panel") && host.nextElementSibling === grid && !document.querySelector("#ytt-direction-stage .ytt-filter-bar, #ytt-direction-stage .ytt-ws-chrome"));
  }),
);

// Adjust Stream A time -> week (EgIIAw==) and Stream B sort -> relevance, time -> year (EgIIBQ==), then ratioA -> 100% (skips B).
innertubeLog.length = 0;
await page.locator('#ytt-direction-stage [data-ytt-setting="streamA.time"]').selectOption("week");
await page.waitForFunction(() => [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].some((c) => c.dataset.videoId.startsWith("sr_relw")));
const afterWeekParams = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search" && r.body?.query).map((r) => r.body.params || "");

innertubeLog.length = 0;
await page.locator('#ytt-direction-stage [data-ytt-setting="ratioA"]').evaluate((el) => {
  el.value = "100";
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.waitForFunction(() => {
  const cards = [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")];
  return cards.length >= 10 && !cards.some((c) => c.dataset.videoId.startsWith("sr_pop"));
});
const ratio100SearchParams = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search" && r.body?.query).map((r) => r.body.params || "");
check(
  "direction Advanced panel updates /search sp params and skips Stream B fetches when ratioA is 100%",
  afterWeekParams.includes("EgIIAw==") &&
    afterWeekParams.includes("CAMSAggE") &&
    ratio100SearchParams.length >= 1 &&
    ratio100SearchParams.every((p) => p === "EgIIAw=="),
  { afterWeekParams, ratio100SearchParams },
);

// Reset defaults -> apply minViews=500 & maxViews=50万 -> low-view & >50万 explore cards filtered, while low-view member sub_gal_1 (367 views) stays!
await page.locator('#ytt-direction-stage [data-ytt-adv-action="reset-defaults"]').click();
await page.waitForFunction(() => [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].some((c) => c.dataset.videoId.startsWith("sr_pop")));

const rateBeforeTyping = await page.evaluate(() => document.querySelector("#movie_player video").playbackRate);
await page.locator('#ytt-direction-stage [data-ytt-setting="minViews"]').fill("500");
await page.locator('#ytt-direction-stage [data-ytt-setting="minViews"]').press("Enter");
await page.locator('#ytt-direction-stage [data-ytt-setting="maxViews"]').fill("50万");
await page.locator('#ytt-direction-stage [data-ytt-setting="maxViews"]').press("Enter");
await page.waitForFunction(() => {
  const exploreCards = [...document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-member="false"]')];
  return exploreCards.length > 0 && exploreCards.every((c) => {
    const txt = c.querySelector(".ytt-card-stats")?.textContent || "";
    const m = /([\d.]+)(万?)次观看/.exec(txt);
    const v = m ? Number(m[1]) * (m[2] ? 1e4 : 1) : 0;
    return v >= 500 && v <= 500000;
  });
});
const viewBoundsCheck = await page.evaluate(() => {
  const sub1 = document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]');
  const exploreViews = [...document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-member="false"]')].map((c) => {
    const m = /([\d.]+)(万?)次观看/.exec(c.querySelector(".ytt-card-stats")?.textContent || "");
    return m ? Number(m[1]) * (m[2] ? 1e4 : 1) : 0;
  });
  return {
    memberLowViewsKept: Boolean(sub1),
    exploreCount: exploreViews.length,
    allExploreInBounds: exploreViews.every((v) => v >= 500 && v <= 500000),
    playbackRate: document.querySelector("#movie_player video").playbackRate,
    noDatasetLeak: !("yttYttFeedSettings" in document.documentElement.dataset) && !("yttYttFeedFeedback" in document.documentElement.dataset),
  };
});
check(
  "minViews/maxViews (including Chinese 万 units) filter strictly non-member explore cards while keeping low-view member cards intact",
  viewBoundsCheck.memberLowViewsKept && viewBoundsCheck.exploreCount >= 3 && viewBoundsCheck.allExploreInBounds && viewBoundsCheck.playbackRate === rateBeforeTyping && viewBoundsCheck.noDatasetLeak,
  viewBoundsCheck,
);

// 3) Direction stage watchedRule transitions (hide_any hides 40%, show_all reveals 100% + 95%, reset restores hide_85).
await page.locator('#ytt-direction-stage [data-ytt-adv-action="reset-defaults"]').click();
await page.waitForSelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_2"]');
await page.locator('#ytt-direction-stage [data-ytt-setting="watchedRule"]').selectOption("hide_any");
await page.waitForFunction(() => Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]')) && !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_2"]') && !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_late_w95"]') && !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id$="_w40"]'));
await page.locator('#ytt-direction-stage [data-ytt-setting="watchedRule"]').selectOption("show_all");
await page.waitForFunction(() => {
  const lateCard = document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_late_w95"]');
  return (
    Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_watched_100"]')) &&
    Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id$="_w95"]')) &&
    lateCard?.dataset.member === "true" &&
    lateCard?.querySelector(".ytt-card-progress-fill")?.style.width === "95%"
  );
});
await page.locator('#ytt-direction-stage [data-ytt-setting="watchedRule"]').selectOption("hide_85");
await page.waitForFunction(() => !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_watched_100"]') && !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_late_w95"]') && Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_2"]')));
check("direction stage watchedRule switches cleanly across hide_85, hide_any, and show_all and merges cross-source watchedPercent regardless of arrival order", true);

// 4) Card ⋮ feedback menu: Watch Later, Not Interested (in-place + /feedback + reload persistence), Block Channel (in-place + unblock pill + clear hidden).
// Member card menu omits "不推荐此频道".
await page.locator('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"] .ytt-card-menu-btn').click();
await page.waitForSelector(".ytt-card-menu");
const memberMenuInfo = await page.evaluate(() => {
  const menu = document.querySelector(".ytt-card-menu");
  return {
    bg: getComputedStyle(menu).backgroundColor,
    actions: [...menu.querySelectorAll(".ytt-card-menu-item")].map((b) => b.dataset.yttCardAction),
  };
});
await page.keyboard.press("Escape");
check(
  "member card ⋮ popover has opaque theme background and exposes watch-later + not-interested without block-channel",
  memberMenuInfo.bg !== "rgba(0, 0, 0, 0)" && JSON.stringify(memberMenuInfo.actions) === JSON.stringify(["watch-later", "not-interested"]),
  memberMenuInfo,
);

// Watch Later on an explore card -> POST /youtubei/v1/browse/edit_playlist (WL, ACTION_ADD_VIDEO).
const targetExploreId = await page.evaluate(() => document.querySelector('#ytt-direction-stage .ytt-video-card[data-member="false"][data-channel-key="/@noisy_explore_ch"]')?.dataset.videoId || "");
const otherExploreId = await page.evaluate(() => {
  const card = [...document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-member="false"]')].find((c) => c.dataset.videoId.startsWith("sr_pop") && c.dataset.channelKey !== "/@noisy_explore_ch" && c.dataset.videoId.includes("_1_"));
  return card?.dataset.videoId || "";
});
innertubeLog.length = 0;
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${otherExploreId}"] .ytt-card-menu-btn`).click();
await page.waitForSelector('.ytt-card-menu [data-ytt-card-action="watch-later"]');
await page.locator('.ytt-card-menu [data-ytt-card-action="watch-later"]').click();
await page.waitForFunction(() => document.querySelector(".ytt-feed-toast")?.textContent?.includes("稍后观看"));
const wlReq = innertubeLog.find((r) => r.endpoint === "/youtubei/v1/browse/edit_playlist");
check(
  "card ⋮ Watch Later calls /youtubei/v1/browse/edit_playlist with playlistId WL and ACTION_ADD_VIDEO",
  wlReq?.body?.playlistId === "WL" &&
    wlReq?.body?.actions?.[0]?.action === "ACTION_ADD_VIDEO" &&
    wlReq?.body?.actions?.[0]?.addedVideoId === otherExploreId,
  wlReq?.body,
);

// Not Interested on otherExploreId (videoRenderer) AND sub_gal_1 (lockupViewModel with serialCommand feedbackToken) ->
// in-place DOM removal without scroll reset or search reload + POST /youtubei/v1/feedback.
const cardsBeforeNi = await page.locator("#ytt-direction-stage .ytt-video-card").count();
innertubeLog.length = 0;
await page.evaluate(() => window.scrollTo(0, 120));
const scrollBeforeNi = await page.evaluate(() => window.scrollY);
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${otherExploreId}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.waitForFunction((vid) => !document.querySelector(`#ytt-direction-stage .ytt-video-card[data-video-id="${vid}"]`), otherExploreId);
await page.locator('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"] .ytt-card-menu-btn').click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.waitForFunction(() => !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]'));
await page.waitForTimeout(150);
const feedbackTokensSent = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/feedback").flatMap((r) => r.body?.feedbackTokens || []);
const niCheck = {
  cardsAfterNi: await page.locator("#ytt-direction-stage .ytt-video-card").count(),
  scrollAfterNi: await page.evaluate(() => window.scrollY),
  extraSearchCalls: innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search").length,
  feedbackTokensSent,
  clearHiddenText: await page.locator('#ytt-direction-stage [data-ytt-adv-action="clear-hidden"]').textContent(),
};
check(
  "card ⋮ Not Interested removes videoRenderer and lockupViewModel cards in-place without reload or scroll reset, sends extracted feedbackTokens (including lockup serialCommand), and updates clear-hidden counter",
  niCheck.cardsAfterNi === cardsBeforeNi - 2 &&
    niCheck.scrollAfterNi === scrollBeforeNi &&
    niCheck.extraSearchCalls === 0 &&
    niCheck.feedbackTokensSent.length === 2 &&
    niCheck.feedbackTokensSent.includes("tok_sub_gal_1") &&
    !niCheck.feedbackTokensSent.includes("dont_rec_sub_gal_1") &&
    niCheck.clearHiddenText.includes("(2)"),
  niCheck,
);

// Block Channel on /@noisy_explore_ch -> removes all non-member cards of that channel in-place without /search reload.
const noisyBeforeBlock = await page.locator('#ytt-direction-stage .ytt-video-card[data-channel-key="/@noisy_explore_ch"]').count();
innertubeLog.length = 0;
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${targetExploreId}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="block-channel"]').click();
await page.waitForFunction(() => document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-channel-key="/@noisy_explore_ch"]').length === 0);
const blockChCheck = {
  noisyBeforeBlock,
  noisyAfterBlock: await page.locator('#ytt-direction-stage .ytt-video-card[data-channel-key="/@noisy_explore_ch"]').count(),
  extraSearchCalls: innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search").length,
  hasBlockedPill: Boolean(await page.locator('#ytt-direction-stage .ytt-blocked-ch-pill[data-channel-key="/@noisy_explore_ch"]').count()),
};
check(
  "card ⋮ Block Channel removes all explore cards of that channel in-place without reload and displays removable pill in Advanced panel",
  blockChCheck.noisyBeforeBlock >= 2 && blockChCheck.noisyAfterBlock === 0 && blockChCheck.extraSearchCalls === 0 && blockChCheck.hasBlockedPill,
  blockChCheck,
);

// Reload page -> both hidden videos and blocked channel persist!
await page.reload();
await page.waitForSelector('.ytt-native-chip[data-ytt-group-id="g_gal"]');
await page.locator('.ytt-native-chip[data-ytt-group-id="g_gal"]').click();
await page.waitForSelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_2"]');
const afterReloadPersist = await page.evaluate((vid) => ({
  hiddenExploreStillGone: !document.querySelector(`#ytt-direction-stage .ytt-video-card[data-video-id="${vid}"]`),
  hiddenLockupStillGone: !document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]'),
  blockedStillGone: document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-channel-key="/@noisy_explore_ch"]').length === 0,
}), otherExploreId);
check(
  "hidden videos and blocked explore channels persist across full page reload",
  afterReloadPersist.hiddenExploreStillGone && afterReloadPersist.hiddenLockupStillGone && afterReloadPersist.blockedStillGone,
  afterReloadPersist,
);

// Unblock channel pill & clear hidden videos in Advanced panel -> restores both in feed!
await page.locator('.ytt-chipbar-adv-slot [data-ytt-adv-toggle="direction"]').click();
await page.waitForSelector('#ytt-direction-stage .ytt-blocked-ch-pill[data-channel-key="/@noisy_explore_ch"] .ytt-blocked-ch-remove');
await page.locator('#ytt-direction-stage .ytt-blocked-ch-pill[data-channel-key="/@noisy_explore_ch"] .ytt-blocked-ch-remove').click();
await page.waitForFunction(() => document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-channel-key="/@noisy_explore_ch"]').length >= 2);
await page.locator('#ytt-direction-stage [data-ytt-adv-action="clear-hidden"]').click();
await page.waitForFunction((vid) => Boolean(document.querySelector(`#ytt-direction-stage .ytt-video-card[data-video-id="${vid}"]`)) && Boolean(document.querySelector('#ytt-direction-stage .ytt-video-card[data-video-id="sub_gal_1"]')), otherExploreId);
check("unblocking channel pill and clearing hidden videos in Advanced panel refresh the feed and restore cards", true);

// 5) Review regression probes:
//    (a) ratioA=90% preserves Stream A proportion across pagination batches by fetching A continuations on deficit.
await page.evaluate(() => window.scrollTo(0, 0));
innertubeLog.length = 0;
await page.locator('#ytt-direction-stage [data-ytt-setting="ratioA"]').evaluate((el) => {
  el.value = "90";
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.waitForFunction(() => document.querySelectorAll("#ytt-direction-stage .ytt-video-card").length >= 20);
const ratio90Batch1 = await page.evaluate(() => {
  const explore1 = [...document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-member="false"]')];
  return {
    exploreLen: explore1.length,
    streamACount: explore1.filter((c) => c.dataset.videoId.startsWith("sr_fresh")).length,
    streamBCount: explore1.filter((c) => c.dataset.videoId.startsWith("sr_pop")).length,
  };
});
for (let step = 0; step < 2; step++) {
  const prev = await page.locator("#ytt-direction-stage .ytt-video-card").count();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction((n) => document.querySelectorAll("#ytt-direction-stage .ytt-video-card").length >= n + 16, prev, { timeout: 6000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => !document.querySelector("#ytt-direction-stage .ytt-stage-footer")?.textContent?.includes("正在加载"));
}
const ratio90Conts = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search" && r.body?.continuation).map((r) => r.body.continuation);
const ratio90Batch3 = await page.evaluate(() => {
  // Check Batch 3 (cards 42..60, i.e. 3rd batch of 18 after initial 24 + Batch 2 of 18).
  const batch3 = [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].slice(42, 60);
  return {
    batch3Len: batch3.length,
    streamACount: batch3.filter((c) => c.dataset.videoId.startsWith("sr_fresh")).length,
    streamBCount: batch3.filter((c) => c.dataset.videoId.startsWith("sr_pop")).length,
  };
});
check(
  "ratioA=90% replenishes Stream A continuations for both initial 24-card batch and pagination so Batch 1 & Batch 3 stay A-dominant",
  ratio90Batch1.exploreLen >= 16 &&
    ratio90Batch1.streamACount / ratio90Batch1.exploreLen >= 0.8 &&
    ratio90Batch3.batch3Len === 18 &&
    ratio90Batch3.streamACount >= 14 &&
    ratio90Batch3.streamBCount <= 4 &&
    ratio90Conts.some((t) => t.includes("_fresh")) &&
    !ratio90Conts.some((t) => t.includes("_pop")),
  { ratio90Batch1, ...ratio90Batch3, ratio90Conts },
);
await page.evaluate(() => window.scrollTo(0, 0));
await page.locator('#ytt-direction-stage [data-ytt-adv-action="reset-defaults"]').click();
await page.waitForFunction(() => [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].some((c) => c.dataset.videoId.includes("_1_3")));

//    (b) Unknown menu feedback action ("从观看记录中移除") does NOT call /feedback, and remote WL/feedback errors surface failure toasts.
const unknownTokCardId = await page.evaluate(() => [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].find((c) => c.dataset.videoId.startsWith("sr_pop") && c.dataset.videoId.endsWith("_1_3"))?.dataset.videoId || "");
const failTestCardId = await page.evaluate(() => [...document.querySelectorAll("#ytt-direction-stage .ytt-video-card")].find((c) => c.dataset.videoId.startsWith("sr_pop") && c.dataset.videoId.endsWith("_1_4"))?.dataset.videoId || "");

mockFailWatchLater = true;
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${failTestCardId}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="watch-later"]').click();
await page.waitForFunction(() => document.querySelector(".ytt-feed-toast")?.textContent?.includes("保存失败"));
mockFailWatchLater = false;
const wlFailToast = await page.locator(".ytt-feed-toast").textContent();

innertubeLog.length = 0;
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${unknownTokCardId}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.waitForFunction((vid) => !document.querySelector(`#ytt-direction-stage .ytt-video-card[data-video-id="${vid}"]`), unknownTokCardId);
await page.waitForTimeout(100);
const unknownTokFeedbackCalls = innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/feedback").length;

mockFailFeedbackStatus = 403;
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${failTestCardId}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.waitForFunction(() => document.querySelector(".ytt-feed-toast")?.textContent?.includes("同步到 YouTube 失败"));
mockFailFeedbackStatus = 0;
const fbFailCheck = {
  wlFailToast,
  unknownTokFeedbackCalls,
  fbFailToast: await page.locator(".ytt-feed-toast").textContent(),
  cardStillHiddenLocally: !Boolean(await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${failTestCardId}"]`).count()),
};
check(
  "unknown menu feedback tokens never hit /feedback, and remote Watch Later / feedback failures report errors while preserving local hide",
  fbFailCheck.wlFailToast.includes("保存失败") &&
    fbFailCheck.unknownTokFeedbackCalls === 0 &&
    fbFailCheck.fbFailToast.includes("同步到 YouTube 失败") &&
    fbFailCheck.cardStillHiddenLocally,
  fbFailCheck,
);

//    (c) 2000-item hiddenVideos capacity eviction & rapid back-to-back hides never trigger a full-grid reload.
await popup.evaluate(async () => {
  const seed = Array.from({ length: 2000 }, (_, i) => `seed_old_${i}`);
  await chrome.storage.local.set({ yttFeedFeedback: { hiddenVideos: seed, blockedChannels: [] } });
});
await page.waitForSelector(`#ytt-direction-stage .ytt-video-card[data-video-id="${failTestCardId}"]`);
const capCards = await page.evaluate(() => [...document.querySelectorAll('#ytt-direction-stage .ytt-video-card[data-member="false"]')].slice(0, 2).map((c) => c.dataset.videoId));
const countBeforeCap = await page.locator("#ytt-direction-stage .ytt-video-card").count();
innertubeLog.length = 0;
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${capCards[0]}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.locator(`#ytt-direction-stage .ytt-video-card[data-video-id="${capCards[1]}"] .ytt-card-menu-btn`).click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.waitForFunction((ids) => ids.every((id) => !document.querySelector(`#ytt-direction-stage .ytt-video-card[data-video-id="${id}"]`)), capCards);
await page.waitForTimeout(250);
const storedAfterCap = (await popup.evaluate(() => chrome.storage.local.get("yttFeedFeedback"))).yttFeedFeedback.hiddenVideos;
const capCheck = {
  countAfterCap: await page.locator("#ytt-direction-stage .ytt-video-card").count(),
  extraSearchCalls: innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/search").length,
  storedLen: storedAfterCap.length,
  bothPersisted: capCards.every((id) => storedAfterCap.includes(id)),
};
check(
  "hiding videos at the 2000-item cap and back-to-back never triggers a full-grid reload or stale storage echo",
  capCheck.countAfterCap === countBeforeCap - 2 && capCheck.extraSearchCalls === 0 && capCheck.storedLen === 2000 && capCheck.bothPersisted,
  capCheck,
);

//    (d) Hiding the last remaining visible card in #ytt-group-workspace does not trigger a spurious reload on reconcile.
await popup.evaluate(() => chrome.storage.local.set({ yttFeedFeedback: { hiddenVideos: [], blockedChannels: [] } }));
await page.locator('#ytt-guide-groups .ytt-guide-item[data-group-id="g_it"] .ytt-guide-main').click();
await page.waitForSelector('#ytt-group-workspace .ytt-video-card[data-video-id="sub_it_1"]');
innertubeLog.length = 0;
await page.locator('#ytt-group-workspace .ytt-video-card[data-video-id="sub_it_1"] .ytt-card-menu-btn').click();
await page.locator('.ytt-card-menu [data-ytt-card-action="not-interested"]').click();
await page.waitForFunction(() => document.querySelectorAll("#ytt-group-workspace .ytt-video-card").length === 0);
// Force reconcile() via yt-page-data-updated and confirm workspace stays empty without reloading.
await page.evaluate(() => { window.dispatchEvent(new Event("yt-page-data-updated")); });
await page.waitForTimeout(250);
const wsLastCardCheck = {
  remainingCards: await page.locator("#ytt-group-workspace .ytt-video-card").count(),
  extraBrowseCalls: innertubeLog.filter((r) => r.endpoint === "/youtubei/v1/browse").length,
  stats: await page.locator("#ytt-group-workspace .ytt-ws-stats").textContent(),
};
check(
  "hiding the last visible card in #ytt-group-workspace updates stats to 0 without triggering a reload on reconcile",
  wsLastCardCheck.remainingCards === 0 && wsLastCardCheck.extraBrowseCalls === 0 && wsLastCardCheck.stats.startsWith("0 个视频"),
  wsLastCardCheck,
);
await popup.evaluate(() => chrome.storage.local.set({ yttFeedFeedback: { hiddenVideos: [], blockedChannels: [] } }));
await page.locator('ytd-guide-renderer a[href="/"]').click();
await page.waitForSelector('.ytt-native-chip[data-ytt-group-id="g_gal"]');

// Reload popup to ensure yttFeedSettings & yttFeedFeedback never break popup rendering.
await popup.reload();
await popup.waitForSelector("#maxColumns");

// Deleting the currently active Home direction group exits #ytt-direction-stage and restores native Home immediately.
await page.locator('.ytt-native-chip[data-ytt-group-id="g_skill"]').click();
await page.waitForSelector("#ytt-direction-stage .ytt-video-card");
await popup.evaluate(async () => {
  await YTTGroups.deleteGroup("g_skill");
  await YTTGroups.flushSync();
});
await page.waitForFunction(() => !document.getElementById("ytt-direction-stage") && !document.querySelector('.ytt-native-chip[data-ytt-group-id="g_skill"]'));
const deletedActiveDirCheck = await page.evaluate(() => {
  const contents = document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents');
  return {
    stageGone: !document.getElementById("ytt-direction-stage"),
    chipGone: !document.querySelector('.ytt-native-chip[data-ytt-group-id="g_skill"]'),
    allUnDimmed: !document.getElementById("native-chip-all")?.hasAttribute("data-ytt-native-dimmed"),
    nativeRestored: contents?.hidden === false && getComputedStyle(contents).display !== "none",
  };
});
check(
  "deleting the currently active Home direction group unmounts #ytt-direction-stage, un-dims native 全部, and restores native #contents",
  deletedActiveDirCheck.stageGone && deletedActiveDirCheck.chipGone && deletedActiveDirCheck.allUnDimmed && deletedActiveDirCheck.nativeRestored,
  deletedActiveDirCheck,
);

await popup.fill("#blockWords", "");
await page.waitForTimeout(200);

check("no errors on the page", errors.length === 0, errors);

await ctx.close();
server.close();
fs.rmSync(dir, { recursive: true, force: true });
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`);
process.exit(failed ? 1 : 0);
