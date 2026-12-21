# Store Listing Kit — Companion Intelligence v1.7.0

> Copy-paste source for Chrome Web Store, Firefox AMO, Microsoft Edge Add-ons, and Apple App Store
> submissions. Assets live alongside this file in `chrome/`, `safari/`, and
> `shared/`.
>
> **Every claim below is checked against the shipped code.** Reviewers at all
> three stores diff the listing against the uploaded manifest, so do not add a
> capability here that the build does not have — and do not drop a disclosure
> because it is unflattering.
>
> **Brand:** every listing and every in-browser surface shows the company logo
> (`public/logo.png`, and the store icon with its caption). The web globe is not
> used in any listing. It appears only in views of the app ecosystem, such as the
> org profile's app table.

## Shared metadata

| Field | Value |
|-------|-------|
| **Name** | Companion Intelligence |
| **Category** | Productivity |
| **Developer / company** | Lifescope Inc. |
| **Privacy policy URL** | https://github.com/companionintelligence/CI-Browser-Extension/blob/master/PRIVACY.md |
| **Support email** | support@ci.computer _(confirm a monitored inbox)_ |
| **Homepage** | https://ci.computer |
| **Version** | 1.7.0 |

### Short summary (≤132 chars — Chrome & AMO)

> Services delete your history. Back up browsing, bookmarks, downloads and highlights to a Companion server you run yourself.

(123 characters.)

### Full description (Chrome ≤16k, AMO similar)

