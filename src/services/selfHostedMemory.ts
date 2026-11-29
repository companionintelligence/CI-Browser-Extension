/**
 * A self-hosted Memory the person picked, and a connection still waiting on
 * their browser permission or sign-in.
 *
 * Such a Memory is one the person added to their CI-Portal account themselves.
 * It is never chosen for them, and every token sent to it is addressed to it
 * (`resource`, RFC 8707).
 */

import type { MemoryScope } from "@/lib/memoryAddress";

export const SELF_HOSTED_RESOURCE_PREFIX = "urn:ci:device:sh-";

/** `urn:ci:device:sh-<uuid>`, the id Portal mints for a self-hosted Memory. */
export function isSelfHostedResource(resource: unknown): resource is string {
  return (
    typeof resource === "string" &&
    /^urn:ci:device:sh-[0-9a-f-]{36}$/.test(resource)
  );
}

export interface SelfHostedMemory {
  /** The origin, e.g. `https://memory.example.com`. */
  url: string;
  resource: string;
  name?: string;
  deviceSlug?: string;
  scope?: MemoryScope;
}

/**
 * The picked self-hosted Memory, when `url` is its address and the one in use.
 * A choice left behind by another address change never applies.
 */
export function selfHostedFor(
  state: {
    serverURL?: string;
    selfHostedMemory?: SelfHostedMemory | null;
  },
  url: string | undefined = state.serverURL,
): SelfHostedMemory | null {
  const memory = state.selfHostedMemory;

  return memory && memory.url === url && state.serverURL === url
    ? memory
    : null;
}

/**
 * Whether the popup shows the dashboard: a Portal session, or a capture key
 * for the Memory in use (which keeps saving without one).
 */
export function isSignedIn(state: {
  accessToken?: string | null;
  captureKeyUrl?: string | null;
  serverURL?: string;
}): boolean {
  return (
    !!state.accessToken ||
    (!!state.captureKeyUrl && state.captureKeyUrl === state.serverURL)
  );
}

/** Store changes that make a picked self-hosted Memory the one in use. */
export function selfHostedState(memory: SelfHostedMemory) {
  return {
    serverURL: memory.url,
    // An explicit choice: discovery never replaces it.
    serverURLSource: "manual" as const,
    selfHostedMemory: memory,
    discoveryHint: null,
    memoryAppChoices: null,
    memoryConnectError: null,
  };
}

/** Store changes for a typed (or cleared) address. */
export function typedAddressState(
  url: string,
  current: {
    serverURL?: string;
    selfHostedMemory?: SelfHostedMemory | null;
  },
) {
  return {
    serverURL: url,
    serverURLSource: url ? ("manual" as const) : null,
    // Saving the same address again keeps the self-hosted choice behind it.
    selfHostedMemory: url ? selfHostedFor(current, url) : null,
    discoveryHint: null,
    memoryAppChoices: null,
    memoryConnectError: null,
  };
}

// ---- a connection waiting on the person ----

const PENDING_KEY = "pendingMemoryConnection";

export const PENDING_CONNECTION_TTL_MS = 10 * 60 * 1000;

/**
 * What the popup asked to connect. A permission prompt can close the popup, so
 * it is written to storage first and the background finishes it. Without
 * `resource` it is a typed address.
 */
export interface PendingConnection {
  url: string;
  resource?: string;
  name?: string;
  deviceSlug?: string;
  scope?: MemoryScope;
  requestedAt: number;
}

export async function savePendingConnection(
  connection: Omit<PendingConnection, "requestedAt">,
): Promise<void> {
  await browser.storage.local.set({
    [PENDING_KEY]: { ...connection, requestedAt: Date.now() },
  });
}

export async function loadPendingConnection(): Promise<PendingConnection | null> {
  const stored = await browser.storage.local.get(PENDING_KEY);
  const pending = (stored as Record<string, PendingConnection | undefined>)[
    PENDING_KEY
  ];

  if (
    typeof pending?.url !== "string" ||
    typeof pending.requestedAt !== "number" ||
    Date.now() - pending.requestedAt > PENDING_CONNECTION_TTL_MS
  ) {
    return null;
  }

  return pending;
}

export async function clearPendingConnection(): Promise<void> {
  await browser.storage.local.remove(PENDING_KEY);
}
