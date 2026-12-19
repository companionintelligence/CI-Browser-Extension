/**
 * Which signature to ask CI-Portal for on a login token: ML-DSA-65 (post-
 * quantum) or, by default, Ed25519.
 *
 * Decision 6 of Companion Hub's ADR 004 ("Capture clients ask for ML-DSA-65
 * themselves"). Portal signs ML-DSA-65 when the token request carries
 * `ci_token_alg=ML-DSA-65`, on the code exchange and on every refresh. The
 * extension asks only when the Memory it sends to lists ML-DSA-65 in
 * `GET /api/health` (`portalTokenAlgs`). A Memory that does not answer, or
 * answers without the list, gets Ed25519, as before.
 *
 * A Memory in a Hub is reached through the Hub's gateway, and an older gateway
 * refuses ML-DSA-65 even when its Memory lists it. So a 401 on an ML-DSA-65
 * token marks that Memory Ed25519-only for a day (see markEd25519Only).
 */

export const ML_DSA_65 = "ML-DSA-65";
export type TokenAlg = typeof ML_DSA_65;

const ED25519_ONLY_KEY = "oidcEd25519OnlyMemories";
export const ED25519_ONLY_TTL_MS = 24 * 60 * 60 * 1000;
export const HEALTH_TIMEOUT_MS = 3_000;

/**
 * What each Memory's health said since this background started. The first
 * refresh after a restart reads it again; a sign-in always does.
 */
const healthAnswers = new Map<string, TokenAlg | null>();

function memoryKey(memoryUrl: string): string {
  return memoryUrl.replace(/\/+$/, "");
}

/** Whether a health answer lists ML-DSA-65 among Portal token algorithms. */
export function healthListsMlDsa(health: unknown): boolean {
  const algs = (health as { portalTokenAlgs?: unknown } | null)
    ?.portalTokenAlgs;

  return Array.isArray(algs) && algs.includes(ML_DSA_65);
}

/** Read the Memory's health. Any failure means Ed25519 (null), never a throw. */
async function readHealth(memoryUrl: string): Promise<TokenAlg | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${memoryKey(memoryUrl)}/api/health`, {
      credentials: "omit",
      signal: controller.signal,
    });
    if (!res.ok) {
      return null;
    }

    return healthListsMlDsa(await res.json()) ? ML_DSA_65 : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadEd25519Only(): Promise<Record<string, number>> {
  try {
    const got = await browser.storage.local.get(ED25519_ONLY_KEY);
    const map = (got as Record<string, unknown>)[ED25519_ONLY_KEY];

    return map && typeof map === "object"
      ? (map as Record<string, number>)
      : {};
  } catch {
    return {};
  }
}

/** Whether a 401 in the last 24 hours showed this Memory refuses ML-DSA-65. */
export async function isEd25519Only(memoryUrl: string): Promise<boolean> {
  const until = (await loadEd25519Only())[memoryKey(memoryUrl)];

  return typeof until === "number" && until > Date.now();
}

/** Ask this Memory for Ed25519 tokens only, for the next 24 hours. */
export async function markEd25519Only(memoryUrl: string): Promise<void> {
  const now = Date.now();
  const kept = Object.fromEntries(
    Object.entries(await loadEd25519Only()).filter(([, until]) => until > now),
  );
  kept[memoryKey(memoryUrl)] = now + ED25519_ONLY_TTL_MS;
  await browser.storage.local.set({ [ED25519_ONLY_KEY]: kept });
}

/**
 * The `ci_token_alg` to send for tokens bound for `memoryUrl`, or null for
 * none (Ed25519). `fresh` reads the health again even if it was read since
 * the background started: a sign-in asks, a refresh reuses.
 */
export async function tokenAlgFor(
  memoryUrl: string | null | undefined,
  opts: { fresh?: boolean } = {},
): Promise<TokenAlg | null> {
  if (!memoryUrl) {
    return null;
  }

  if (await isEd25519Only(memoryUrl)) {
    return null;
  }

  const key = memoryKey(memoryUrl);
  if (!opts.fresh && healthAnswers.has(key)) {
    return healthAnswers.get(key) ?? null;
  }

  const answer = await readHealth(memoryUrl);
  healthAnswers.set(key, answer);

  return answer;
}

/** The `alg` in a JWT's header, or null for anything that is not one. */
export function jwtAlg(token: string | null | undefined): string | null {
  try {
    const part = (token ?? "")
      .split(".")[0]
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const padded = part.padEnd(
      part.length + ((4 - (part.length % 4)) % 4),
      "=",
    );
    const alg = (JSON.parse(atob(padded)) as { alg?: unknown }).alg;

    return typeof alg === "string" ? alg : null;
  } catch {
    return null;
  }
}

/** Forget what health said (tests). */
export function resetTokenAlgCache(): void {
  healthAnswers.clear();
}
