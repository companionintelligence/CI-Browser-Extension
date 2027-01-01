import axios from "axios";
import { createWrapStore } from "webext-redux";
import { store } from "@/store";
import {
  setState,
  loadUserSettings,
  saveUserSettings,
  addSyncHistoryLog,
} from "@/store/ciStateSlice";
import { siteRegex, parseUrl, isUrlBlacklisted } from "@/utils.ts";
import {
  addSyncedItem,
  addSyncedItems,
  getSyncedItems,
} from "@/lib/syncedItems";
import {
  drainCaptureQueue,
  enqueueCaptures,
  getQueuedCaptures,
} from "@/lib/captureQueue";
import { updateActionBadge } from "@/services/badge";
import { dropIgnoredCaptures } from "@/lib/captureFilter";
import {
  hasBookmarksApi,
  hasDownloadsApi,
  hasHistoryApi,
  registerWebNavigationListeners,
} from "@/lib/browserCapabilities";
import { scrapeSourceId } from "@/lib/scrapeIdentity";
import { removeLegacyScrapeSettings } from "@/lib/scrapeSettings";
import { isValidBookmarkEvent } from "@/lib/captureValidation";
import { buildHighlightActivity } from "@/lib/highlight";
import { createRetryGate, isTransientFailure } from "@/lib/retryGate";
import {
  clearRegistrationRefusal,
  isRegistrationRefused,
  isRegistrationRefusal,
  recordRegistrationRefusal,
} from "@/lib/deviceRegistrationRefusal";
import {
  finishIngest,
  sendBrowserCaptures,
  type BrowserActivity,
  browserBrand,
  browserBrandLabel,
  rememberBrowserBrand,
} from "@/services/browserActivity";
import {
  getAccessToken,
  attachAuthorizeTabId,
  CALLBACK_PAGE_OWNERSHIP_MS,
  finishOidcCallback,
  finishStoredCallback,
  isOidcCallbackUrl,
  loadTokens,
  recordAuthFailure,
  signIn,
  signOut,
  type PreparedAuthorize,
} from "@/services/oidcAuth";
import { portalOidcConfig } from "@/services/portalConfig";
import {
  decideDiscovery,
  fetchPortalApps,
  memoryAppsFrom,
  NO_MEMORY_HINT,
} from "@/services/portalApps";
import { createMemoryConnection } from "@/services/memoryConnection";
import { selfHostedFor } from "@/services/selfHostedMemory";
import bowser from "bowser";
import type { ScrapeResult } from "@/scrape/types";
import {
  captureException,
  flushTelemetry,
  initTelemetry,
} from "@/lib/telemetry";
import { BUILD_TELEMETRY_ENV } from "@/lib/telemetry/buildEnv";

const SLICE_SIZE = 100;
const BOOKMARK_SYNC_KEY = "lastBookmarkSync";
const DOWNLOAD_SYNC_KEY = "lastDownloadSync";
const AUTO_SYNC_TIME_RANGE = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds

// Alarm names (chrome.alarms survives MV3 service-worker suspension)
const AUTH_CHECK_ALARM = "ci-auth-check";
const AUTO_SYNC_ALARM = "ci-auto-sync";
const LAST_SEEN_ALARM = "ci-last-seen";
const AUTO_SYNC_ALARM_TIME_RANGE = 24 * 60 * 60 * 1000; // sync the last 24h

/**
 * Report a background failure to Sentry, then push it out.
 *
 * `scope` is a fixed string chosen here in the source — never a URL, a page
 * title, a hostname, a scrape profile or a captured record. An error from the
 * scrape lane says "scrape-upload", not which site, because "this user visits
 * robinhood.com" is exactly the kind of fact this extension must not emit.
 *
 * The flush is awaited because an MV3 service worker is killed ~30s after its
 * last event and Sentry's transport is asynchronous: without holding the worker
 * open across the in-flight request, the event that explains a shutdown-time bug
 * is the one most likely to be lost. Bounded, and a no-op when reporting is off.
 *
 * A server outage (502 to 504 or 520 to 539, or no answer at all) is not a bug,
 * so it is logged and not sent. Nor is a capture that finds no device: the
 * failed or refused registration behind it is reported where it happened.
 */
async function reportError(error: unknown, scope: string): Promise<void> {
  if (isTransientFailure(error)) {
    console.warn(`Transient failure in ${scope}, not reported:`, error);

    return;
  }

  if (
    error instanceof Error &&
    error.message.startsWith("No device_id found")
  ) {
    console.warn(`No device yet in ${scope}, not reported:`, error);

    return;
  }

  captureException(error, { scope });
  await flushTelemetry();
}

// Device last_seen heartbeat, driven by the LAST_SEEN_ALARM
async function runLastSeenUpdate() {
  const { deviceId } = store.getState().ciState;
  if (deviceId) {
    await updateDeviceLastSeen(deviceId);
  }
}

// Periodic auto-sync, driven by the AUTO_SYNC_ALARM
async function runAutoSync() {
  try {
    // Deliver queued live captures even with auto-sync off. On Safari there is
    // no manual "Sync history" button (no history API), so without this the
    // alarm-independent queue — including visits recorded before a Memory
    // server was chosen — never drained. No-op when the queue is empty.
    await retryQueuedCaptures();

    const state = store.getState().ciState;

    if (state.autoSyncEnabled && !state.historySyncInProgress) {
      const token = await resolveServerToken();

      if (token) {
        // triggerManualSync drains the retry queue itself before syncing.
        await triggerManualSync({
          timeRange: AUTO_SYNC_ALARM_TIME_RANGE,
        });
      }
    }
  } catch (error) {
    console.error("Auto-sync error:", error);
    await reportError(error, "auto-sync");
  }
}

// Re-send live captures whose upload failed. Bounded and self-trimming; see
// @/lib/captureQueue for the retention policy.
async function retryQueuedCaptures(): Promise<void> {
  // Without a serverURL, postBrowserCaptures resolves without sending, which
  // the drain would read as "delivered" and delete the queue. Hold the queue
  // until a Memory server is actually configured.
  if (!store.getState().ciState.serverURL) {
    return;
  }

  try {
    const result = await drainCaptureQueue((activities) =>
      postBrowserCaptures(activities),
    );

    if (result.sent > 0) {
      console.log(`Re-sent ${result.sent} queued capture(s)`);
      // Drained captures need the same index sweep as any live capture —
      // with auto-sync off nothing else asks CI-Server to index them.
      requestIngestFinish();
    }
  } catch (error) {
    console.error("Capture retry failed:", error);
    await reportError(error, "capture-retry");
  }
}

// ---- Unified identity + capture transport (Phase 3) ----

// The portal OIDC client config, derived from the configured Portal URL (or
// a legacy explicit portalIssuer override). See services/portalConfig.
/**
 * Older Brave builds hide from both the UA string and the Client Hints brands
 * list; the one thing they expose is `navigator.brave.isBrave()`, which is
 * async. Probe once at worker start and remember the answer so the
 * synchronous browserBrand() can report it.
 */
void (async () => {
  try {
    const brave = (
      navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } }
    ).brave;
    if (brave?.isBrave && (await brave.isBrave())) {
      rememberBrowserBrand("brave");
    }
  } catch {
    // Not Brave, or no such API.
  }
})();

function oidcConfig() {
  const { portalUrl, portalIssuer, serverURL } = store.getState().ciState;

  return {
    ...portalOidcConfig({ portalUrl, portalIssuer }),
    memoryUrl: serverURL || undefined,
  };
}

// Resolves once the persisted settings are in the store. Anything that picks a
// credential or drops a Memory choice waits for it, or it would judge by the
// defaults.
let settingsReady: Promise<unknown> = Promise.resolve();

// Which credential goes to the Memory in use, and self-hosted connections.
const memoryConnection = createMemoryConnection({
  getState: () => store.getState().ciState,
  update: (patch) => {
    store.dispatch(setState(patch));
    store.dispatch(saveUserSettings());
  },
  config: oidcConfig,
  keyName: () => `Companion browser extension · ${getDeviceInfo().device_name}`,
});

// Ask the Portal where the user's Memory (ci-memory) app runs and auto-set
// serverURL from it. Never throws and never fails a sign-in: on any miss it
// leaves serverURL alone and, when none is configured, surfaces a hint in the
// popup instead. A manually-set serverURL (serverURLSource "manual") is never
// overwritten. When Memory runs on several devices and there is no valid
// choice yet, the candidates go to memoryAppChoices and the popup asks the
// user which to use. A self-hosted Memory is only ever offered there: see
// decideDiscovery.
//
// `force` (popup "Check again" / Settings "Find my Memory") re-asks the Portal
// on the user's behalf: every candidate goes to memoryAppChoices — even a
// single one, and even when a serverURL is already configured — so the user
// can confirm or switch. serverURL itself is still only changed by an explicit
// pick (chooseMemory saves it as manual).
async function discoverMemoryServer(
  options: { force?: boolean } = {},
): Promise<void> {
  const { force = false } = options;

  try {
    const accessToken = await getAccessToken(oidcConfig());
    if (!accessToken) {
      return;
    }

    const { portalUrl, serverURL, serverURLSource, memoryConnectError } =
      store.getState().ciState;
    // Asking again starts over; otherwise a refused pick keeps the list up so
    // the popup can say why.
    const keepList = !force && !!memoryConnectError;
    if (force) {
      store.dispatch(setState({ memoryConnectError: null }));
    }

    const result = await fetchPortalApps(portalUrl, accessToken);

    if (result.status === "ok") {
      const decision = decideDiscovery(memoryAppsFrom(result.apps, portalUrl), {
        serverURL,
        serverURLSource,
        force,
      });

      switch (decision.action) {
        case "none":
          store.dispatch(
            setState({
              memoryAppChoices: null,
              // Forced checks always report back; the passive path stays quiet
              // when a server is already configured.
              discoveryHint: serverURL && !force ? null : NO_MEMORY_HINT,
            }),
          );

          return;

        case "keep-manual":
          if (!keepList) {
            store.dispatch(setState({ memoryAppChoices: null }));
          }

          return;

        case "keep-auto":
          store.dispatch(
            setState(
              keepList
                ? { discoveryHint: null }
                : { memoryAppChoices: null, discoveryHint: null },
            ),
          );

          return;

        case "adopt":
          console.log(
            "[CI] Memory server discovered via portal:",
            decision.app.url,
          );
          store.dispatch(
            setState({
              serverURL: decision.app.url,
              serverURLSource: "auto",
              selfHostedMemory: null,
              memoryAppChoices: null,
              discoveryHint: null,
            }),
          );
          store.dispatch(saveUserSettings());

          return;

        case "offer":
          // Several devices run Memory and none is configured (or the old auto
          // choice vanished), only self-hosted ones exist, or the user asked.
          console.log(
            "[CI] Asking the user which Memory:",
            decision.apps.map(
              (app) => `${app.url} (${app.deviceName ?? "unknown"})`,
            ),
          );
          store.dispatch(
            setState({
              memoryAppChoices: decision.apps,
              discoveryHint: null,
            }),
          );

          return;
      }
    }

    // unsupported / unauthorized / error: keep whatever is configured; hint
    // when nothing is, or when the user explicitly asked for a re-check.
    if (!serverURL || force) {
      store.dispatch(
        setState({
          discoveryHint:
            result.status === "unsupported"
              ? "Portal can't discover Memory."
              : "Couldn't find Memory.",
        }),
      );
    }
  } catch (error) {
    console.error("Memory server discovery failed:", error);
    await reportError(error, "memory-discovery");
  }
}

