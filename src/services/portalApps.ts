/**
 * Post-sign-in app discovery against CI-Portal.
 *
 * After the OIDC flow completes, the extension asks the Portal where the
 * user's Memory (CI-Server, app slug `ci-memory`) runs so serverURL can be
 * configured automatically. The endpoint is Bearer-authenticated with the
 * OAuth access_token (a Portal API — unlike CI-Server calls, which use the
 * id_token) and returns `{ apps: [{ slug, url, deviceName, deviceSlug }] }`.
 *
 * `include=self-hosted` also lists the Memories the person added to their
 * account themselves (`source: "self-hosted"`, with `resource` and `scope`).
 * Those are only ever picked by the person: see decideDiscovery.
 */

import { checkSelfHostedUrl, type MemoryScope } from "@/lib/memoryAddress";
import { normalizeServerUrl } from "@/utils";
import { isSelfHostedResource } from "./selfHostedMemory";

export const MEMORY_APP_SLUG = "ci-memory";

/**
 * Discovery hint for an account with zero `ci-memory` apps — the popup keys a
 * dedicated "No Memory found" panel off this exact value, so keep it in sync.
 */
export const NO_MEMORY_HINT = "No Memory on this account.";

const FETCH_TIMEOUT_MS = 5000;

export interface PortalApp {
  slug: string;
  url: string;
  deviceName?: string;
  // One Memory per device: the owning device's slug (Portal ≥ #449). Stable
  // identity for telling several Memories apart when deviceName is missing.
  deviceSlug?: string;
  /** `urn:ci:device:<id>`: the appliance. Sent for Hub Memories too. */
  resource?: string;
  /** "self-hosted" for a Memory the person added themselves. */
  source?: string;
  /** Self-hosted only: "this-computer" for a loopback address. */
  scope?: MemoryScope;
}

export const SELF_HOSTED_SOURCE = "self-hosted";

export function isSelfHostedApp(app: { source?: string }): boolean {
  return app.source === SELF_HOSTED_SOURCE;
}

export type PortalAppsResult =
  | { status: "ok"; apps: PortalApp[] }
  // 404/405: a Portal predating /api/users/me/apps. Callers fall back to
  // manual serverURL entry.
  | { status: "unsupported" }
  | { status: "unauthorized" }
  | { status: "error"; error: string };

export function meAppsUrl(portalUrl: string, slug: string): string {
  const base = portalUrl.replace(/\/+$/, "");

  return `${base}/api/users/me/apps?slug=${encodeURIComponent(slug)}&include=${SELF_HOSTED_SOURCE}`;
}

export async function fetchPortalApps(
  portalUrl: string,
  accessToken: string,
  slug: string = MEMORY_APP_SLUG,
): Promise<PortalAppsResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(meAppsUrl(portalUrl, slug), {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });

    if (response.status === 404 || response.status === 405) {
      return { status: "unsupported" };
    }

    if (response.status === 401 || response.status === 403) {
      return { status: "unauthorized" };
    }

    if (!response.ok) {
      return { status: "error", error: `HTTP ${response.status}` };
    }

    const body = (await response.json()) as { apps?: PortalApp[] };
    const apps = Array.isArray(body?.apps) ? body.apps : [];

    return { status: "ok", apps };
  } catch (error) {
    return {
      status: "error",
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * The user's Memory candidates: normalized URLs, deduplicated by URL.
 *
 * A self-hosted entry is offered only when its address passes the rules and it
 * can be addressed; Hub entries come first from Portal, so they win a URL.
 *
 * No slug re-filter here: the Portal already matched `?slug=ci-memory` and —
 * since CI-Portal matches the canonical app *name* too — a returned instance
 * may carry a user-chosen slug like `ci-memory2` (the Hub install form's
 * exposure subdomain). Re-checking for the exact slug dropped those.
 */
export function memoryAppsFrom(
  apps: PortalApp[],
  portalUrl?: string,
): PortalApp[] {
  const seen = new Set<string>();
  const memoryApps: PortalApp[] = [];

  for (const app of apps) {
    if (typeof app.url !== "string") {
      continue;
    }

    let entry: PortalApp;
    if (isSelfHostedApp(app)) {
      const checked = checkSelfHostedUrl(app.url, portalUrl);
      if (!checked || !isSelfHostedResource(app.resource)) {
        continue;
      }

      entry = { ...app, url: checked.url, scope: checked.scope };
    } else {
      entry = { ...app, url: normalizeServerUrl(app.url) };
    }

    if (!entry.url || seen.has(entry.url)) {
      continue;
    }

    seen.add(entry.url);
    memoryApps.push(entry);
  }

  return memoryApps;
}

/** What to do with the Memories discovery found. */
export type DiscoveryDecision =
  | { action: "none" }
  | { action: "offer"; apps: PortalApp[] }
  | { action: "keep-manual" }
  | { action: "keep-auto" }
  | { action: "adopt"; app: PortalApp };

/**
 * Whether to configure a Memory, ask the person, or leave things alone. Only a
 * Hub Memory is ever configured on their behalf; a self-hosted one is always
 * their own pick, even when it is the only one.
 */
export function decideDiscovery(
  memoryApps: PortalApp[],
  current: {
    serverURL: string;
    serverURLSource: "auto" | "manual" | null;
    force: boolean;
  },
): DiscoveryDecision {
  const { serverURL, serverURLSource, force } = current;

  if (memoryApps.length === 0) {
    return { action: "none" };
  }

  // The person asked: show everything, even a single entry.
  if (force) {
    return { action: "offer", apps: memoryApps };
  }

  // A deliberate manual choice is never touched or second-guessed. When it is
  // gone (a self-hosted Memory Portal no longer addresses), ask again.
  if (serverURLSource === "manual") {
    return serverURL
      ? { action: "keep-manual" }
      : { action: "offer", apps: memoryApps };
  }

  const hubApps = memoryApps.filter((app) => !isSelfHostedApp(app));

  // The auto-configured server is still one of the user's Hub Memories.
  if (serverURL && hubApps.some((app) => app.url === serverURL)) {
    return { action: "keep-auto" };
  }

  if (hubApps.length === 1) {
    return { action: "adopt", app: hubApps[0] };
  }

  // Several, or only self-hosted ones: the popup asks.
  return { action: "offer", apps: memoryApps };
}