```
Companion Intelligence saves the browsing activity you choose to a Companion
Memory server you control. It can backfill visits from your browser, keep new
visits in sync, and save bookmarks, downloads and selected highlights when you
enable those features. Your server controls retention and search.

WHAT YOU GET BACK
• "What was that article I read?" — visits keep their titles and visit times.
• "Have I already watched this?" — supported site profiles can save viewing
  history and watch lists.
• "Where did we stay?" — a travel profile can save trips and wish lists.
• "Find that paragraph I saved" — select text, right-click, and it lands as a
  searchable annotation attached to the page it came from.
• A back catalogue on day one — one click imports the last 24 hours, 7, 30 or
  90 days, or a full year, out of your browser's own history.

WHAT IT BACKS UP
• Browsing history — a live feed that records each page as you visit it, plus
  the one-click backfill above. Both stop when you turn History off.
• Original dates are preserved. A Wednesday backfill files Monday's browsing as
  Monday, using the browser's real per-visit timestamps. Entries with no usable
  timestamp are skipped rather than stamped "now".
• Bookmarks — URL, title and date added, captured when you add or change one.
  Separate switch, off by default.
• Downloads — URL, filename, size and state. Separate switch, off by default.
• Highlights — select text, right-click, "Save highlight to Companion
  Intelligence". Selecting text alone captures nothing; only the menu item
  saves it. Long selections are truncated at 10,000 characters, not rejected.
• Site profiles — structured records from 13 supported sites. Streaming
  profiles read viewing history, watch lists, recommendations and profile
  names. News profiles read visible article titles, summaries, authors and
  dates; one also reads published market quotes. Developer and Q&A profiles
  read repositories, issues, questions, answers and follows. A travel profile
  reads trips, wish lists and hosting activity, including earnings. The
  financial-account profile is described below.

Streaming, travel and financial-account profiles run only on the relevant
history, list, trip, hosting, portfolio or order pages. News, developer and
Q&A profiles run on their supported sites. A profile reads only pages you open.

FINANCIAL DATA — READ THIS FIRST
• The Robinhood profile captures portfolio holdings (symbol, company, shares,
  current price, market value, total return), order history (order type,
  quantity, execution price, date, status) and your watch list.
• It is OFF by default. You turn it on yourself, with the "Include financial
  accounts" checkbox in the popup.
• The check runs in the page script before any element is read. With the box
  unticked the extension does not read your brokerage page and discard it — it
  does not read it at all.
• One thing that switch does not cover, stated plainly: WSJ's market-quote
  selector (ticker, price, change) runs as part of ordinary news capture. That
  is published market data on a news page, not an account of yours.

WHERE YOUR DATA GOES
• Captured browsing data goes to the Companion Memory server you choose or run.
• Sign-in goes through a Companion Portal, which defaults to hub.ci.computer.
  That Portal receives your account identity and email address at sign-in and
  renewal. Captured browsing data does not pass through it.
• If Send error reports is on, the extension sends its own error message,
  extension-code stack trace, version and internal task label to Lifescope's
  error-tracking service. Page addresses, captured content and tokens are
  removed. This switch is on by default and can be turned off in the popup.
• Your server governs retention and deletion. No browsing captures upload while
  you are signed out or before a server is configured.
• Re-syncing does not duplicate your archive. Every record carries a stable
  source system and per-record source id, so the same page, bookmark or
  download uploaded twice updates one row instead of creating two.

SIGN-IN AND SETUP
• Sign in once with a Companion account. It is a standard OpenID Connect
  authorization-code + PKCE flow in a browser-managed window — no password is
  ever typed into the extension, which stores tokens, never credentials.
• No cookie access at all. The cookies permission is not requested, so the
  extension cannot read the session cookies of any site you visit.
• After sign-in the extension asks your Portal where your Memory server runs.
  You can choose a discovered server or enter your own address. The browser
  requests access to the selected origin only. Typed remote addresses require
  HTTPS; HTTP is allowed for loopback on this computer.
• Your session renews in the background — you see a sign-in prompt only when
  one is genuinely required.

WHAT IS ON BY DEFAULT
• History capture: on.
• Bookmarks, downloads, background auto-sync and financial-account capture: off
  until you turn them on.

WHAT IT DOES NOT COLLECT
• No passwords, form contents or payment fields.
• No email addresses, plan or billing details from the sites you visit.
• No cookies, from any site.
• Outside the 13 site profiles, no page text and no page HTML. One small script
  does run on every site you visit; it reports scroll depth and the page's meta
  description when asked, and stores nothing.
• Nothing from browser-internal pages — chrome://, about:, file://, data:,
  blob:, javascript: and extension URLs are filtered out of every capture path.
• No browsing capture while you are signed out. Error reporting has its own
  switch, available before sign-in.

CONTROLS
• Independent switches for history, bookmarks, downloads, background auto-sync,
  and "Include financial accounts".
• Ignore lists — add a hostname to exclude a site, or a full URL to exclude one
  page. The rules are applied at the upload step, so they cover every kind of
  capture: page visits, history backfill, site profiles, bookmarks, downloads
  and saved highlights alike.
• Sign out to stop all capture; remove the extension to clear its local state.

HOW IT BEHAVES
• Live captures stay in a local queue until the server acknowledges them.
  Transient outages and expired sign-ins do not use up the retry count. The
  queue keeps at most 24 hours, 2,000 items or 50 MiB, dropping the oldest
  entries when a limit is reached. A record rejected by the server is retried
  up to five times. History, bookmarks and downloads are rescanned on sync.
• Background work runs on browser alarms rather than timers, so scheduled work
  survives the browser suspending the extension.
• A readable sync log keeps the last 50 runs with time range, entries
  processed, entries uploaded, status, error and duration. Export it as JSON or
  clear it whenever you like.
WHAT YOU NEED
• A Companion account and a reachable Companion Memory server associated with
  it, or one you configure yourself. Without a reachable server, browsing
  captures stay local within the retry limits above.
```

### What's new since the public 1.6.1 build

```
• Self-hosted Memories appear as a choice after sign-in. You can also enter an
  address before sign-in. Access is requested only for the selected server.
• Clearer first-run setup, connection status and sign-in errors.
• Per-category consent before a sensitive site profile reads its page.
• Saved dates from supported sites no longer shift by a day across time zones.
• History, bookmarks and downloads now honor per-record Memory receipts.
  Rejected records remain pending instead of being marked synced.
• Live captures are stored before upload and removed only after acknowledgment.
  A background-worker stop during upload therefore leaves the batch queued.
• Temporary network or server failures do not count toward the five-attempt
  limit for records the server itself rejects. The queue still has age, count
  and size limits described above.
• Post-quantum sign-in: when your Memory supports it, the extension's sign-in
  tokens are signed with ML-DSA-65 instead of Ed25519. Otherwise sign-in works
  as before.
```

