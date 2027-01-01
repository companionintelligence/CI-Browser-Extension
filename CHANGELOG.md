# Changelog

All notable changes to the Companion Intelligence Browser Extension are
documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.7.2] - 2027-01-01

### Changed
- The popup uses shared Companion colors, spacing and icon sizes. Buttons
  are easier to tap on small screens and show keyboard focus.

### Fixed
- After an outage, retries now send only captures still in the queue.
  Expired entries stay discarded, and partial acknowledgments apply to the
  correct records even when the browser restarts.

## [1.7.1] - 2026-12-28

### Changed
- **Financial data is off until you turn it on.** WSJ's market quotes (symbol,
  price and change) are read only after you switch on **Financial data** in
  Settings. WSJ articles are read as before. Firefox builds declare financial
  data as an optional category, as the store listings do.
- **Docs and store copy match the shipped sites.** Twelve sites ship, with 13
  match patterns. The Robinhood profile is gone, so its financial-account
  wording is removed from the privacy policy and the store listing.

### Fixed
- The one-off history re-sync flag is cleared even when that sync fails, so it
  cannot be left behind.
- A scrape that finds nothing logs how many containers matched, never page
  content.

## [1.7.0] - 2026-12-21

### Added
- **Post-quantum sign-in tokens.** When your Memory says it accepts ML-DSA-65
  tokens, the extension asks CI-Portal to sign its tokens that way. If the
  Memory, or the Hub in front of it, then refuses one, the extension gets an
  Ed25519 token at once, saves the capture with it, and asks again a day
  later. A Memory that does not say so gets Ed25519 tokens, as before.

## [1.6.4] - 2026-12-03

### Added
- **Self-hosted Memories.** A Memory you added to your CI-Portal account
  yourself (docker compose, Memory Desktop, your own domain or tailnet) is
  listed with its address and a "Self-hosted" label. It is never chosen for
  you. Choosing it asks the browser for that one address, addresses the sign-in
  to that Memory, and keeps a capture-only key from it when the Memory offers
  one, so saving continues after the sign-in expires.