// Resolve the Bearer for CI-Server at `serverURL` (default: the one in use):
// the portal OIDC **id_token** — the JWKS-signed JWT CI-Server's `/api/v1/*`
// routes validate. The opaque OAuth access_token is NOT usable here (CI-Server's
// jwtVerify rejects it; this was the Phase 3 blocker fixed by getIdToken in
// #51). Falls back to a legacy CI-Server token still mirrored in Redux during
// the migration. A self-hosted Memory gets its capture key, or an id_token
// addressed to it, and nothing else ever gets either (memoryConnection).
// Returns null when there is no usable credential.
async function resolveServerToken(serverURL?: string): Promise<string | null> {
  await settingsReady;

  return memoryConnection.serverToken(
    serverURL ?? store.getState().ciState.serverURL,
  );
}

// Central capture transport: every browser-activity write goes through here to
// CI-Server's TYPED bulk routes — `/api/v1/browser-activity`, and
// `/api/v1/contents` for saved bookmarks (see @/services/browserActivity for the
// kind→destination table this follows and why the unified `/api/v1/events` path
// could not produce browser_activity rows). No-ops without a server URL or
// batch; throws on a missing token or non-2xx so callers keep their
// retry/logging.
// Historical sync passes observedAt=now so import time is recorded separately
// from the Chrome visit / bookmark / download time. The browser-activity table
// has no observed_at column, so it rides in `properties` rather than being lost.
async function postBrowserCaptures(
  activities: BrowserActivity[],
  opts?: { observedAt?: string },
): Promise<{ acceptedIndices: number[]; rejectedIndices: number[] }> {
  if (activities.length === 0) {
    return { acceptedIndices: [], rejectedIndices: [] };
  }

  const { serverURL } = store.getState().ciState;
  if (!serverURL) {
    throw new Error("No Memory server configured for capture upload");
  }

  const allowed = applyIgnoreList(activities);
  if (allowed.length === 0) {
    return {
      acceptedIndices: activities.map((_, index) => index),
      rejectedIndices: [],
    };
  }

  const allowedSet = new Set(allowed);
  const originalIndices = activities.flatMap((activity, index) =>
    allowedSet.has(activity) ? [index] : [],
  );

  const token = await resolveServerToken(serverURL);
  if (!token) {
    throw new Error("No access token available for capture upload");
  }

  const observedAt = opts?.observedAt;
  const batch = observedAt
    ? allowed.map((a) =>
        a.observed_at ? a : { ...a, observed_at: observedAt },
      )
    : allowed;

  // Credential resolution and fallback can both outlive a settings change.
  // Retry under the current rules so the receipt still refers to the same batch.
  const upload = (credential: string) => {
    if (
      store.getState().ciState.serverURL !== serverURL ||
      applyIgnoreList(allowed).length !== allowed.length
    ) {
      throw new Error(
        "Memory or capture exclusions changed during authentication",
      );
    }

    return sendBrowserCaptures(serverURL, credential, batch);
  };

  try {
    const result = await upload(token).catch(async (error: unknown) => {
      // An older Hub gateway refuses ML-DSA-65 tokens: retry once with an
      // Ed25519 one. A refusal of that retry is not retried.
      const retryToken =
        error instanceof Error && /HTTP 401\b/.test(error.message)
          ? await memoryConnection.fallBackToEd25519(serverURL, token)
          : null;
      if (!retryToken) {
        throw error;
      }

      return upload(retryToken);
    });
    const rejectedIndices = result.rejectedIndices.map(
      (index) => originalIndices[index],
    );
    const rejectedSet = new Set(rejectedIndices);

    if (rejectedIndices.length > 0) {
      console.warn(
        `Memory rejected ${rejectedIndices.length} of ${activities.length} browser capture(s); rejected captures remain pending.`,
      );
    }

    return {
      acceptedIndices: activities.flatMap((_, index) =>
        rejectedSet.has(index) ? [] : [index],
      ),
      rejectedIndices,
    };
  } catch (error) {
    // A revoked capture key: stop using it. The caller queues the batch.
    if (error instanceof Error && /HTTP 401\b/.test(error.message)) {
      await memoryConnection.noteRejected(serverURL, token);
    }

    throw error;
  }
}

// Apply the ignore list to an outgoing batch. See @/lib/captureFilter for why
// this is enforced at the transport rather than in each capture path.
function applyIgnoreList(activities: BrowserActivity[]): BrowserActivity[] {
  const { siteBlacklist = [], pageBlacklist = [] } = store.getState().ciState;
  const allowed = dropIgnoredCaptures(activities, siteBlacklist, pageBlacklist);

  if (allowed.length !== activities.length) {
    console.log(
      `[CI] Skipped ${activities.length - allowed.length} capture(s) on ignored sites/pages`,
    );
  }

  return allowed;
}

/**
 * Upload a live capture, queueing it for retry if the upload fails.
 *
 * Live captures — a recorded visit, a saved highlight, a scrape, a bookmark or
 * download as it happens — are one-shot: unlike the sync engines, nothing
 * re-derives them later, so a dropped POST is lost data. Every live capture
 * path goes through here rather than calling postBrowserCaptures directly.
 */
async function postLiveCapture(activities: BrowserActivity[]): Promise<void> {
  // Persist before the network request: an MV3 worker can stop without running
  // the catch block that used to enqueue failed one-shot captures.
  // Bookmarks, highlights and downloads can arrive before settings hydrate.
  // Do not persist excluded content while offline or awaiting sign-in.
  await settingsReady;
  await enqueueCaptures(applyIgnoreList(activities));
  if (!store.getState().ciState.serverURL) {
    return;
  }

  const result = await drainCaptureQueue((queued) =>
    postBrowserCaptures(queued),
  );
  if (result.sent > 0) {
    requestIngestFinish();
  }
}

/**
 * Ask CI-Server to index what was just uploaded (see finishIngest for why this
 * is required at all), debounced so a burst of live captures triggers one sweep
 * rather than one per record.
 *
 * A pending debounce is lost if MV3 suspends the worker first; that only delays
 * indexing to the next auto-sync tick, which finishes unconditionally.
 */
let ingestFinishTimer: ReturnType<typeof setTimeout> | null = null;
const INGEST_FINISH_DEBOUNCE_MS = 30_000;

function requestIngestFinish(): void {
  if (ingestFinishTimer) {
    return;
  }

  ingestFinishTimer = setTimeout(() => {
    ingestFinishTimer = null;
    flushIngestFinish();
  }, INGEST_FINISH_DEBOUNCE_MS);
}

// Index immediately — used at the end of a sync run, where the batch is already
// complete and there is nothing to debounce against.
async function flushIngestFinish(): Promise<void> {
  const { serverURL } = store.getState().ciState;
  if (!serverURL) {
    return;
  }

  const token = await resolveServerToken(serverURL);
  if (!token) {
    return;
  }

  await finishIngest(serverURL, token);
}

/**
 * Chrome/Firefox history, bookmark, and download times → ISO instant.
 * Returns null when the browser did not provide a usable timestamp so callers
 * can skip the item instead of inventing "now" (which made historical sync
 * land on the sync day in Memory).
 */
function chromeTimeToISO(
  timestamp: number | string | undefined | null,
): string | null {
  if (timestamp === undefined || timestamp === null) {
    return null;
  }

  const time =
    typeof timestamp === "string" ? new Date(timestamp).getTime() : timestamp;

  if (!Number.isFinite(time) || time <= 0 || Number.isNaN(time)) {
    return null;
  }

  return new Date(time).toISOString();
}

// Keys for tracking synced items
const SYNCED_BOOKMARKS_KEY = "syncedBookmarks";
const SYNCED_DOWNLOADS_KEY = "syncedDownloads";
const SYNCED_HISTORY_KEY = "syncedHistory";

// Concurrent callers share one attempt; transient failures back off.
const deviceSetup = createRetryGate(registerDeviceOrFallBack);

// An older Hub gateway refuses ML-DSA-65 tokens: after a 401 on one, register
// once more with an Ed25519 token. That retry is not retried. (A wrapper, not
// registerDevice calling itself: with that, `wxt prepare` loads axios when it
// imports this file, and fails.)
async function registerDeviceOrFallBack(): Promise<string> {
  const token = await resolveServerToken();
  try {
    return await registerDevice();
  } catch (error) {
    const { serverURL } = store.getState().ciState;
    if (
      !token ||
      !serverURL ||
      !(error instanceof Error && /\(HTTP 401\)/.test(error.message)) ||
      !(await memoryConnection.fallBackToEd25519(serverURL, token))
    ) {
      throw error;
    }

    return registerDevice();
  }
}

// Helper function to validate URLs
function isValidUrl(url: string): boolean {
  try {
    const urlObj = new URL(url);

    // Filter out invalid URLs
    return !(
      urlObj.protocol === "chrome:" ||
      urlObj.protocol === "chrome-extension:" ||
      urlObj.protocol === "moz-extension:" ||
      urlObj.protocol === "about:" ||
      urlObj.protocol === "file:" ||
      urlObj.protocol === "data:" ||
      urlObj.protocol === "javascript:" ||
      urlObj.protocol === "blob:" ||
      url.startsWith("chrome://") ||
      url.startsWith("chrome-extension://") ||
      url.startsWith("moz-extension://") ||
      url.startsWith("about:") ||
      url.startsWith("file://") ||
      url.startsWith("data:") ||
      url.startsWith("javascript:") ||
      url.startsWith("blob:")
    );
  } catch {
    return false;
  }
}

const recordHit = async function (e: any) {
  // Don't make API calls if the user has no usable session
  if (!(await resolveServerToken())) {
    return;
  }

  if (e.frameId !== 0) {
    return;
  }

  // Snapshot state before the dispatch below so state.lastUrl still holds the
  // previously recorded page
  const state = store.getState().ciState;

  // The History switch governs live capture too, not just the backfill. It
  // previously gated only syncHistory, so turning History off left this
  // listener recording every page the user visited — the opposite of what the
  // popup and the docs say the switch does.
  if (!state.historySyncEnabled) {
    return;
  }

  // Read the tab the navigation actually happened in. Querying for the *active*
  // tab instead attributed a background-tab navigation to whatever the user
  // happened to be looking at, recording the wrong URL under the wrong page.
  const navigatedUrl = await resolveNavigatedUrl(e);

  if (!navigatedUrl) {
    return;
  }

  const parsed = parseUrl(navigatedUrl);
  if (!parsed) {
    return;
  }

  store.dispatch(setState({ domain: parsed.hostname, url: navigatedUrl }));

  // Check the URL being recorded against the blacklist — `state` was
  // snapshotted before the dispatch above, so state.url still holds the
  // previous page and must not be used here
  const isBlacklisted = isUrlBlacklisted(
    navigatedUrl,
    state.siteBlacklist,
    state.pageBlacklist,
  );

  if (!isBlacklisted && state.lastUrl !== navigatedUrl) {
    store.dispatch(setState({ lastUrl: navigatedUrl }));

    store.dispatch(saveUserSettings());

    let deviceId: string;

    try {
      deviceId = await getDeviceId();
    } catch (error) {
      console.warn("Visit not recorded, no device registered yet:", error);

      return;
    }

    // The browser's own visit instant, not "now": the History-file importer
    // and a Takeout export both carry Chrome's visitTime, and the server dedups
    // on it (see browserActivity.ts). onCompleted fires after the page loaded,
    // seconds after the visit was committed, so stamping Date.now() here made
    // every live capture a row of its own — and one the extension's own history
    // sync then uploaded again under the real time.
    const observedAt = Date.now();
    const visitTime =
      (await nativeVisitTime(navigatedUrl, observedAt)) ?? observedAt;
    const newActivity = await convertToBrowserActivity(
      navigatedUrl,
      visitTime,
      deviceId,
    );

    try {
      await postLiveCapture([newActivity]);

      // Same key shape syncHistory checks (`${url}_${visitTime}`), so the
      // backfill recognizes this visit as already delivered.
      const historyId = `${navigatedUrl}_${visitTime}`;
      await addSyncedItem(SYNCED_HISTORY_KEY, historyId);
    } catch (err) {
      console.error("Error posting event:", err);
    }
  }
};

