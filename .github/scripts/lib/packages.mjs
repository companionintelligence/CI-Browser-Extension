// The packages a run produces in .output, and which of them a GitHub release
// carries. Microsoft Edge publishing is on hold, so its package is built but not
// released. The complete source archive for Firefox review stays with the run
// and goes to Firefox Add-ons; the release carries WXT's plain source zip.

export const PREFIX = "ci-browser-extension";

export const BUILT = [
  "chrome",
  "edge",
  "firefox",
  "safari",
  "safari-mobile",
  "sources",
  "amo-sources",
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
