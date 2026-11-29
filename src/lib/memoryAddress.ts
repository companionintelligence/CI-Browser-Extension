/**
 * Which addresses a person's own Memory may have, and the match pattern that
 * grants the extension access to one.
 *
 * A self-hosted Memory on a CI-Portal account is an ORIGIN only
 * (scheme://host[:port]): https at a DNS name, or http/https on this
 * computer's loopback. Portal enforces that when the Memory is added; the
 * extension re-checks before it offers one.
 *
 * Relative imports only: wxt.config.ts loads this file for the manifest.
 */

import { normalizeServerUrl, parseUrl } from "../utils";

export type MemoryScope = "network" | "this-computer";

/**
 * What the popup may ask the browser for, one origin at a time, when the person
 * picks a self-hosted Memory or types an address. Nothing here is granted at
 * install.
 */
export const OPTIONAL_MEMORY_ORIGINS = [
  "https://*/*",
  "http://127.0.0.1/*",
  "http://[::1]/*",
  "http://localhost/*",
];

/** This computer, as `URL.hostname` spells it. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "[::1]",
  "localhost",
]);

/** CI-Portal's own domains, where it also issues Hub app and tunnel addresses. */
const PORTAL_ISSUED_DOMAINS = [
  "ci.computer",
  "companionintelligence.com",
  "companionintel.com",
  "ci.localhost",
];

function isIpLiteral(hostname: string): boolean {
  return hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

function isPortalAddress(url: URL, portalUrl?: string | null): boolean {
  const host = url.hostname;
  const portal = portalUrl ? parseUrl(portalUrl) : null;

  return (
    portal?.hostname === host ||
    PORTAL_ISSUED_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    )
  );
}

/**
 * A self-hosted entry's address, as its origin, or null when it breaks a rule:
 * a path, query, fragment or user name; plain http anywhere but this computer;
 * an IP address other than loopback; or one of Portal's own addresses.
 */
export function checkSelfHostedUrl(
  value: unknown,
  portalUrl?: string | null,
): { url: string; scope: MemoryScope } | null {
  if (typeof value !== "string" || /[?#]/.test(value)) {
    return null;
  }

  const parsed = parseUrl(value.trim());
  if (
    !parsed ||
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/"
  ) {
    return null;
  }

  // The Portal itself, even on a developer's loopback.
  if (portalUrl && parsed.origin === parseUrl(portalUrl)?.origin) {
    return null;
  }

  const host = parsed.hostname;
  if (LOOPBACK_HOSTS.has(host)) {
    return { url: parsed.origin, scope: "this-computer" };
  }

  if (
    parsed.protocol !== "https:" ||
    isIpLiteral(host) ||
    host.endsWith(".") ||
    isPortalAddress(parsed, portalUrl)
  ) {
    return null;
  }

  return { url: parsed.origin, scope: "network" };
}

/**
 * An address the person typed, normalized (https:// added when missing), or
 * null when it is not https — plain http is for this computer only. A path is
 * kept: a Memory may sit behind a path prefix on a reverse proxy.
 */
export function checkTypedAddress(input: string): string | null {
  const trimmed = input.trim();
  if (
    /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) &&
    !/^https?:\/\//i.test(trimmed)
  ) {
    return null;
  }

  const address = normalizeServerUrl(trimmed);
  const parsed = address ? parseUrl(address) : null;
  if (
    !parsed?.hostname ||
    parsed.username ||
    parsed.password ||
    /[?#]/.test(address)
  ) {
    return null;
  }

  const host = parsed.hostname;
  const thisComputer = LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");

  return parsed.protocol === "https:" || thisComputer ? address : null;
}

/**
 * The match pattern for an address's origin, or null when no optional
 * permission covers it. A pattern carries no port: it grants every port of the
 * host.
 */
export function originPattern(address: string): string | null {
  const parsed = parseUrl(address);
  if (!parsed) {
    return null;
  }

  if (parsed.protocol === "https:") {
    return `https://${parsed.hostname}/*`;
  }

  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return `http://${parsed.hostname}/*`;
  }

  return null;
}
