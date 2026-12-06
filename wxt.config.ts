import path from "node:path";
import { defineConfig } from "wxt";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react-swc";

import { OPTIONAL_MEMORY_ORIGINS } from "./src/lib/memoryAddress";
import { firefoxOptionalDisclosures } from "./src/scrape/disclosure";
import { SCRAPE_PROFILES } from "./src/scrape/profiles";

/**
 * The extension icon, at every size the manifest advertises. Referenced from
 * three places, which must agree:
 *   - top-level `icons`          — about:addons / chrome://extensions entry
 *   - `action.default_icon`      — the toolbar button on MV3 (Chrome)
 *   - `browser_action.default_icon` — the toolbar button on MV2 (Firefox)
 *
 * The files are verified copies of @companionintelligence/assets icons/png/* (scripts/sync-brand.mjs
 * --check); the origin is CI-Common assets/logos. They shipped for a while as
 * the wxt template's green puzzle-piece placeholders.
 */
const ICONS = {
  "16": "icon/16.png",
  "32": "icon/32.png",
  "48": "icon/48.png",
  "96": "icon/96.png",
  "128": "icon/128.png",
} as const;

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifest: (env) => ({
    // Safari ships through App Store Connect, where the listing is
    // "Companion Memory"; every other store keeps the original branding.
    name:
      env.browser === "safari" ? "Companion Memory" : "Companion Intelligence",
    // Origins the BACKGROUND needs to reach directly: the Portal (OIDC) and
    // whichever host runs the user's Memory server.
    //
    // Scraped sites are deliberately NOT listed. A content script's `matches`
    // already grants it access to its own page, so naming Netflix/Hulu/Disney+
    // here granted the background extra fetch/tabs reach it never used and
    // inflated the install-time permission warning — while being stale anyway
    // (the scraper injects on 12 patterns, this list named 3).
    //
    // Local dev origins are Firefox/dev-only: a production Chrome or Safari
    // listing should not ask for localhost access, and store reviewers flag it.
    host_permissions: [
      "*://*.companionintelligence.com/*",
      "*://*.companionintel.com/*",
      "*://*.ci.computer/*",
      ...(env.mode === "development"
        ? [
            "*://*.ci.localhost/*",
            "*://ci-server.localhost/*",
            // Per-worktree dev stacks route at ci-server-<worktree-name>.localhost
            // (scripts/dev-stack/index.ts in CI-Server) — without this, only the
            // primary checkout's stack is reachable and every worktree stack's
            // background fetch silently hits normal CORS.
            "*://ci-server-*.localhost/*",
          ]
        : []),
    ],
    // A person's own Memory can live anywhere they run it (their own domain, a
    // tailnet name, this computer). Nothing here is granted at install: the
    // popup asks for the one origin the person picks or types, from their
    // click (src/lib/originAccess.ts). MV2 has no separate host list, and wxt
    // drops `optional_host_permissions` there.
    ...(env.manifestVersion === 2
      ? { optional_permissions: OPTIONAL_MEMORY_ORIGINS }
      : { optional_host_permissions: OPTIONAL_MEMORY_ORIGINS }),
    permissions: [
      "alarms",
      "bookmarks",
      "contextMenus",
      "downloads",
      "history",
      // OIDC Auth-Code+PKCE via chrome.identity.launchWebAuthFlow (Phase 3).
      // Replaces the legacy CI-Server cookie/CSRF session flow, so the
      // "cookies" permission is no longer needed.
      "identity",
      "storage",
      // The capture queue holds up to 50 MB; Chrome's default storage.local quota is 10 MB.
      "unlimitedStorage",
      "tabs",
      "webNavigation",
    ],
    // AMO-only disclosure requirement — scoped to Firefox so it doesn't leak
    // into the Chrome/Safari/Edge manifests (Safari's Xcode wrapper reads the
    // Safari manifest verbatim, so stray Firefox keys would show up there too).
    ...(env.browser === "firefox"
      ? {
          browser_specific_settings: {
            // data_collection_permissions is an AMO disclosure requirement that
            // WXT's manifest types don't model yet, hence the loose cast
            gecko: {
              id: "@ci-browser-extension",
              data_collection_permissions: {
                required: [
                  "bookmarksInfo",
                  "websiteActivity",
                  "websiteContent",
                  "browsingActivity",
                ],
                // Declared OPTIONAL, not required: a consent-gated profile does not
                // run until the user grants its category (src/lib/scrapeSettings.ts).
                // Firefox surfaces optional categories as a separate consent, which
                // is exactly the shape of this setting. Omitting it entirely would
                // under-declare what the extension can collect.
                //
                // The scrape part is derived from the registry, the way `matches` is,
                // so it cannot drift from the profiles that ship. See
                // src/scrape/disclosure.ts.
                //
                // `technicalAndInteraction` covers Sentry crash reports. Also
                // optional, and for the same reason: reporting is opt-OUT, so
                // the user can switch it off from the popup at any time — which
                // is precisely the distinction AMO draws between required and
                // optional. A build with no DSN collects none of it; the
                // declaration is written for the published build that does.
                // See docs/operations/error-reporting.md.
                optional: [
                  ...firefoxOptionalDisclosures(SCRAPE_PROFILES),
                  "technicalAndInteraction",
                ],
              },
            } as unknown as { id: string },
          },
        }
      : {}),
    icons: ICONS,
    // Mobile browser optimizations
    action: {
      default_title: "Companion Intelligence",
      default_popup: "popup.html",
      // Not cosmetic: Chrome falls back to the top-level `icons` when an action
      // declares no icon of its own, but Firefox does NOT — an MV2
      // `browser_action` with no `default_icon` gets the browser's generic
      // puzzle-piece button however correct `icons` is.
      default_icon: ICONS,
    },
    // wxt 0.20 builds the action block from the popup entrypoint (its
    // `<meta name="manifest.type" content="browser_action">`) and, on the MV2
    // path, converts `action` -> `browser_action` while DROPPING default_icon —
    // verified: it survives in chrome-mv3 and vanishes in firefox-mv2. Setting
    // the MV2 key directly is what actually reaches Firefox. Remove once wxt
    // carries default_icon through the conversion.
    ...(env.manifestVersion === 2
      ? { browser_action: { default_icon: ICONS } }
      : {}),
    // Add Android Chrome support
    minimum_chrome_version: "88",
  }),
  hooks: {
    // App Store validation rejects iOS Safari extensions whose MV2
    // background declares scripts without `persistent: false` (Safari has no
    // persistent background pages). Applied after WXT generates the
    // background entry, since a `manifest.background` override would be
    // clobbered by the generated one.
    "build:manifestGenerated": (wxt, manifest) => {
      if (wxt.config.browser === "safari" && manifest.background) {
        // `manifest.background` is typed as the MV3 service-worker shape OR the
        // MV2 scripts/page shape, and only the MV2 half declares `persistent`,
        // so the bare assignment does not type-check. Assert rather than narrow
        // on `"scripts" in background`: narrowing would stop writing the key on
        // the MV3 (safari-mobile) build and that is a manifest-output change,
        // not a typing fix. Keep behaviour identical; see PR discussion.
        (manifest.background as { persistent?: boolean }).persistent = false;
      }
    },
  },
  srcDir: "src",
  // Clean store-artifact names (the package is @ci/ci-browser-extension, which
  // would otherwise produce "cici-browser-extension-*.zip")
  zip: {
    name: "ci-browser-extension",
    // Coverage reports are test output, so the source zip leaves them out.
    excludeSources: ["coverage/**"],
  },
  modules: ["@wxt-dev/module-react"],
  // Don't auto-launch Chrome via web-ext — on Linux the CDP pipe often dies with
  // ECONNRESET after a successful build. Load `.output/chrome-mv3-dev` unpacked instead.
  webExt: {
    disabled: true,
  },
  // Output configurations for different browsers including mobile
  outDir: ".output",
  // Enable mobile browser builds
  alias: {
    shadcn: "packages/shadcn/src",
  },
  vite: () => ({
    build: {
      minify: false,
    },
    plugins: [
      react(),
      tailwindcss(),
      // iOS Safari Web Extension popups resolve `/chunks/…` against the wrong
      // origin, so the script never loads and the sheet is blank. Rewrite to
      // same-directory relatives. Do not set Vite `base: './'` — WXT emits
      // popup.html at the bundle root while Vite still treats the source as
      // `src/entrypoints/popup/`, which produces `../../../chunks/…` (outside
      // the .appex).
      {
        name: "safari-popup-relative-urls",
        transformIndexHtml(html) {
          return html.replace(/(src|href)="\//g, '$1="./');
        },
      },
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
  }),
});