- **Optional host access** (`https://*/*` and this computer's loopback),
  requested only for the address you pick or type. A typed address is asked for
  too.
- **A connected step.** The first sign-in now ends on a one-time "You're
  connected" card: what gets saved, a pause control, and ignored sites. "Got
  it" dismisses it for good.
- **"I run my own Memory" on Welcome.** A screen takes a Memory address before
  sign-in. CI-Portal sign-in still applies.

### Changed
- **A typed Memory address must be https.** Plain http is accepted only for this
  computer (`localhost`, `127.0.0.1`, `[::1]`). Addresses saved before keep
  working.
- **Clearer first run.** Welcome says what you need and defines Memory, and it
  links to create a CI-Portal account. Error reports are disclosed there, with a
  link to Privacy & settings.
- **No Memory found** lists the steps and opens CI-Portal first. It checks again
  by itself when the popup opens or regains focus.
- **Sign-in errors** show a plain-language line. The raw message is behind
  "Show details".

### Fixed
- **Memory bulk receipts.** A successful HTTP response can still reject individual
  captures. History, bookmarks and downloads now mark only acknowledged records
  as synced, while rejected live captures stay queued for retry.
- **Live capture durability.** Captures are stored before upload and removed only
  after acknowledgment, so a background worker stop during the request does not
  erase its pending batch.

## [1.6.3] — 2026-11-22

### Changed
- **Microsoft Edge Add-ons publishing is on hold.** `release.yml` leaves Edge
  out of the release body, and its publish steps are commented out until a
  release is approved for Edge (#136). The store listing kit says so too (#137).

### Security
- **axios 1.13.4 → 1.21.1.** The background worker's HTTP client is past the
  high-severity advisories that `yarn npm audit` reported against axios below
  1.20.0.

## [1.6.2] — 2026-11-04

### Added
- **Per-category scrape consent** replaces the single sensitive flag: a profile
  that declares a data category doesn't read its page until you grant that
  category (#125).

### Changed
- **Scraped dates are plain dates.** A `M/D/YYYY` value such as Netflix's
  `watchedDateTime` is now stored as `YYYY-MM-DD` instead of an instant, so it
  can't read as the day before in another time zone. Rows already in Memory keep
  their old form.
- **Release reporting** — a green release now means every non-waived store has
  accepted the build for review (#122).
- **Firefox release retry workflow**, and the store-credential check now confirms
  the AMO credentials belong to the add-on's author (`57f722c`, `04d4c54`).

### Fixed
- **Safari iOS startup** — register only the `webNavigation` events supported by
  the current browser. Safari omits `onHistoryStateUpdated`; registering it
  unconditionally caused the background extension to fail during startup and
  left the popup loading indefinitely.
- **Store publish steps were always skipped** — the credential gate in
  `release.yml` read a value a step's own `if:` cannot see, so no store step ran
  while the release still reported success. A missing credential now fails the
  release (#100).
- **Edge publishing** uses the supported Add-ons API v1.1 (#123).
- **Sync log rows** are legible in the default dark theme (#121).
- **Queued captures** survive an outage of up to a day (#126).
- **Company logo** stays in the browser toolbar and the stores (#127).
- **A clean checkout installs and builds** again, after a test file in
  `src/entrypoints/` was taken for an entrypoint (#131).
- **Bad dates stay as written.** `parseDate` no longer turns values such as
  `2/30/2026` or `3/4/0026` into a confident wrong date (#131).

## [1.6.1] — 2026-10-29

### Added
- **Opt-out error reporting (Sentry)** — the background worker and the popup can
  report their own crashes to Sentry project `ci-browser-extension`. On wherever
  a DSN was compiled in (`WXT_SENTRY_DSN`); the user turns it off with **Send
  error reports** in the popup, which overrides a baked-in DSN immediately in
  every context. Content scripts do **not** report at all — the SDK is not
  linked into them — because a content script's own URL is the page the user is
  reading. Every web address is removed from every event (origin and path, not
  just the query string), except Lifescope's own Portal hosts; the Firefox
  `moz-extension://<uuid>` install identifier is collapsed out of stack frames;
  breadcrumbs, request context, user, locale and timezone are all removed. No
  new permissions, no manifest change, no remotely hosted code. A build without
  a DSN tree-shakes the SDK out entirely. See
  `docs/operations/error-reporting.md`, `PRIVACY.md` §3.1, and `.env.example`.
- **Safari CI coverage** — `build-and-test.yml` now builds the Safari desktop
  (MV2) and iOS/mobile (MV3) bundles on every push/PR, and `release.yml`
  attaches both as release assets alongside Chrome and Firefox.
- **Safari release documentation** — PUBLISHING.md now has a full Apple App
  Store section covering the `safari-web-extension-converter` Xcode-wrapper
  step, signing, and App Store Connect submission (previously undocumented —
  the Xcode wrapper project itself is still generated manually per release,
  not committed to this repo). DEVELOPMENT.md and README.md document local
  Safari testing.
- **Store auto-publish** — `release.yml` now publishes to Chrome Web Store,
  Firefox AMO, and Microsoft Edge Add-ons when the Release workflow is dispatched for a matching `v*` tag, gated on
  per-store secrets (skips cleanly if they're unset). Edge's release zip is
  now attached to GitHub Releases too (previously built but never uploaded).
  See PUBLISHING.md → "CI/CD Auto-Publish Setup" for which secrets each store
  needs. The Edge step is unverified against a live account — flagged in the
  workflow and docs.

### Fixed
- **`release.yml` was broken** — it ran `npm ci`, which cannot install this
  workspace (`workspace:*` protocol isn't supported by npm). Switched to the
  same yarn 4 / corepack flow already used in `build-and-test.yml`.
- **Firefox-only manifest keys leaking into other browsers** —
  `browser_specific_settings.gecko` (AMO's `data_collection_permissions`
  disclosure) was appearing in the Chrome and Safari manifests too. Scoped it
  to the Firefox build only.
- **Stale toolbar name** — the popup's `<title>` ("CI Browser Extension"),
  which WXT uses as the manifest `action.default_title`, was overriding the
  "Companion Intelligence" branding set in `wxt.config.ts` on every browser.
- `package.json`'s `description` (baked into every manifest) still said
  "Chrome and Firefox"; now mentions Safari too.

## [1.6.0] — 2026-10-29

Everything shipped since 1.4.0. No 1.5.0 release was published.

### Added
- **Sign in through Companion Portal** — OpenID Connect Authorization Code +
  PKCE in a browser-managed window, using the `identity` permission. The
  extension stores tokens, never a password, and the cookie/CSRF login is gone
  (#49, #50, #63).
- **Automatic Memory discovery** — after sign-in the extension asks the Portal
  where your Companion Memory server runs. If Memory runs on more than one
  machine, the popup asks which one (#63).
- **Five more site profiles** — CNN, WSJ, Quora, Airbnb and Robinhood, 13 in
  total. They had been registered but could not run until the content-script
  match list was fixed (#71).
- **Durable capture queue** — captures that fail to upload are kept locally (up
  to 500, five delivery attempts each) and retried at the start of the next sync
  (#71).
- **Search indexing** — after an upload the extension asks CI-Server to index
  the new items for search (`ingest/finish`) (#71).

### Changed
- **`cookies` permission removed** — the extension no longer requests it, so it
  cannot read any site's cookies.
- **Records carry their source** — `source_system` and a per-record source id,
  so re-syncing the same page, bookmark or download updates one row (9ff547e).
- **Financial profile is gated** — the Robinhood profile is marked sensitive and
  runs only when the sensitive-scraping setting is on. The check runs in the
  content script before any element is read, and the setting is off by default.
  The popup control for it is hidden in this release (eac19cf).
- **Popup redesigned** as a guided flow on the CI design system (#97).
- **Safari** — sign-in uses the Portal HTTPS callback, bookmark and download sync
  is hidden there (#87, #88), and the popup loads from relative chunk URLs (#105).
- **License** — PolyForm Noncommercial 1.0.0 (#106).

### Fixed
- **Ignore lists cover every capture path** — they previously applied only to
  live page visits and history backfill. Site profiles, bookmarks, downloads and
  saved highlights now honor them (#72).
- **Chrome visit times kept** — history backfill files each visit under its real
  timestamp instead of the sync day (#65).
- **No invented durations** — the most recent visit no longer gets a fabricated
  30-second duration (#104).
- **Stable scrape ids** — scrape `source_id` comes from item content rather than
  array position (#82).

## [1.4.0] — 2026-06-10

First release prepared for public store submission (Chrome Web Store,
Firefox AMO, Safari). Consolidates the June stability, privacy, and
capture-expansion work.

### Added
- **MV3 alarms lifecycle** — background scheduling moved to `chrome.alarms`
  (`ci-auth-check` 1 min, `ci-auto-sync` 10 min, `ci-last-seen` 5 min) so
  scheduled work survives service-worker suspension (#45, #37).
- **Highlight capture** — context-menu "save selection" posts the highlighted
  text to your CI Server (#45, closes #25).
- **Streaming scrape profiles** — Max, Paramount+, and Prime Video, joining
  Netflix, Hulu, and Disney+ (#46).
- **Device `last_seen` heartbeat** and improved device matching aligned with
  the refactored CI-Server device service (#37).
- Regression tests for blacklist matching, URL parsing, and sync bookkeeping.

### Changed
- **Terminology: "blacklist" → "ignored"** across the popup and background,
  with the "Ignored Pages and Sites" manager (#32). Internal identifiers are
  unchanged.
- Device identity now reports `device_type: "browser"` / `platform: "web"`
  plus manufacturer / OS / app version to match CI-Server's `ensureDeviceExists`.

### Fixed
- **Privacy: blacklist off-by-one** — the recorder evaluated the ignore list
  against the _previously_ visited page while uploading the _current_ one, so a
  page visited right after a clean one could be sent despite being ignored. It
  now checks the URL actually being recorded (#44).
- **Chrome 88 compatibility** — replaced `URL.parse()` (Chrome/Firefox 126+)
  with a `try/catch` helper, matching the declared `minimum_chrome_version` (#44).
- **Fresh-install error loop** — auth polling no longer throws
  `Invalid url: "https://"` every second before a server domain is configured (#44).
- Removed dead code: an unused cross-site form-field capture and a no-op
  `window.fetch` patch in the content script, and no-op settings-reload
  dispatches (#44).

### Performance
- **Bounded sync bookkeeping** — marking items synced now batches one
  storage write per uploaded slice instead of one per item (#44).

## [1.3.0] — 2026-02-27
- Popup redesign on shadcn/Tailwind; sync history & logs panel.

## [1.2.0] — 2026-02-25
- Bookmark and download sync; per-type sync toggles.

## [1.1.0] — 2026-02-04
- Auto-sync of full browser history with configurable time ranges.

## [1.0.1] — 2025-11-19
- Stability fixes to history sync and authentication.

## [1.0.0] — 2025-09
- Initial release: browsing-history capture to a private CI Server with
  token-based authentication.

[Unreleased]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.7.2...HEAD
[1.7.2]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.6.4...v1.7.0
[1.6.4]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.6.3...v1.6.4
[1.6.3]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.6.2...v1.6.3
[1.6.2]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/companionintelligence/CI-Browser-Extension/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/companionintelligence/CI-Browser-Extension/releases/tag/v1.6.0
[1.4.0]: https://github.com/companionintelligence/CI-Browser-Extension/releases/tag/v1.4.0