/**
 * The URL of the tab a webNavigation event fired in. Prefers the event's own
 * url/tabId; falls back to the active tab only when the event carries neither,
 * which is the pre-existing behaviour for synthetic callers.
 */
async function resolveNavigatedUrl(e: any): Promise<string | null> {
  if (typeof e?.url === "string" && e.url) {
    return e.url;
  }

  try {
    if (typeof e?.tabId === "number" && e.tabId >= 0) {
      const tab = await browser.tabs.get(e.tabId);

      return tab?.url ?? null;
    }
  } catch {
    // Tab closed between the navigation and this read — nothing to record.
    return null;
  }

  const tabInfo = await browser.tabs.query({
    active: true,
    currentWindow: true,
  });

  return tabInfo[0]?.url ?? null;
}

/**
 * Device routes built the URL by raw concatenation while the capture lane
 * normalizes (see services/browserActivity) — and portal-discovered URLs are
 * stored unnormalized, so a discovered `https://host/` yielded `//api/devices`.
 */
function deviceEndpoint(serverURL: string, path = ""): string {
  return `${serverURL.replace(/\/+$/, "")}/api/devices${path}`;
}

async function getDeviceId(): Promise<string> {
  const storage = await browser.storage.local.get("deviceId");
  if (storage.deviceId) {
    return storage.deviceId as string;
  }

  const registration = deviceSetup.pending();
  if (registration) {
    const deviceId = await registration.catch(() => null);
    if (deviceId) {
      return deviceId;
    }
  }

  throw new Error(
    "No device_id found. Please wait for device setup to complete.",
  );
}

// Heartbeat so CI-Server can show device freshness; failures are non-critical
async function updateDeviceLastSeen(deviceId: string): Promise<void> {
  try {
    const { serverURL } = store.getState().ciState;
    const token = await resolveServerToken(serverURL);

    if (!token || !serverURL) {
      return;
    }

    await axios.patch(
      deviceEndpoint(serverURL, `/${deviceId}/last-seen`),
      {},
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        timeout: 5000, // 5 second timeout
      },
    );
  } catch (error: any) {
    console.debug(
      "Failed to update device last_seen:",
      error?.response?.data || error?.message,
    );
  }
}

async function fetchDeviceFromServer(): Promise<string | null> {
  try {
    const { serverURL } = store.getState().ciState;
    const token = await resolveServerToken(serverURL);

    if (!token) {
      return null;
    }

    const response = await axios.get(deviceEndpoint(serverURL), {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      timeout: 10000, // 10 second timeout
    });

    const devices = response.data;

    // First, try to match by device_id (primary key) if we have one stored
    const storage = await browser.storage.local.get("deviceId");
    if (storage.deviceId) {
      const matchingDevice = devices.find(
        (d: any) => d.device_id === storage.deviceId,
      );
      if (matchingDevice) {
        // Update stored device info in case server has newer data
        await browser.storage.local.set({
          deviceId: matchingDevice.device_id,
          deviceName: matchingDevice.device_name,
          deviceType: matchingDevice.device_type,
          devicePlatform: matchingDevice.platform,
        });
        store.dispatch(
          setState({
            deviceId: matchingDevice.device_id,
            deviceName: matchingDevice.device_name,
            deviceType: matchingDevice.device_type,
            devicePlatform: matchingDevice.platform,
          }),
        );

        return storage.deviceId as string;
      }
    }

    // Fallback: match by the characteristics CI-Server's ensureDeviceExists
    // assigns to browser devices, then by name/model for disambiguation
    const deviceInfo = getDeviceInfo();
    const matchingDevice = devices.find(
      (d: any) =>
        d.device_type === "browser" &&
        d.platform === "web" &&
        (d.device_name === deviceInfo.device_name ||
          (deviceInfo.model && d.model === deviceInfo.model)),
    );

    if (matchingDevice) {
      await browser.storage.local.set({
        deviceId: matchingDevice.device_id,
        deviceName: matchingDevice.device_name,
        deviceType: matchingDevice.device_type,
        devicePlatform: matchingDevice.platform,
      });
      store.dispatch(
        setState({
          deviceId: matchingDevice.device_id,
          deviceName: matchingDevice.device_name,
          deviceType: matchingDevice.device_type,
          devicePlatform: matchingDevice.platform,
        }),
      );

      return matchingDevice.device_id;
    }

    return null;
  } catch (error: any) {
    console.error(
      "Failed to fetch devices from server:",
      error?.response?.data || error?.message,
    );

    return null;
  }
}

async function createDeviceOnServer(): Promise<string> {
  const { serverURL } = store.getState().ciState;
  const token = await resolveServerToken(serverURL);

  if (!token) {
    throw new Error("Cannot create device: No access token available");
  }

  const deviceInfo = getDeviceInfo();

  try {
    const response = await axios.post(deviceEndpoint(serverURL), deviceInfo, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      timeout: 10000, // 10 second timeout
    });

    // Handle both single device and array response (server supports both)
    const deviceData = Array.isArray(response.data)
      ? response.data[0]
      : response.data;
    const deviceId = deviceData?.device_id;

    // A 2xx that carries no device_id is not success. An auth proxy in front of
    // the Memory answers an unauthenticated API call with its login PAGE — a
    // 200 full of HTML — and storing `undefined` from it left the popup
    // registering forever with nothing thrown and nothing logged.
    if (typeof deviceId !== "string" || !deviceId) {
      const shape =
        typeof response.data === "string"
          ? "an HTML/text page (an auth proxy or login redirect, most likely)"
          : `no device_id (${JSON.stringify(response.data).slice(0, 120)})`;

      throw new Error(`registration returned ${shape}`);
    }

    const deviceName = deviceData.device_name;
    const deviceType = deviceData.device_type;
    const devicePlatform = deviceData.platform;

    await browser.storage.local.set({
      deviceId,
      deviceName,
      deviceType,
      devicePlatform,
    });
    store.dispatch(
      setState({
        deviceId,
        deviceName,
        deviceType,
        devicePlatform,
      }),
    );

    return deviceId;
  } catch (error: any) {
    const errorMessage =
      error?.response?.data?.message ||
      error?.response?.data?.error ||
      error?.message ||
      "Unknown error occurred";
    // Keep the status: registration failures are diagnosed by it (401 is a
    // rejected portal token — a server that predates portal auth, or an
    // issuer/JWKS mismatch — while a network error is an unreachable Memory).
    const status = error?.response?.status;

    throw new Error(
      status
        ? `Failed to create device (HTTP ${status}): ${errorMessage}`
        : `Failed to create device: ${errorMessage}`,
    );
  }
}

async function registerDevice(): Promise<string> {
  let token: string | null = null;

  try {
    token = await resolveServerToken();

    if (!token) {
      throw new Error("No access token available. Please log in first.");
    }

    const existingDeviceId = await fetchDeviceFromServer();

    if (existingDeviceId) {
      await clearRegistrationRefusal();

      return existingDeviceId;
    }

    const deviceId = await createDeviceOnServer();
    await clearRegistrationRefusal();

    return deviceId;
  } catch (error: any) {
    const errorMessage =
      error?.message || error?.toString() || "Unknown error occurred";
    const { serverURL } = store.getState().ciState;

    if (token && serverURL && isRegistrationRefusal(errorMessage)) {
      await recordRegistrationRefusal(serverURL, token);
    }

    if (token && serverURL && /\(HTTP 401\)/.test(errorMessage)) {
      await memoryConnection.noteRejected(serverURL, token);
    }

    throw new Error(errorMessage);
  }
}

function setupDevice(options?: { force?: boolean }): Promise<string> {
  return deviceSetup.run(options);
}

function getDeviceInfo() {
  const browser_info = bowser.getParser(navigator.userAgent);
  const osName = browser_info.getOSName() || "unknown";
  // The brand, not the UA parser's answer: Brave masquerades as Chrome in the
  // UA string and registered every Brave install as "Chrome on <OS>".
  const browserName =
    browserBrandLabel(browserBrand()) ||
    browser_info.getBrowserName() ||
    "Chrome";
  const browserVersion = browser_info.getBrowserVersion() || "unknown";
  const osVersion = browser_info.getOSVersion() || undefined;

  // Device name includes browser and OS for better identification
  const device_name = `${browserName} on ${osName}`;

  // Model includes OS version if available
  const model = osVersion ? `${osName} ${osVersion}` : osName;

  // Manufacturer derived from OS
  let manufacturer: string | undefined = undefined;
  if (
    osName.toLowerCase().includes("mac") ||
    osName.toLowerCase().includes("ios")
  ) {
    manufacturer = "Apple";
  } else if (osName.toLowerCase().includes("windows")) {
    manufacturer = "Microsoft";
  } else if (osName.toLowerCase().includes("android")) {
    manufacturer = "Google";
  } else if (osName.toLowerCase().includes("linux")) {
    manufacturer = "Linux Foundation";
  }

  return {
    device_name: device_name,
    device_type: "browser", // Must be 'browser' to match server's ensureDeviceExists
    platform: "web", // Must be 'web' to match server's ensureDeviceExists
    model: model,
    manufacturer: manufacturer,
    os_version: osVersion,
    app_version: browserVersion,
  };
}

/**
 * How far back a live navigation may look for the history visit it belongs
 * to. The visit is committed before onCompleted fires; a slow page can put
 * minutes between the two, a history entry older than this is a previous
 * visit to the same page.
 */
const LIVE_VISIT_MAX_AGE_MS = 5 * 60 * 1000;

/** Clock skew tolerance between the history backend and Date.now(). */
const LIVE_VISIT_FUTURE_SLACK_MS = 2000;

/**
 * The browser's recorded visit instant for a navigation observed at
 * `observedAt`: the newest `history.getVisits` entry for the URL that is not
 * in the future and not older than LIVE_VISIT_MAX_AGE_MS. Undefined when
 * history is unavailable (no permission, incognito, a page the browser does
 * not record) — the caller falls back to the observation time, which is
 * honest but will not converge with an import.
 */
async function nativeVisitTime(
  url: string,
  observedAt: number,
): Promise<number | undefined> {
  try {
    const visits = await browser.history.getVisits({ url });
    let newest: number | undefined;
    for (const visit of visits) {
      const at = visit.visitTime;
      if (typeof at !== "number" || !Number.isFinite(at)) {
        continue;
      }

      if (at > observedAt + LIVE_VISIT_FUTURE_SLACK_MS) {
        continue;
      }

      if (newest === undefined || at > newest) {
        newest = at;
      }
    }

    if (newest !== undefined && observedAt - newest <= LIVE_VISIT_MAX_AGE_MS) {
      return newest;
    }
  } catch {
    // No history access; fall through.
  }

  return undefined;
}

