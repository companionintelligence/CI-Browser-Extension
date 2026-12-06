// The packages a run produces in .output, and which of them a GitHub release
// carries. Microsoft Edge publishing is on hold, so its package is built but not
// released. The complete source archive for Firefox review is built on every run
// to prove the package rebuilds from it, but it joins the run's artifact only
// when the run sends to Firefox Add-ons (see artifacts.mjs); the release carries
// WXT's plain source zip.

export const PREFIX = "ci-browser-extension";

/** The source archive completed for Firefox review. */
export const REVIEW_SOURCES = "amo-sources";

export const BUILT = [
  "chrome",
  "edge",
  "firefox",
  "safari",
  "safari-mobile",
  "sources",
  REVIEW_SOURCES,
];

export const RELEASED = [
  "chrome",
  "firefox",
  "sources",
  "safari",
  "safari-mobile",
];

export function packageFile(version, kind) {
  return `${PREFIX}-${version}-${kind}.zip`;
}

/** Release assets are named after the tag, as earlier releases are. */
export function releaseAsset(tag, kind) {
  return `${PREFIX}-${tag}-${kind}.zip`;
}

export function releaseChecksums(tag) {
  return `${PREFIX}-${tag}-SHA256SUMS.txt`;
}
