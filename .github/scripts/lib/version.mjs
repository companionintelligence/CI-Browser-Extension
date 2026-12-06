// Versions the release workflows accept. A release tag is vMAJOR.MINOR.PATCH and
// must name the version in package.json, which becomes the manifest version.
// Chrome takes one to four numbers from 0 to 65535 without leading zeros, and
// refuses a version that is all zeros.
// https://developer.chrome.com/docs/extensions/reference/manifest/version

const NUMBER = "(?:0|[1-9]\\d{0,4})";
const STORE_VERSION = new RegExp(`^${NUMBER}(?:\\.${NUMBER}){0,3}$`);
const RELEASE_TAG = new RegExp(`^v(${NUMBER}\\.${NUMBER}\\.${NUMBER})$`);

export function checkStoreVersion(version) {
  const text = String(version ?? "");
  const parts = text.split(".").map(Number);
  if (
    !STORE_VERSION.test(text) ||
    parts.some((part) => part > 65535) ||
    parts.every((part) => part === 0)
  ) {
    throw new Error(
      `Version "${text}" cannot be published: stores take one to four numbers from 0 to 65535 without leading zeros.`,
    );
  }

  return text;
}

/** "v1.6.4" -> "1.6.4". Throws for anything that is not a release tag. */
export function parseReleaseTag(tag) {
  const match = RELEASE_TAG.exec(String(tag ?? ""));
  if (!match) {
    throw new Error(
      `Release tag "${tag}" must use the vMAJOR.MINOR.PATCH form without leading zeros (for example v1.6.4).`,
    );
  }

  return checkStoreVersion(match[1]);
}