async function convertToBrowserActivity(
  url: string,
  visitTime: number,
  deviceId: string,
): Promise<BrowserActivity> {
  // Skip invalid URLs
  if (!isValidUrl(url)) {
    throw new Error(`Invalid URL: ${url}`);
  }

  let title: string | undefined = undefined;
  let description: string | undefined = undefined;
  let duration_seconds: number | undefined = undefined;
  let scroll_depth: number | undefined = undefined;

  try {
    const historyItems = await browser.history.search({
      text: url,
      startTime: visitTime - 1000,
      endTime: visitTime + 1000,
      maxResults: 1,
    });

    if (historyItems.length > 0 && historyItems[0].title) {
      title = historyItems[0].title;

      try {
        const visits = await browser.history.getVisits({ url: url });
        if (visits.length > 0) {
          const closestVisit = visits.reduce((closest, visit) => {
            const currentDiff = Math.abs(visit.visitTime! - visitTime);
            const closestDiff = Math.abs(closest.visitTime! - visitTime);

            return currentDiff < closestDiff ? visit : closest;
          });

          if (closestVisit.visitTime && closestVisit.transition) {
            const nextVisit = visits.find(
              (v) => v.visitTime! > closestVisit.visitTime!,
            );
            // No next visit yet means this is (so far) the most recent visit
            // to this URL -- leave duration_seconds unset like title/
            // description/scroll_depth do elsewhere in this function when the
            // underlying signal is unknown, rather than fabricating a value a
            // later re-sync could never correct (browser_activity has no
            // self-healing refresh columns).
            if (nextVisit && nextVisit.visitTime) {
              duration_seconds = Math.round(
                (nextVisit.visitTime - closestVisit.visitTime) / 1000,
              );
            }
          }
        }
      } catch {
        // Continue without duration
      }
    } else {
      try {
        const tabs = await browser.tabs.query({ url: url });
        if (tabs.length > 0 && tabs[0].title) {
          title = tabs[0].title;
        }
      } catch {
        // Continue without title
      }
    }
  } catch {
    // Continue without title
  }

  try {
    const tabs = await browser.tabs.query({ url: url });
    if (tabs.length > 0) {
      try {
        const results = await browser.tabs.sendMessage(tabs[0].id!, {
          action: "getMetaDescription",
        });
        if (results && results.description) {
          description = results.description;
        }
      } catch {
        // Continue without description
      }

      try {
        const scrollResults = await browser.tabs.sendMessage(tabs[0].id!, {
          action: "getScrollDepth",
        });
        if (scrollResults && scrollResults.scrollDepth !== undefined) {
          scroll_depth = scrollResults.scrollDepth;
        }
      } catch {
        // Continue without scroll depth
      }
    }
  } catch {
    // Continue without description or scroll depth
  }

  const time = chromeTimeToISO(visitTime);
  if (!time) {
    throw new Error(`Missing visit timestamp for URL: ${url}`);
  }

  return {
    time,
    device_id: deviceId,
    url: url,
    title: title,
    action_type: "visit" as const,
    properties: {
      description: description,
    },
    duration_seconds: duration_seconds,
    scroll_depth_percent: scroll_depth,
    is_incognito: false,
    contains_sensitive: false,
  };
}

// Main sync function that coordinates all sync types based on toggles
async function triggerManualSync(options: { timeRange?: number } = {}) {
  const state = store.getState().ciState;
  const { historySyncEnabled, bookmarkSyncEnabled, downloadSyncEnabled } =
    state;

  // Don't sync if user is not authenticated
  if (!(await resolveServerToken())) {
    store.dispatch(
      setState({
        historySyncInProgress: false,
        historySyncStatus: "Please log in to sync data.",
      }),
    );

    return;
  }

  // Flush anything a live capture failed to deliver, BEFORE the sync-type
  // checks below. Highlights and scrapes queue independently of the History /
  // Bookmarks / Downloads switches, so a user with all three off can still have
  // a backlog — draining only after that early return would strand it forever.
  // (This also has to run outside the auto-sync path: auto-sync is off by
  // default, so draining only there meant most users never retried anything.)
  await retryQueuedCaptures();

  // Check if any sync is enabled
  if (!historySyncEnabled && !bookmarkSyncEnabled && !downloadSyncEnabled) {
    store.dispatch(
      setState({
        historySyncInProgress: false,
        historySyncStatus:
          "No sync types enabled. Please enable at least one sync option.",
      }),
    );

    return;
  }

  // Set sync in progress
  store.dispatch(
    setState({
      historySyncInProgress: true,
      historySyncStatus: "Starting sync...",
      historySyncProgress: { phase: "starting" },
    }),
  );

  const successMessage = "Sync completed successfully";

  try {
    // Sync history if enabled
    if (historySyncEnabled) {
      console.log(
        "History sync is enabled, calling syncHistory with options:",
        options,
      );
      await syncHistory(options);
    } else {
      console.log("History sync is disabled, skipping");
    }

    // Sync bookmarks if enabled
    if (bookmarkSyncEnabled) {
      await syncBookmarks();
    }

    // Sync downloads if enabled
    if (downloadSyncEnabled) {
      await syncDownloads();
    }

    // Everything written above went to the bulk lanes, which do not index as
    // they write — without this the sync is invisible to search. See
    // finishIngest.
    await flushIngestFinish();

    // Final success message
    store.dispatch(
      setState({
        historySyncInProgress: false,
        historySyncStatus: successMessage,
        lastHistorySync: new Date().toISOString(),
      }),
    );

    store.dispatch(saveUserSettings());
  } catch (error) {
    console.error("Manual sync error:", error);
    const errorMessage = error instanceof Error ? error.message : String(error);

    store.dispatch(
      setState({
        historySyncInProgress: false,
        historySyncStatus: `Sync failed: ${errorMessage}`,
      }),
    );

    // Last, deliberately: reportError awaits a bounded flush, and the user's
    // "Sync failed" status must not wait on a telemetry round trip.
    await reportError(error, "manual-sync");
  }

  // Every sync run drains the retry queue — reflect the new depth immediately.
  void updateActionBadge();
}