---

## Chrome Web Store

**Assets** (`store-assets/`)
- Screenshots 1280×800: `shared/screenshot-1..5.png` (min 1, max 5 — submit all five)
- Small promo tile 440×280: `chrome/promo-tile-440x280.png`
- Marquee promo 1400×560: `chrome/promo-marquee-1400x560.png`
- Store icon 128×128: `public/icon/128.png` (in the package)

**Single purpose statement**
> Archive the signed-in user's own browsing activity (history, bookmarks,
> downloads, highlights, and structured items from supported sites) to a
> self-hosted Companion Memory server.

**Permission justifications** — one row per permission in the manifest. Verified
against `wxt.config.ts`; do not add rows for permissions the build does not
request.

| Permission | Justification |
|------------|---------------|
| `history` | Read the user's browsing history to sync it to their own server (core feature). |
| `bookmarks` | Read/observe bookmarks when bookmark sync is enabled. |
| `downloads` | Read/observe downloads when download sync is enabled. |
| `identity` | Run the OIDC sign-in window via `chrome.identity.launchWebAuthFlow` and obtain the extension's redirect URL. This replaced the previous cookie-based login. |
| `tabs` | Read the URL/title of the tab a navigation occurred in, to record the visit. |
| `webNavigation` | Detect navigations to know when a page visit occurred. |
| `storage` | Persist settings, the "already synced" bookkeeping, and the offline retry queue locally. |
| `contextMenus` | Add the right-click "save highlight" item. |
| `alarms` | Schedule background sync without keeping the service worker awake. |
| `unlimitedStorage` | Captures the user chose to save are queued locally while their own Memory server is unreachable, and uploaded when it comes back. The queue keeps each capture for up to 24 hours and is capped at 2,000 entries and 50 MB, trimmed oldest first (`QUEUE_LIMITS` in `src/lib/captureQueue.ts`). Chrome's default local storage limit of 10 MB is too small for a day's queue, so captures would otherwise be lost during an outage. Nothing is stored beyond what is waiting to be uploaded. |
| Host access — `*.companionintelligence.com`, `*.companionintel.com`, `*.ci.computer` | Reach the user's Companion Portal (sign-in, server discovery) and their Memory server (uploads). |
| Optional host access — `https://*/*`, `http://127.0.0.1/*`, `http://[::1]/*`, `http://localhost/*` | The user's own Memory server can be anywhere they run it: their own domain, a private network name, or this computer. Nothing is granted at install. When the user picks a self-hosted Memory from their account, or types a Memory address, the popup requests that one origin from their click, to upload their data there. The broad `https://*/*` pattern is only the set those single-origin requests are drawn from. |
| Host access — `<all_urls>` content script | A lightweight script reports scroll depth and the page `<meta name="description">` when the extension asks. It stores nothing and does not read page text or HTML. Highlight capture is handled by the background script from the context-menu event, not by this script. |
| Host access — 14 site-profile match patterns | The supported-site profiles listed in the description. Each runs only on its own domain. |

**Data-use disclosures (Chrome privacy tab)** — map the applicable categories
and explain error reporting separately:

| Category | Why it applies |
|---|---|
| Web history | Page visits, titles, visit times. |
| User activity | Bookmarks, downloads, scroll depth. |
| Website content | Saved highlights, page meta descriptions, structured items from site profiles. |
| **Financial and payment information** | The Robinhood profile's holdings and order history, and WSJ market quotes. Required even though the Robinhood profile is opt-in — the capability ships. |
| Personally identifiable information | Account name and email used for Portal sign-in, and a generated device descriptor used to label records on the user's server. |
| Authentication information | Portal tokens and an optional Memory capture key stored by the extension to authenticate uploads. |
| Separate error-report disclosure | The extension's own error details go to Lifescope's error-tracking service when Send error reports is enabled; no captured browsing content is included. |

