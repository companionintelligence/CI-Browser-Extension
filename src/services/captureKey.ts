/**
 * The capture key a self-hosted Memory mints for this browser, so saving does
 * not stop when the Portal id_token expires (a refresh grant returns none).
 *
 * Bound to the Memory's address and resource, and never sent anywhere else.
 * Kept in storage.local only: never in the Redux state the popup mirrors.
 */

/** Storage key; loadUserSettings reads which Memory it is for. */
export const CAPTURE_KEY_STORAGE = "memoryCaptureKey";

/** What the extension asks for, and the most it will keep. */
const CAPTURE_SCOPE = "capture";

const MINT_TIMEOUT_MS = 10_000;

export interface CaptureKeyRecord {
  url: string;
  resource: string;
  key?: string;
  /** The Memory would not mint one, or refused it: don't ask again yet. */
  declined?: boolean;
}

export async function loadCaptureKeyRecord(): Promise<CaptureKeyRecord | null> {
  const stored = await browser.storage.local.get(CAPTURE_KEY_STORAGE);
  const record = (stored as Record<string, CaptureKeyRecord | undefined>)[
    CAPTURE_KEY_STORAGE
  ];

  return record?.url && record.resource ? record : null;
}

export async function saveCaptureKeyRecord(
  record: CaptureKeyRecord,
): Promise<void> {
  await browser.storage.local.set({ [CAPTURE_KEY_STORAGE]: record });
}

export async function clearCaptureKey(): Promise<void> {
  await browser.storage.local.remove(CAPTURE_KEY_STORAGE);
}

export function isRecordFor(
  record: CaptureKeyRecord,
  memory: { url: string; resource: string },
): boolean {
  return record.url === memory.url && record.resource === memory.resource;
}

export type MintResult =
  | { status: "minted"; key: string }
  | { status: "declined" }
  | { status: "retry" };

/**
 * `POST <memory>/api/keys` with the addressed id_token, asking for a
 * capture-only key. A Memory that doesn't allow that answers 4xx: "declined",
 * and the id_token stays the credential.
 */
export async function mintCaptureKey(
  serverURL: string,
  idToken: string,
  name: string,
): Promise<MintResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MINT_TIMEOUT_MS);

  try {
    const response = await fetch(`${serverURL.replace(/\/+$/, "")}/api/keys`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      // `sign_in` lets a password change or "Sign out everywhere" revoke it.
      body: JSON.stringify({ name, scopes: [CAPTURE_SCOPE], sign_in: true }),
      // The token is the credential; no Memory session cookie goes with it.
      credentials: "omit",
      // Never carry the token on to wherever a redirect points.
      redirect: "error",
      signal: controller.signal,
    });

    if ([400, 401, 403, 404, 405, 422].includes(response.status)) {
      return { status: "declined" };
    }

    if (!response.ok) {
      return { status: "retry" };
    }

    const body = (await response.json()) as {
      key?: unknown;
      scopes?: unknown;
    };

    // Never hold more than a capture key, whatever the server handed back.
    if (
      typeof body.key !== "string" ||
      !body.key ||
      (Array.isArray(body.scopes) &&
        (body.scopes.length !== 1 || body.scopes[0] !== CAPTURE_SCOPE))
    ) {
      return { status: "declined" };
    }

    return { status: "minted", key: body.key };
  } catch (error) {
    console.warn("Capture key request failed:", error);

    return { status: "retry" };
  } finally {
    clearTimeout(timeout);
  }
}