// Individual sync functions
async function syncHistory(options: { timeRange?: number } = {}) {
  console.log("syncHistory called with options:", options);

  const state = store.getState().ciState;
  console.log("History sync state:", {
    historySyncEnabled: state.historySyncEnabled,
    historySyncInProgress: state.historySyncInProgress,
    hasAccessToken: !!state.accessToken,
  });

  // Note: Sync state is managed by the main triggerManualSync function
  // No need to check historySyncInProgress here as it's already set by the caller

  // Check authentication (portal OIDC session, refreshing if needed)
  const token = await resolveServerToken();

  console.log("Authentication check:", { hasToken: !!token });

  if (!token) {
    console.log("No usable session, stopping history sync");
    store.dispatch(
      setState({
        historySyncStatus: "Authentication required. Please log in again.",
      }),
    );

    return;
  }

  try {
    console.log("Getting device ID...");
    const deviceId = await getDeviceId();
    console.log("Device ID obtained:", deviceId);
  } catch (error) {
    console.log("Device ID error:", error);
    store.dispatch(
      setState({
        historySyncStatus:
          "Device setup failed due to SSL certificate issues. Please run Chrome with --ignore-certificate-errors flag.",
      }),
    );

    return;
  }

  const startTime = Date.now();
  const timeRange = options.timeRange || 7 * 24 * 60 * 60 * 1000; // Default to last 7 days
  const searchStartTime = Date.now() - timeRange;

  console.log("Time range calculation:", {
    timeRange: timeRange,
    timeRangeDays: timeRange / (24 * 60 * 60 * 1000),
    searchStartTime: searchStartTime,
    searchStartDate: new Date(searchStartTime).toISOString(),
    currentTime: Date.now(),
    currentDate: new Date().toISOString(),
  });

  // Safari accepts the `history` manifest permission but never implements the
  // API (https://developer.apple.com/forums/thread/711080), so a retroactive
  // sync is impossible there. Fail loudly with a persisted log — the silent
  // alternative looked like a sync that "just didn't work".
  if (!hasHistoryApi()) {
    const message =
      "This browser doesn't expose browsing history to extensions (Safari never does). New visits are captured live as you browse instead.";
    store.dispatch(
      setState({
        historySyncInProgress: false,
        historySyncStatus: message,
      }),
    );
    store.dispatch(
      addSyncHistoryLog({
        timestamp: new Date().toISOString(),
        timeRange: Math.floor(timeRange / (24 * 60 * 60 * 1000)),
        totalEntries: 0,
        processedEntries: 0,
        uploadedEntries: 0,
        status: "failed",
        error: message,
        duration: Date.now() - startTime,
      }),
    );
    store.dispatch(saveUserSettings());

    return;
  }

  // Declared out here so the finally below can see it on every path.
  let historySyncReEnabledAt: unknown;

  try {
    // Read before the first return, so a run that returns early still clears it.
    historySyncReEnabledAt = (
      await browser.storage.local.get("historySyncReEnabledAt")
    ).historySyncReEnabledAt;

    // Check if history sync is enabled
    if (!state.historySyncEnabled) {
      store.dispatch(
        setState({
          historySyncInProgress: false,
          historySyncStatus: "History sync is disabled",
        }),
      );

      return;
    }

    // Update status (sync in progress is already set by main function)
    store.dispatch(
      setState({
        historySyncStatus: "Starting history sync...",
      }),
    );

    store.dispatch(saveUserSettings());

    // Get all history (not just whitelisted domains/pages)
    store.dispatch(
      setState({
        historySyncStatus: "Searching browser history...",
        historySyncProgress: { phase: "searching" },
      }),
    );

    const allHistoryResults = await browser.history.search({
      text: "",
      startTime: searchStartTime,
      maxResults: 1000000,
    });

    console.log("History search results:", {
      totalResults: allHistoryResults.length,
      searchStartTime,
      timeRange: timeRange,
      firstResult: allHistoryResults[0],
      lastResult: allHistoryResults[allHistoryResults.length - 1],
      sampleResult: allHistoryResults[0]
        ? Object.keys(allHistoryResults[0])
        : [],
    });

    if (allHistoryResults.length === 0) {
      const duration = Date.now() - startTime;
      store.dispatch(
        setState({
          historySyncInProgress: false,
          historySyncStatus: "No history found for the selected time range.",
          lastHistorySync: new Date().toISOString(),
        }),
      );

      // Log the sync operation
      store.dispatch(
        addSyncHistoryLog({
          timestamp: new Date().toISOString(),
          timeRange: Math.floor(timeRange / (24 * 60 * 60 * 1000)), // Convert to days
          totalEntries: 0,
          processedEntries: 0,
          uploadedEntries: 0,
          status: "success",
          error: null,
          duration: duration,
        }),
      );

      store.dispatch(saveUserSettings());

      return;
    }

    store.dispatch(
      setState({
        historySyncStatus: `Processing ${allHistoryResults.length} history entries...`,
        historySyncProgress: {
          phase: "processing",
          total: allHistoryResults.length,
        },
      }),
    );

    // Expand each URL into per-visit rows via history.getVisits so Memory gets
    // the original visitTime, not lastVisitTime-only and never Date.now().
    const hydratedResults: Array<{ visitTime: number; url: string }> = [];
    let processed = 0;
    let blacklistedCount = 0;
    const { siteBlacklist = [], pageBlacklist = [] } = state;

    for (const item of allHistoryResults) {
      try {
        if (
          item.url &&
          isUrlBlacklisted(item.url, siteBlacklist, pageBlacklist)
        ) {
          blacklistedCount++;
          processed++;
          continue;
        }

        if (!item.url) {
          processed++;
          continue;
        }

        let addedForUrl = 0;
        try {
          const visits = await browser.history.getVisits({ url: item.url });
          for (const visit of visits) {
            if (
              typeof visit.visitTime === "number" &&
              visit.visitTime >= searchStartTime
            ) {
              hydratedResults.push({
                visitTime: visit.visitTime,
                url: item.url,
              });
              addedForUrl++;
            }
          }
        } catch (err) {
          console.log("getVisits failed, falling back to lastVisitTime:", err);
        }

        // Fallback only when getVisits is unavailable — still never invent "now".
        if (
          addedForUrl === 0 &&
          typeof item.lastVisitTime === "number" &&
          item.lastVisitTime >= searchStartTime
        ) {
          hydratedResults.push({
            visitTime: item.lastVisitTime,
            url: item.url,
          });
          addedForUrl++;
        }

        if (addedForUrl === 0) {
          console.log("No in-range visit times for history URL:", item.url);
        }

        processed++;
        if (processed % 100 === 0) {
          const statusMessage =
            blacklistedCount > 0
              ? `Processed ${processed}/${allHistoryResults.length} entries (${blacklistedCount} ignored)...`
              : `Processed ${processed}/${allHistoryResults.length} entries...`;
          store.dispatch(
            setState({
              historySyncStatus: statusMessage,
              historySyncProgress: {
                phase: "processing",
                current: processed,
                total: allHistoryResults.length,
                ignored: blacklistedCount,
              },
            }),
          );
        }
      } catch (err) {
        console.log("Error processing history item:", err);
      }
    }

    if (hydratedResults.length === 0) {
      const duration = Date.now() - startTime;
      const statusMessage =
        blacklistedCount > 0
          ? `No visits to sync (${blacklistedCount} ignored entries excluded).`
          : "No visits found for the selected time range.";
      store.dispatch(
        setState({
          historySyncInProgress: false,
          historySyncStatus: statusMessage,
          lastHistorySync: new Date().toISOString(),
        }),
      );

      // Log the sync operation
      store.dispatch(
        addSyncHistoryLog({
          timestamp: new Date().toISOString(),
          timeRange: Math.floor(timeRange / (24 * 60 * 60 * 1000)), // Convert to days
          totalEntries: allHistoryResults.length,
          processedEntries: processed,
          uploadedEntries: 0,
          status: "success",
          error: null,
          duration: duration,
        }),
      );

      store.dispatch(saveUserSettings());

      return;
    }

    // Filter out already synced history entries and invalid URLs.
    // The synced-ID set is read ONCE here: it holds up to 20k ids, and the
    // previous per-item isItemSynced re-read and re-Set-ified the whole array
    // for every visit — thousands of full storage reads on a large sync.
    const syncedHistoryIds = await getSyncedItems(SYNCED_HISTORY_KEY);
    const unsyncedResults = [];
    for (const result of hydratedResults) {
      // Skip invalid URLs
      if (!isValidUrl(result.url)) {
        continue;
      }

      // If history sync was recently re-enabled, ignore the cache completely
      if (historySyncReEnabledAt) {
        unsyncedResults.push(result);
      } else {
        // Normal sync - check cache
        const historyId = `${result.url}_${result.visitTime}`;
        if (!syncedHistoryIds.has(historyId)) {
          unsyncedResults.push(result);
        }
      }
    }

    console.log("Unsynced results:", {
      totalHydrated: hydratedResults.length,
      unsyncedCount: unsyncedResults.length,
      blacklistedCount,
      historySyncReEnabledAt,
      cacheIgnored: !!historySyncReEnabledAt,
    });

    if (unsyncedResults.length === 0) {
      const duration = Date.now() - startTime;
      const statusMessage =
        blacklistedCount > 0
          ? `No new visits to sync (${blacklistedCount} ignored entries excluded).`
          : "No new history entries to sync.";
      console.log("No unsynced results found:", statusMessage);
      store.dispatch(
        setState({
          historySyncInProgress: false,
          historySyncStatus: statusMessage,
          lastHistorySync: new Date().toISOString(),
        }),
      );

      // Log the sync operation
      store.dispatch(
        addSyncHistoryLog({
          timestamp: new Date().toISOString(),
          timeRange: Math.floor(timeRange / (24 * 60 * 60 * 1000)), // Convert to days
          totalEntries: allHistoryResults.length,
          processedEntries: hydratedResults.length,
          uploadedEntries: 0,
          status: "success",
          error: null,
          duration: duration,
        }),
      );

      store.dispatch(saveUserSettings());

      return;
    }

    console.log(`Syncing ${unsyncedResults.length} new history entries`);

    const statusMessage =
      blacklistedCount > 0
        ? `Uploading ${unsyncedResults.length} new visits to CI-Server (${blacklistedCount} ignored entries excluded)...`
        : `Uploading ${unsyncedResults.length} new visits to CI-Server...`;
    store.dispatch(
      setState({
        historySyncStatus: statusMessage,
      }),
    );

    // Get device ID for browser activity
    const deviceId = await getDeviceId();
    // Import/observe time only — Memory orders by occurred_at (Chrome visitTime).
    const syncObservedAt = new Date().toISOString();

    // Process and upload in batches
    let uploaded = 0;
    let failed = false;
    let lastError = null;

    for (let i = 0; i < unsyncedResults.length; i += SLICE_SIZE) {
      const slice = unsyncedResults.slice(i, i + SLICE_SIZE);

      try {
        const browserActivities: BrowserActivity[] = [];
        const syncedIds: string[] = [];
        for (const result of slice) {
          try {
            browserActivities.push(
              await convertToBrowserActivity(
                result.url,
                result.visitTime,
                deviceId,
              ),
            );
            syncedIds.push(`${result.url}_${result.visitTime}`);
          } catch (err) {
            console.log("Skipping history row without usable timestamp:", err);
          }
        }

        if (browserActivities.length === 0) {
          continue;
        }

        try {
          const receipt = await postBrowserCaptures(browserActivities, {
            observedAt: syncObservedAt,
          });
          uploaded += receipt.acceptedIndices.length;

          await addSyncedItems(
            SYNCED_HISTORY_KEY,
            receipt.acceptedIndices.map((index) => syncedIds[index]),
          );
        } catch (error: any) {
          console.error("Error uploading history entry:", error);
          console.error("Failed activities:", browserActivities);
          console.error("Server response:", error.response?.data);

          // Log detailed validation errors if available
          if (error.response?.data?.errors) {
            console.error(
              "Server validation errors:",
              JSON.stringify(error.response.data.errors, null, 2),
            );
          }

          // Continue with other entries even if one fails
          // Don't mark as synced if upload failed
        }

        store.dispatch(
          setState({
            historySyncStatus: `Uploaded ${uploaded}/${unsyncedResults.length} visits...`,
            historySyncProgress: {
              phase: "uploading",
              current: uploaded,
              total: unsyncedResults.length,
              ignored: blacklistedCount,
            },
          }),
        );
      } catch (err: any) {
        console.error("Error uploading history batch:", err?.message);
        lastError = err?.response?.data?.message || err?.message || String(err);
        failed = true;
        break;
      }
    }

    const duration = Date.now() - startTime;

    // Log the sync operation
    const logStatus = failed
      ? "failed"
      : uploaded < unsyncedResults.length
        ? "partial"
        : "success";
    store.dispatch(
      addSyncHistoryLog({
        timestamp: new Date().toISOString(),
        timeRange: Math.floor(timeRange / (24 * 60 * 60 * 1000)), // Convert to days
        totalEntries: allHistoryResults.length,
        processedEntries: hydratedResults.length,
        uploadedEntries: uploaded,
        status: logStatus,
        error: lastError,
        duration: duration,
      }),
    );

    // Update final status
    if (failed) {
      const failureMessage =
        blacklistedCount > 0
          ? `History sync failed after uploading ${uploaded} visits (${blacklistedCount} ignored entries excluded). Please try again.`
          : `History sync failed after uploading ${uploaded} visits. Please try again.`;
      store.dispatch(
        setState({
          historySyncInProgress: false,
          historySyncStatus: failureMessage,
        }),
      );
    } else {
      const successMessage =
        blacklistedCount > 0
          ? `Successfully synced ${uploaded} visits to CI-Server (${blacklistedCount} ignored entries excluded).`
          : `Successfully synced ${uploaded} visits to CI-Server.`;
      store.dispatch(
        setState({
          historySyncInProgress: false,
          historySyncStatus: successMessage,
          lastHistorySync: new Date().toISOString(),
        }),
      );
    }

    store.dispatch(saveUserSettings());
  } catch (error) {
    console.error("Manual history sync error:", error);
    const duration = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : String(error);

    // Log the sync operation as failed
    store.dispatch(
      addSyncHistoryLog({
        timestamp: new Date().toISOString(),
        timeRange: Math.floor(timeRange / (24 * 60 * 60 * 1000)), // Convert to days
        totalEntries: 0,
        processedEntries: 0,
        uploadedEntries: 0,
        status: "failed",
        error: errorMessage,
        duration: duration,
      }),
    );

    store.dispatch(
      setState({
        historySyncInProgress: false,
        historySyncStatus: `History sync failed: ${errorMessage}`,
      }),
    );
    store.dispatch(saveUserSettings());

    // Last, deliberately — see the note in triggerManualSync.
    await reportError(error, "history-sync");
  } finally {
    // The re-enable flag is one-shot, and it is cleared however this run ends. A
    // run that returns early (no visits, nothing new) must not leave it set: the
    // next run would ignore the synced-ID cache and re-upload the whole window.
    if (historySyncReEnabledAt) {
      await browser.storage.local.remove("historySyncReEnabledAt");
      console.log("Cleared historySyncReEnabledAt flag");
    }
  }
}

async function syncBookmarks() {
  store.dispatch(
    setState({
      historySyncStatus: "Syncing bookmarks...",
      historySyncProgress: { phase: "bookmarks" },
    }),
  );

  try {
    await syncBookmarksToServer();
    console.log("Bookmark sync completed successfully");
  } catch (error) {
    console.error("Bookmark sync failed:", error);
    throw error;
  }
}

async function syncDownloads() {
  store.dispatch(
    setState({
      historySyncStatus: "Syncing downloads...",
      historySyncProgress: { phase: "downloads" },
    }),
  );

  try {
    await syncDownloadsToServer();
    console.log("Download sync completed successfully");
  } catch (error) {
    console.error("Download sync failed:", error);
    throw error;
  }
}

// Legacy function for backward compatibility
async function triggerManualHistorySync(options: { timeRange?: number } = {}) {
  await triggerManualSync(options);
}

// Background sync function - triggers the same logic as the periodic auto-sync
async function triggerBackgroundSync() {
  // Simply trigger the normal manual sync with auto-sync time range
  await triggerManualSync({
    timeRange: AUTO_SYNC_TIME_RANGE,
  });
}

// Download sync functions
async function createDownloadEvent(
  download: any,
  eventType: "create" | "update" | "sync" = "sync",
): Promise<BrowserActivity> {
  const state = store.getState().ciState;
  const { deviceId } = state;

  // Validate required fields and provide defaults
  if (!deviceId) {
    throw new Error("Device ID is required for download sync");
  }

  if (!download.url) {
    throw new Error("Download URL is required");
  }

  const time = chromeTimeToISO(download.startTime);
  if (!time) {
    throw new Error(
      `Missing download startTime for id ${download.id}: ${download.url}`,
    );
  }

  return {
    time,
    device_id: deviceId || "",
    // The URL the bytes actually came from, after redirects: that is what the
    // importer reads as the last hop of Chromium's downloads_url_chains, and
    // the dedup key is (start ms, that url). Firefox has no finalUrl.
    url: download.finalUrl || download.url,
    title: download.filename || "Unknown Download",
    action_type: "download" as const,
    properties: {
      download_id: download.id.toString(),
      initiating_url: download.url,
      event_type: eventType,
      filename: download.filename,
      total_bytes: download.totalBytes,
      state: download.state,
    },
    is_incognito: false,
    contains_sensitive: false,
  };
}