Declare: data is **not sold**, **not used for purposes unrelated to the single
purpose**. Captured browsing data goes to the user's chosen Memory server;
Portal receives sign-in identity, and the error-tracking service receives
sanitized diagnostics when enabled. Describe those separate paths accurately
in any transfer declaration. Link the extension-specific privacy policy URL.

---

## Firefox Add-ons (AMO)

**Assets**: `store-assets/shared/screenshot-1..5.png` (1280×800).
Icon 128 ships in the package.

**Required source upload:** AMO requires a reviewable source archive because the
build uses a bundler. `yarn zip:firefox` emits both the add-on zip and a
`*-sources.zip`; upload the sources zip and point reviewers to `DEVELOPMENT.md`
for the build (`corepack enable && yarn install && yarn build:firefox`). Code is
intentionally **not minified** (`wxt.config.ts` → `vite.build.minify: false`).

**Data collection (declared in the manifest, prompted at install):**
- Required: `bookmarksInfo`, `websiteActivity`, `websiteContent`, `browsingActivity`
- Optional: `financialAndPaymentInfo` — declared optional because the Robinhood
  profile does not run until the user enables "Include financial accounts",
  which matches Firefox's separate opt-in consent for optional categories.

**Permission justifications:** same table as Chrome above.

---

## Microsoft Edge Add-ons

**Assets**: the Chrome (MV3) package, unchanged. Its icons are the company logo
(`public/icon/*`).

**Store logo**: `store-assets/edge/store-logo-300.png` (300×300, company logo).
Partner Center asks for this separately from the package. Check its current size
there before uploading. Regenerate with
`magick public/logo.png -filter Lanczos -resize 300x300 store-assets/edge/store-logo-300.png`.

**Listing images**: `shared/screenshot-1..5.png` and `chrome/promo-*` (same as
Chrome).

---

## Apple App Store (Safari)

Safari ships as a macOS/iOS app that wraps the extension — this requires an
Xcode container project (not in this repo; see `PUBLISHING.md`).

**Assets**
- App icon 1024×1024 (opaque, no alpha): `safari/app-icon-1024.png`
- Screenshots 1280×800: `shared/screenshot-1..5.png`

**Privacy manifest (`PrivacyInfo.xcprivacy`, iOS 17+):**
- `NSPrivacyTracking` = `false`
- `NSPrivacyTrackingDomains` = [] (no cross-user tracking)
- `NSPrivacyCollectedDataTypes` = Browsing History, User Content (highlights and
  site-profile items), **Financial Info** (Robinhood holdings/orders, WSJ
  quotes) — collected, not linked to identity for tracking, not used for tracking
- `NSPrivacyAccessedAPITypes` = declare reasons for any required-reason APIs used
  by the wrapper (e.g. UserDefaults `CA92.1`)

**App Store privacy answers:** Data Types = Browsing History, User Content,
**Financial Info**; Use = App Functionality; **not** linked to the user for
tracking; **not** used for tracking. Privacy policy URL required.

---

## Asset inventory

| File | Size | Used for |
|------|------|----------|
| `shared/demo.gif` | 420×~1300 | README + listing animation |
| `shared/hero.png` | 1280×640 | README hero / social card |
| `shared/screenshot-1..5.png` | 1280×800 | Screenshots (Chrome / AMO / App Store) |
| `chrome/promo-tile-440x280.png` | 440×280 | Chrome small promo tile |
| `chrome/promo-marquee-1400x560.png` | 1400×560 | Chrome marquee |
| `safari/app-icon-1024.png` | 1024×1024 | App Store icon |
| `edge/store-logo-300.png` | 300×300 | Microsoft Edge Add-ons store logo |

All raster assets are regenerated from vector source with
`store-assets/render.sh`, which now also copies the results into the committed
`shared/`, `chrome/` and `safari/` directories — that copy used to be a manual
step people forgot. Edit `store-assets/src/*.mjs` and re-run.

The popup mock-ups in those images are generated from the real `App.tsx` layout
and design tokens, so they must be regenerated whenever the popup changes.
