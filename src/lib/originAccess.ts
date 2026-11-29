/** Access to one Memory's origin, through the optional host permissions. */

import { originPattern } from "./memoryAddress";

/**
 * Ask for access to this Memory's origin. Call it straight from the click or
 * key press, before any `await`: Firefox and Safari refuse a request made after
 * one, because the user gesture is gone.
 *
 * Resolves true without asking when no optional permission covers the address
 * (a `*.localhost` developer stack), or the browser has no permissions API.
 */
export function requestOriginAccess(address: string): Promise<boolean> {
  const origin = originPattern(address);
  if (!origin || !browser.permissions?.request) {
    return Promise.resolve(true);
  }

  const refused = (error: unknown) => {
    console.warn("Permission request failed:", error);

    return false;
  };

  try {
    return Promise.resolve(
      browser.permissions.request({ origins: [origin] }),
    ).then(Boolean, refused);
  } catch (error) {
    return Promise.resolve(refused(error));
  }
}

/** Whether access to this Memory's origin has been granted. */
export async function hasOriginAccess(address: string): Promise<boolean> {
  const origin = originPattern(address);
  if (!origin || !browser.permissions?.contains) {
    return true;
  }

  try {
    return await browser.permissions.contains({ origins: [origin] });
  } catch (error) {
    console.warn("Permission check failed:", error);

    return false;
  }
}