async function syncDownloadsToServer() {
  if (!hasDownloadsApi()) {
    console.log(
      "Skipping download sync — this browser does not expose browser.downloads",
    );

    return;
  }

  if (!(await resolveServerToken())) {
    return;
  }

  try {
    const downloads = await browser.downloads.search({});

    // Filter out already synced downloads and invalid URLs (one storage read
    // for the whole run — see the note in syncHistory)
    const syncedDownloadKeys = await getSyncedItems(SYNCED_DOWNLOADS_KEY);
    const unsyncedDownloads = [];
    for (const download of downloads) {
      // Skip downloads with invalid URLs
      if (!download.url || !isValidUrl(download.url)) {
        continue;
      }

      if (!syncedDownloadKeys.has(download.id.toString())) {
        unsyncedDownloads.push(download);
      }
    }

    if (unsyncedDownloads.length === 0) {
      console.log("No new downloads to sync");

      return;
    }

    console.log(`Syncing ${unsyncedDownloads.length} new downloads`);
    const syncObservedAt = new Date().toISOString();

    // Process unsynced downloads in batches. The whole slice goes up in ONE
    // request — the bulk lane takes up to 10k records, and posting one at a
    // time made a 300-download backfill 300 round trips.
    for (let i = 0; i < unsyncedDownloads.length; i += SLICE_SIZE) {
      const slice = unsyncedDownloads.slice(i, i + SLICE_SIZE);
      const events: BrowserActivity[] = [];
      const syncedDownloadIds: string[] = [];

      for (const download of slice) {
        try {
          events.push(await createDownloadEvent(download, "sync"));
          syncedDownloadIds.push(download.id.toString());
        } catch (eventError: unknown) {
          console.error("Error building download event:", eventError, download);
          // Skip missing timestamps; do not invent sync-time.
        }
      }

      if (events.length === 0) {
        continue;
      }

      try {
        const receipt = await postBrowserCaptures(events, {
          observedAt: syncObservedAt,
        });
        // Mark synced only after the batch lands, so a failure retries next run
        await addSyncedItems(
          SYNCED_DOWNLOADS_KEY,
          receipt.acceptedIndices.map((index) => syncedDownloadIds[index]),
        );
      } catch (uploadError: unknown) {
        console.error("Error uploading download batch:", uploadError);
      }
    }

    // Update last sync time
    await browser.storage.local.set({
      [DOWNLOAD_SYNC_KEY]: Date.now(),
    });
  } catch (error) {
    console.error("Error syncing downloads:", error);
    await reportError(error, "download-sync");
  }
}

async function handleDownloadCreated(download: any) {
  const state = store.getState().ciState;

  if (!state.downloadSyncEnabled || !(await resolveServerToken())) {
    return;
  }

  try {
    const downloadEvent = await createDownloadEvent(download, "create");
    await postLiveCapture([downloadEvent]);
  } catch (error) {
    console.error("Error syncing created download:", error);
  }
}

// Handle scraped data from domain scraper content scripts
async function handleScrapedData(scrapeResult: ScrapeResult) {
  const { deviceId } = store.getState().ciState;

  if (!(await resolveServerToken())) {
    return;
  }

  // Each item carries its own personalDataType, which becomes the `type` of the
  // content row it lands in — so a watched title files as
  // entertainment_preferences rather than as an anonymous page view. The
  // per-item source_id keeps distinct items on one page/timestamp from
  // deduping into a single row server-side. It is derived from the item's
  // CONTENT, not its position — see @/lib/scrapeIdentity for why a positional
  // key silently drops the newest item on any list that re-orders.
  const activities: BrowserActivity[] = scrapeResult.items.map((item) => ({
    time: scrapeResult.timestamp,
    device_id: deviceId || "",
    url: scrapeResult.url,
    title:
      typeof item.fields.title === "string" && item.fields.title.trim()
        ? item.fields.title.trim()
        : `${scrapeResult.profileName} — ${item.selector}`,
    action_type: "scrape",
    properties: {
      source_id: scrapeSourceId(
        scrapeResult.domain,
        item.selector,
        item.fields,
      ),
      personal_data_type: item.personalDataType,
      // The envelope's declarations. Moved into `source_data.envelope` on the way
      // to the server; see toScrapeContentRecord.
      content_type: item.contentType,
      occurred_at: item.occurredAt,
      scrape_profile: scrapeResult.profileName,
      domain: scrapeResult.domain,
      data_type: item.selector,
      data: item.fields,
    },
  }));

  if (activities.length === 0) {
    return;
  }

  try {
    await postLiveCapture(activities);
  } catch (error) {
    console.error("Error uploading scraped data:", error);
    // No profile name, domain or item counts: which site the user was on is the
    // sensitive part, and it is not needed to fix an upload failure.
    await reportError(error, "scrape-upload");
  }
}

export const HIGHLIGHT_MENU_ID = "ci-save-highlight";

// Context-menu "save highlight" → upload the selected text to CI-Server
async function handleSaveHighlight(
  info: {
    menuItemId?: string | number;
    selectionText?: string;
    pageUrl?: string;
  },
  tab?: { url?: string; title?: string },
) {
  const { serverURL, deviceId } = store.getState().ciState;

  if (!serverURL || !info.selectionText || !(await resolveServerToken())) {
    return;
  }

  const url = tab?.url || info.pageUrl || "";
  const activity = buildHighlightActivity(
    info.selectionText,
    url,
    deviceId || "",
    tab?.title,
  );

  try {
    await postLiveCapture([activity]);
    console.log("Saved highlight from", url);
  } catch (error) {
    // Already queued for retry by postLiveCapture — a highlight the user
    // deliberately saved is the last thing that should be dropped on a blip.
    console.error("Error uploading highlight (queued for retry):", error);
    await reportError(error, "highlight-upload");
  }
}

async function getAllBookmarks(): Promise<any[]> {
  const bookmarkTree = await browser.bookmarks.getTree();
  const allBookmarks: any[] = [];

  function collectBookmarks(nodes: any[]) {
    for (const node of nodes) {
      if (node.url && /^(http(s)?:\/\/)/.test(node.url)) {
        // This is an actual bookmark (not a folder)
        // Validate bookmark data before adding
        if (node.id && node.url && node.title) {
          allBookmarks.push(node);
        } else {
          console.warn("Skipping invalid bookmark:", node);
        }
      }

      if (node.children) {
        collectBookmarks(node.children);
      }
    }
  }

  collectBookmarks(bookmarkTree);

  return allBookmarks;
}

async function createBookmarkEvent(
  bookmark: any,
  eventType: "create" | "update" | "sync" = "sync",
): Promise<BrowserActivity> {
  const state = store.getState().ciState;
  const { deviceId } = state;

  // Validate bookmark data
  if (!bookmark.id || !bookmark.url) {
    throw new Error(`Invalid bookmark data: ${JSON.stringify(bookmark)}`);
  }

  // Ensure URL is valid
  try {
    new URL(bookmark.url);
  } catch {
    throw new Error(`Invalid bookmark URL: ${bookmark.url}`);
  }

  // Validate device ID
  if (!deviceId) {
    throw new Error("Device ID is required for bookmark sync");
  }

  const time = chromeTimeToISO(bookmark.dateAdded);
  if (!time) {
    throw new Error(
      `Missing bookmark dateAdded for id ${bookmark.id}: ${bookmark.url}`,
    );
  }

  return {
    time,
    device_id: deviceId || "",
    url: bookmark.url,
    title: bookmark.title || "Untitled Bookmark",
    action_type: "bookmark" as const,
    properties: {
      bookmark_id: bookmark.id,
      event_type: eventType,
    },
    is_incognito: false,
    contains_sensitive: false,
  };
}

async function syncBookmarksToServer() {
  if (!hasBookmarksApi()) {
    console.log(
      "Skipping bookmark sync — this browser does not expose browser.bookmarks",
    );

    return;
  }

  const { deviceId } = store.getState().ciState;

  if (!(await resolveServerToken())) {
    console.log("No access token available for bookmark sync");

    return;
  }

  if (!deviceId) {
    console.log("No device ID available for bookmark sync");

    return;
  }

  try {
    const allBookmarks = await getAllBookmarks();

    // Filter out already synced bookmarks and invalid URLs (one storage read
    // for the whole run — see the note in syncHistory)
    const syncedBookmarkKeys = await getSyncedItems(SYNCED_BOOKMARKS_KEY);
    const unsyncedBookmarks = [];
    for (const bookmark of allBookmarks) {
      // Skip bookmarks with invalid URLs
      if (!bookmark.url || !isValidUrl(bookmark.url)) {
        continue;
      }

      if (!syncedBookmarkKeys.has(bookmark.id)) {
        unsyncedBookmarks.push(bookmark);
      }
    }

    if (unsyncedBookmarks.length === 0) {
      console.log("No new bookmarks to sync");

      return;
    }

    console.log(`Syncing ${unsyncedBookmarks.length} new bookmarks`);
    const syncObservedAt = new Date().toISOString();

    // Process unsynced bookmarks in batches
    for (let i = 0; i < unsyncedBookmarks.length; i += SLICE_SIZE) {
      const slice = unsyncedBookmarks.slice(i, i + SLICE_SIZE);

      // Build the batch, keeping each event paired with the id to mark synced.
      // Pairing here is what fixes the old index bug: the previous code walked
      // the filtered event list with `slice[j]`, but `slice` still contained
      // the bookmarks that had been skipped, so the two lists drifted apart and
      // a failed upload could mark an unrelated bookmark as synced.
      const batch: Array<{ event: BrowserActivity; bookmarkId: string }> = [];
      for (const bookmark of slice) {
        try {
          const event = await createBookmarkEvent(bookmark, "sync");

          if (!isValidBookmarkEvent(event)) {
            continue;
          }

          const bookmarkId =
            typeof event.properties?.bookmark_id === "string"
              ? event.properties.bookmark_id
              : bookmark?.id;

          if (bookmarkId) {
            batch.push({ event, bookmarkId });
          }
        } catch (error) {
          console.error("Error creating bookmark event:", error);
          console.error("Problematic bookmark:", bookmark);
          // Skip this bookmark and continue with others
          continue;
        }
      }

      if (batch.length === 0) {
        console.log("No valid bookmark events to send for this batch");
        continue;
      }

      try {
        const receipt = await postBrowserCaptures(
          batch.map((entry) => entry.event),
          { observedAt: syncObservedAt },
        );

        // Mark synced only after the batch lands, so a failure retries next run
        await addSyncedItems(
          SYNCED_BOOKMARKS_KEY,
          receipt.acceptedIndices.map((index) => batch[index].bookmarkId),
        );
      } catch (batchError: any) {
        console.error("Error uploading bookmark batch:", batchError);
        console.error("Server response:", batchError?.response?.data);

        // Log detailed validation errors if available
        if (batchError?.response?.data?.errors) {
          console.error(
            "Server validation errors:",
            JSON.stringify(batchError.response.data.errors, null, 2),
          );
        }

        // Continue with next batch even if this one fails
      }
    }

    // Update last sync timestamp
    await browser.storage.local.set({
      [BOOKMARK_SYNC_KEY]: Date.now(),
    });
  } catch (error) {
    console.error("Error syncing bookmarks:", error);
    await reportError(error, "bookmark-sync");
  }
}

async function handleBookmarkCreated(id: string, bookmark: any) {
  if (!bookmark.url || !(await resolveServerToken())) {
    return; // Skip folders or if not authenticated
  }

  try {
    const bookmarkEvent = await createBookmarkEvent(bookmark, "create");
    await postLiveCapture([bookmarkEvent]);
  } catch (error) {
    console.error("Error syncing created bookmark:", error);
  }
}

async function handleBookmarkChanged(id: string) {
  if (!(await resolveServerToken())) {
    return;
  }

  try {
    const bookmarks = await browser.bookmarks.get(id);
    const bookmark = bookmarks[0];

    if (!bookmark.url) {
      return; // Skip folders
    }

    const bookmarkEvent = await createBookmarkEvent(bookmark, "update");
    await postLiveCapture([bookmarkEvent]);
  } catch (error) {
    console.error("Error syncing updated bookmark:", error);
  }
}

// Finish what the popup asked to connect (a self-hosted Memory the person
// picked, or an address they typed). Interactive only right after their click
// or permission grant: a sign-in window must never open out of nowhere.
async function connectPendingMemory(interactive: boolean): Promise<void> {
  await settingsReady;
  const previousUrl = store.getState().ciState.serverURL;
  const outcome = await memoryConnection.connectPending({ interactive });
  if (outcome !== "connected") {
    return;
  }

  const { serverURL } = store.getState().ciState;
  // Register this browser with the Memory now in use, not the last one.
  if (serverURL !== previousUrl && (await resolveServerToken(serverURL))) {
    try {
      await setupDevice({ force: true });
      store.dispatch(setState({ deviceSetupError: null }));
      store.dispatch(saveUserSettings());
    } catch (error) {
      console.error("Device setup on the new Memory failed:", error);
      store.dispatch(
        setState({
          deviceSetupError:
            error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  void retryQueuedCaptures();
}

export default defineBackground({
  main() {
    // First thing in the worker: a crash during store setup or auth restore is
    // exactly the class of bug this exists to catch. Deliberately not awaited —
    // reporting must never delay or gate the extension's own startup.
    //
    // The `import.meta.env` guard is a BUNDLE optimisation, not the gate — the
    // gate is resolveTelemetrySettings, which runs regardless. Read here rather
    // than through BUILD_TELEMETRY_ENV so the expression is statically replaced
    // at build time and a DSN-less build drops the whole SDK instead of
    // shipping it dead.
    if (import.meta.env.WXT_SENTRY_DSN) {
      void initTelemetry({
        component: "background",
        env: BUILD_TELEMETRY_ENV,
      });
    }

    const wrapStore = createWrapStore();
    wrapStore(store);
    const storageDefaults = {
      domainWhitelist: [],
      domainWhitelistPending: {},
      domainWhitelistHistory: [],
      pageWhitelist: [],
      pageWhitelistPending: {},
      pageWhitelistHistory: [],
      url: null,
      domain: null,
      lastUrl: null,
      accessToken: null,
      serverURL: "",
    };

    // Reflect the current portal session into Redux + the popup, and provision
    // the device once a session exists. The token itself lives in
    // browser.storage.local (managed by oidcAuth); this mirrors it into
    // ciState.accessToken so the capture guards and popup keep working during
    // migration. Runs on the auth-check alarm, on load, and on popup demand.
    async function checkAuthenticationState() {
      try {
        await settingsReady;

        // Safari may not wake this page for the callback content script's
        // runtime messages; the callback page stashes its URL in storage
        // instead. Finish that exchange on any wake — popup CHECK_AUTH_STATUS,
        // the 1-minute auth alarm, or startup.
        try {
          const finished = await finishStoredCallback(oidcConfig());

          if (finished) {
            console.log("[CI] Completed sign-in from a stashed callback URL");
            await settleSignIn();
            await discoverMemoryServer();
            await closeOidcCallbackTabs();
          }
        } catch (error) {
          console.error("Stashed OIDC callback exchange failed:", error);
          await recordAuthFailure(error);
          await reportError(error, "oidc-stashed-callback");
        }

        // A Memory the person is connecting: their sign-in may have landed.
        // And one Portal refused on a sign-in this page slept through.
        await connectPendingMemory(false);
        await memoryConnection.dropRefusedSelection();

        // Phase 3: the CI-Server bearer is the portal **id_token** (the opaque
        // OAuth access_token is rejected by CI-Server's JWKS verify). Renewed
        // silently when expired (or addressed to a Memory no longer in use);
        // null once only the user can renew it, and the popup drops to the
        // sign-in view. For a self-hosted Memory it is addressed to it.
        const idToken = await memoryConnection.sessionToken();

        // Mirror a portal id_token into Redux so the capture guards + popup
        // reflect the session. For a portal-era user (stored oidcTokens exist)
        // the mirror follows it exactly — including null on expiry, so
        // the popup drops to the sign-in view as the re-auth CTA. A legacy
        // CI-Server token (no stored oidcTokens) is left for resolveServerToken
        // to fall back to until it expires.
        if (idToken && idToken !== store.getState().ciState.accessToken) {
          store.dispatch(setState({ accessToken: idToken }));
        } else if (!idToken && store.getState().ciState.accessToken) {
          const storedTokens = await loadTokens();

          if (storedTokens) {
            store.dispatch(setState({ accessToken: null }));
          }
        }

        // A self-hosted Memory may mint a capture key, which keeps saving when
        // the id_token expires.
        await memoryConnection.ensureCaptureKey();

        const portalToken = idToken ?? store.getState().ciState.accessToken;

        // A signed-in user without a configured server may have gained a
        // Memory app (or a portal upgrade) since sign-in. Re-runs discovery
        // after Safari sign-in when the popup was closed (choices live in Redux
        // only until the user picks one).
        if (portalToken && !store.getState().ciState.serverURL) {
          await discoverMemoryServer();
        }

        const { serverURL } = store.getState().ciState;
        let { deviceId } = store.getState().ciState;

        // Provision the device once we have a valid session and know where
        // the server is (setupDevice posts to `${serverURL}/api/devices`). A
        // Memory that refused this token is not asked again until the session
        // changes, or the user retries from the popup.
        const token = serverURL ? await resolveServerToken(serverURL) : null;
        if (
          token &&
          serverURL &&
          !deviceId &&
          !deviceSetup.deferred() &&
          !(await isRegistrationRefused(serverURL, token))
        ) {
          console.log("Authenticated but no device ID, setting up device...");
          try {
            await setupDevice();
            deviceId = store.getState().ciState.deviceId;
            store.dispatch(setState({ deviceSetupError: null }));
            store.dispatch(saveUserSettings());
          } catch (error) {
            console.error(
              "Failed to setup device after authentication:",
              error,
            );
            // Surface it: registration is the gate on every capture path
            // (getDeviceId throws without it), and with no state to read the
            // popup could only spin on "Registering this browser…" forever.
            store.dispatch(
              setState({
                deviceSetupError:
                  error instanceof Error ? error.message : String(error),
              }),
            );
            await reportError(error, "device-setup");
          }
        }

        // Notify any open popup of the current auth state
        browser.runtime
          .sendMessage({
            action: "AUTH_STATE_UPDATED",
            payload: {
              accessToken: store.getState().ciState.accessToken,
              deviceId,
            },
          })
          .catch(() => {
            console.log("No receiver for AUTH_STATE_UPDATED (popup closed)");
          });

        // Runs on the 1-minute auth alarm too, so the badge tracks auth and
        // queue transitions without dedicated hooks at every call site.
        void updateActionBadge();
      } catch (error) {
        console.error("Error checking authentication state:", error);
        await reportError(error, "auth-state");
      }
    }

    async function closeOidcCallbackTabs(): Promise<void> {
      try {
        const tabs = await browser.tabs.query({});
        await Promise.all(
          tabs
            .filter(
              (tab) => tab.id != null && tab.url && isOidcCallbackUrl(tab.url),
            )
            .map((tab) =>
              browser.tabs.remove(tab.id as number).catch(() => undefined),
            ),
        );
      } catch (error) {
        console.debug("closeOidcCallbackTabs:", error);
      }
    }

    // Every interactive sign-in ends here, whichever path completed it.
    async function settleSignIn(): Promise<void> {
      await connectPendingMemory(false);
      await memoryConnection.afterSignIn();
    }

    // Interactive sign-in, triggered by the popup's "Sign in with CI-Portal"
    // action. The OIDC Auth-Code + PKCE flow runs here in the
    // background rather than the popup, which is torn down when
    // launchWebAuthFlow takes focus. signIn persists the tokens; the Portal is
    // then asked where the user's Memory app runs (auto-setting serverURL);
    // checkAuthenticationState mirrors the id_token into Redux and provisions
    // the device via the shared auth path.
    async function authorizeWithPortal(
      tabId?: number,
      prepared?: PreparedAuthorize,
    ): Promise<void> {
      await settingsReady;
      // A self-hosted Memory picked before: ask for a token addressed to it,
      // but sign in even if Portal no longer allows that.
      const memory = selfHostedFor(store.getState().ciState);
      await signIn(oidcConfig(), {
        tabId,
        prepared,
        resource: memory?.resource,
        resourceOptional: true,
      });
      await settleSignIn();
      await discoverMemoryServer();
      await checkAuthenticationState();
    }

    // Safari: when this page IS alive, react to the callback stash. The
    // callback page itself owns the exchange for a fresh stash (it POSTs the
    // code directly), so wait out its ownership window first — this listener
    // is the rescue for a callback page that died before finishing.
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.oidcPendingCallbackUrl?.newValue) {
        return;
      }

      setTimeout(() => {
        void (async () => {
          try {
            // Null when the callback page already finished (stash cleared)
            // or the stash is somehow fresh again — nothing to rescue.
            const tokens = await finishStoredCallback(oidcConfig());

            if (!tokens) {
              return;
            }

            await settleSignIn();
            await discoverMemoryServer();
            await checkAuthenticationState();
            await closeOidcCallbackTabs();
          } catch (error) {
            console.error("OIDC storage-stash callback failed:", error);
            await recordAuthFailure(error);
          }
        })();
      }, CALLBACK_PAGE_OWNERSHIP_MS + 500);
    });

    // Safari: rescue for a callback page whose content script never injected
    // (e.g. missing per-site permission). Delayed past the page's ownership
    // window — the content script exchanges the code itself, and a second
    // context POSTing the same single-use code would invalidate the first.
    // If the page finished, pending auth is cleared and finishOidcCallback
    // just returns the stored tokens (no second POST).
    try {
      browser.webNavigation?.onCommitted?.addListener((details) => {
        if (
          details.frameId !== 0 ||
          !details.url ||
          !isOidcCallbackUrl(details.url)
        ) {
          return;
        }

        setTimeout(() => {
          void (async () => {
            try {
              const tokens = await finishOidcCallback(
                oidcConfig(),
                details.url,
              );
              if (!tokens) {
                return;
              }

              await settleSignIn();
              await discoverMemoryServer();
              await checkAuthenticationState();
              await closeOidcCallbackTabs();
            } catch (error) {
              console.error("OIDC webNavigation callback failed:", error);
              await recordAuthFailure(error);
            }
          })();
        }, CALLBACK_PAGE_OWNERSHIP_MS + 500);
      });
    } catch (error) {
      console.debug("OIDC webNavigation listener unavailable:", error);
    }

    // Explicit sign-out, e.g. when the user switches Portal: tokens from the
    // old issuer are useless (and must not be sent) elsewhere.
    async function signOutOfPortal(): Promise<void> {
      await signOut();
      await memoryConnection.forget();
      // The device registration lives on the old portal's server; a fresh
      // sign-in provisions a new one where the next serverURL points.
      store.dispatch(
        setState({
          accessToken: null,
          deviceId: null,
          discoveryHint: null,
          memoryAppChoices: null,
          deviceSetupError: null,
        }),
      );
      store.dispatch(saveUserSettings());
      browser.runtime
        .sendMessage({
          action: "AUTH_STATE_UPDATED",
          payload: { accessToken: null, deviceId: null },
        })
        .catch(() => {
          console.log("No receiver for AUTH_STATE_UPDATED (popup closed)");
        });
    }

    async function finishConnection(): Promise<void> {
      try {
        await connectPendingMemory(true);
        await checkAuthenticationState();
      } catch (error) {
        console.error("Connecting the Memory failed:", error);
        await reportError(error, "memory-connect");
      }
    }

    // A permission prompt can close the popup, so the grant itself finishes
    // the connection too.
    browser.permissions?.onAdded?.addListener(() => {
      void finishConnection();
    });

    browser.alarms.create(AUTH_CHECK_ALARM, { periodInMinutes: 1 });
    browser.alarms.create(AUTO_SYNC_ALARM, { periodInMinutes: 10 });
    browser.alarms.create(LAST_SEEN_ALARM, { periodInMinutes: 5 });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === AUTH_CHECK_ALARM) {
        checkAuthenticationState();
      }

      if (alarm.name === AUTO_SYNC_ALARM) {
        runAutoSync();
      }

      if (alarm.name === LAST_SEEN_ALARM) {
        runLastSeenUpdate();
      }
    });

    // Context-menu entry for saving highlighted text (issue #25)
    browser.runtime.onInstalled.addListener(() => {
      browser.contextMenus.create({
        id: HIGHLIGHT_MENU_ID,
        title: "Save highlight to Companion Intelligence",
        contexts: ["selection"],
      });
    });
    browser.contextMenus.onClicked.addListener((info, tab) => {
      if (info.menuItemId === HIGHLIGHT_MENU_ID) {
        handleSaveHighlight(info, tab);
      }
    });

    // Check auth once settings (incl. serverURL) have been loaded, and only
    // then wire the live bookmark/download listeners.
    //
    // Registration MUST wait for the settings load. Both setup functions read
    // the sync toggles out of Redux, and until loadUserSettings resolves those
    // are still their initial `false` — so running them eagerly took the
    // removeListener branch, and the only thing that re-registered was
    // storage.onChanged, which fires on a *change* and not on a rewrite of the
    // same value. The result was that after every MV3 service-worker
    // suspension, live bookmark and download capture stayed off until the user
    // manually toggled the setting off and on again.
    // The retired opt-in key is unread; clear it from installs that still hold it.
    void removeLegacyScrapeSettings();

    const loaded = store.dispatch(loadUserSettings());
    settingsReady = loaded;
    loaded.then(() => {
      checkAuthenticationState();
      setupBookmarkListeners();
      setupDownloadListeners();
    });

    const existingKeys = Object.keys(store.getState().ciState);
    const toSet = Object.keys(storageDefaults)
      .filter((key) => existingKeys.indexOf(key) < 0)
      .reduce((obj: any, key) => {
        obj[key] = (storageDefaults as any)[key];

        return obj;
      }, {});

    store.dispatch(setState(toSet));

    setTimeout(async () => {
      try {
        const token = await resolveServerToken();
        const { serverURL } = store.getState().ciState;

        // Same rule as the auth check: the worker restarts about every minute,
        // so without this a Memory that refuses the token is asked each time.
        if (
          token &&
          serverURL &&
          (await isRegistrationRefused(serverURL, token))
        ) {
          return;
        }

        await setupDevice();
      } catch (error: any) {
        if (error?.message?.includes("Network Error")) {
          console.log("Device setup failed due to SSL certificate issues");
        }
      }
    }, 2000);

    browser.tabs.onActivated.addListener(async () => {
      const tabInfo = await browser.tabs.query({
        active: true,
      });
      const active = tabInfo[0];

      if (active?.url) {
        const parsed = parseUrl(active.url);
        if (parsed) {
          store.dispatch(setState({ domain: parsed.hostname }));
          store.dispatch(setState({ url: active.url }));
        }
      }
    });

    // Every supported navigation event gets the same http(s)-only gate.
    // onHistoryStateUpdated was previously unfiltered, so SPA route changes on
    // non-web schemes reached recordHit while ordinary loads did not.
    const onNavigation = (e: { url: string }) => {
      if (siteRegex.test(e.url)) {
        recordHit(e);
      }
    };

    registerWebNavigationListeners(onNavigation);

    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      console.log("Background received message:", message);

      try {
        if (message && message.action === "SETUP_DEVICE") {
          // .catch, not try/catch: setupDevice is async, so a rejection never
          // reaches the surrounding synchronous handler — the popup was left
          // waiting on a sendResponse that never came, plus an unhandled
          // rejection.
          setupDevice({ force: true })
            .then(() => {
              store.dispatch(setState({ deviceSetupError: null }));
              sendResponse({ success: true });
            })
            .catch((error: any) => {
              const errorMessage =
                error?.message || error?.toString() || "Unknown error occurred";
              console.error("Device setup failed:", error);
              store.dispatch(setState({ deviceSetupError: errorMessage }));
              sendResponse({ success: false, error: errorMessage });
            });

          return true;
        }

        if (message.action === "triggerManualSync") {
          console.log("Triggering manual sync with options:", message.options);
          triggerManualSync(message.options || {})
            .then(() => {
              console.log("Manual sync completed successfully");
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Manual sync failed:", error);
              sendResponse({ success: false, error: error.message });
            });

          return true;
        }

        if (message.action === "TRIGGER_MANUAL_HISTORY_SYNC") {
          triggerManualHistorySync(message.options || {})
            .then(() => {
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Manual history sync failed:", error);
              sendResponse({ success: false, error: error.message });
            });

          return true;
        }

        if (message.action === "triggerBackgroundSync") {
          // Trigger the background periodic sync logic
          triggerBackgroundSync()
            .then(() => {
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Background sync failed:", error);
              sendResponse({ success: false, error: error.message });
            });

          return true;
        }

        if (message.action === "CHECK_AUTH_STATUS") {
          checkAuthenticationState()
            .then(() => {
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Error checking auth status:", error);
              sendResponse({ success: false, error: error.message });
            });

          return true;
        }

        // Popup queue pill / Connect footer / Activity summary: read-only
        // retry-queue depth.
        if (message.action === "GET_QUEUE_STATUS") {
          getQueuedCaptures()
            .then((queued) => {
              sendResponse({ success: true, queued: queued.length });
            })
            .catch((error) => {
              sendResponse({
                success: false,
                error: error?.message || String(error),
              });
            });

          return true;
        }

        // Popup "Check again" / Settings "Find my Memory": re-ask the Portal
        // which Memories this account has and surface them as choices. The
        // response reports what was found so the caller can give feedback.
        if (message.action === "DISCOVER_MEMORY") {
          discoverMemoryServer({ force: true })
            .then(() => {
              const { memoryAppChoices, discoveryHint } =
                store.getState().ciState;
              sendResponse({
                success: true,
                found: memoryAppChoices?.length ?? 0,
                hint: discoveryHint,
              });
            })
            .catch((error) => {
              console.error("Forced Memory discovery failed:", error);
              sendResponse({
                success: false,
                error: error?.message || String(error),
              });
            });

          return true;
        }

        if (message.action === "SIGN_OUT") {
          signOutOfPortal()
            .then(() => {
              void updateActionBadge();
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Sign-out failed:", error);
              sendResponse({
                success: false,
                error: error?.message || String(error),
              });
            });

          return true;
        }

        if (message.action === "OIDC_CALLBACK") {
          const url = typeof message.url === "string" ? message.url : "";
          void (async () => {
            try {
              const tokens = await finishOidcCallback(oidcConfig(), url);
              if (!tokens) {
                // No pending PKCE session (expired after 2 min, or sign-in was
                // started against a different Portal). Retrying won't help.
                sendResponse({
                  success: false,
                  error:
                    "No sign-in in progress. Reopen the extension popup and press Sign in again.",
                });

                return;
              }

              // When the in-memory tab waiter died, authorizeWithPortal may not
              // run discovery — do it here. Harmless if both paths run.
              await settleSignIn();
              await discoverMemoryServer();
              await checkAuthenticationState();
              await closeOidcCallbackTabs();
              sendResponse({ success: true });
            } catch (error) {
              console.error("OIDC_CALLBACK failed:", error);
              await recordAuthFailure(error);
              sendResponse({
                success: false,
                error: error instanceof Error ? error.message : String(error),
              });
              browser.runtime
                .sendMessage({
                  action: "AUTH_FAILED",
                  error: error instanceof Error ? error.message : String(error),
                })
                .catch(() => undefined);
            }
          })();

          return true;
        }

        if (message.action === "SIGNED_IN") {
          // The callback content script completed the PKCE exchange itself
          // and stored the tokens; this is a best-effort nudge so an awake
          // background runs discovery and closes the callback tab right away.
          // If this message never arrives (background unloaded), the reopened
          // popup's CHECK_AUTH_STATUS does the same from the stored tokens.
          void (async () => {
            try {
              await settleSignIn();
              await discoverMemoryServer();
              await checkAuthenticationState();
              await closeOidcCallbackTabs();
              sendResponse({ success: true });
            } catch (error) {
              console.error("SIGNED_IN follow-up failed:", error);
              sendResponse({
                success: false,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          })();

          return true;
        }

        // The popup was granted access (or already had it) to a Memory it is
        // connecting. Ack at once: a sign-in window may close the popup, and
        // the outcome arrives as state.
        if (message.action === "CONNECT_MEMORY") {
          sendResponse({ success: true });
          void finishConnection();

          return false;
        }

        if (message.action === "AUTHORIZE") {
          // Ack immediately. Completion via AUTH_STATE_UPDATED / AUTH_FAILED.
          // Safari: popup sends `prepared` first (start capture), then opens the
          // authorize tab; optional AUTHORIZE_TAB attaches the tab id later.
          const tabId =
            typeof message.tabId === "number" ? message.tabId : undefined;
          const prepared =
            message.prepared &&
            typeof message.prepared.authorizeUrl === "string" &&
            typeof message.prepared.verifier === "string" &&
            typeof message.prepared.state === "string" &&
            typeof message.prepared.redirectUri === "string" &&
            typeof message.prepared.tokenEndpoint === "string"
              ? (message.prepared as PreparedAuthorize)
              : undefined;
          sendResponse({ success: true, started: true });
          authorizeWithPortal(tabId, prepared)
            .then(() => {
              void closeOidcCallbackTabs();
              // checkAuthenticationState already broadcasts AUTH_STATE_UPDATED.
            })
            .catch((error) => {
              console.error("Authorization failed:", error);
              void recordAuthFailure(error);
              if (tabId !== undefined) {
                void browser.tabs.remove(tabId).catch(() => undefined);
              }

              browser.runtime
                .sendMessage({
                  action: "AUTH_FAILED",
                  error: error?.message || String(error),
                })
                .catch(() => {
                  console.log("No receiver for AUTH_FAILED (popup closed)");
                });
            });

          return false;
        }

        if (message.action === "AUTHORIZE_TAB") {
          if (typeof message.tabId === "number") {
            attachAuthorizeTabId(message.tabId);
          }

          sendResponse({ success: true });

          return false;
        }

        if (message.action === "DOMAIN_SCRAPE_DATA") {
          handleScrapedData(message.data)
            .then(() => {
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Error handling scraped data:", error);
              sendResponse({ success: false, error: error.message });
            });

          return true;
        }
      } catch (error) {
        console.error("Error checking authentication state:", error);
      }
    });

    // Set up bookmark listeners based on settings
    const setupBookmarkListeners = () => {
      if (!hasBookmarksApi()) {
        return;
      }

      const state = store.getState().ciState;
      // No onRemoved listener: bookmark removals are not captured. A saved
      // bookmark becomes a content row, and a deletion has nothing to say there.
      if (state.bookmarkSyncEnabled) {
        browser.bookmarks.onCreated.addListener(handleBookmarkCreated);
        browser.bookmarks.onChanged.addListener(handleBookmarkChanged);
      } else {
        browser.bookmarks.onCreated.removeListener(handleBookmarkCreated);
        browser.bookmarks.onChanged.removeListener(handleBookmarkChanged);
      }
    };

    // Set up download listeners based on settings
    const setupDownloadListeners = () => {
      if (!hasDownloadsApi()) {
        return;
      }

      const state = store.getState().ciState;
      if (state.downloadSyncEnabled) {
        browser.downloads.onCreated.addListener(handleDownloadCreated);
      } else {
        browser.downloads.onCreated.removeListener(handleDownloadCreated);
      }
    };

    // Initial registration happens in the loadUserSettings().then() above, once
    // the toggles hold their persisted values rather than their defaults.

    // Listen for setting changes
    browser.storage.onChanged.addListener((changes) => {
      if (changes.bookmarkSyncEnabled) {
        setupBookmarkListeners();
      }

      if (changes.downloadSyncEnabled) {
        setupDownloadListeners();
      }
    });

    setTimeout(async () => {
      const state = store.getState().ciState;
      if (state.bookmarkSyncEnabled) {
        const lastSync = await browser.storage.local.get(BOOKMARK_SYNC_KEY);
        if (!lastSync[BOOKMARK_SYNC_KEY]) {
          await syncBookmarksToServer();
        }
      }
    }, 5000);
  },
});
