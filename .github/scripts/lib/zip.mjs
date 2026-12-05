// Read zip files with the `unzip` that ships on the runners and on developer
// machines, so these scripts need no dependencies of their own.

import { execFileSync } from "node:child_process";

const MAX_BUFFER = 512 * 1024 * 1024;

function unzip(args) {
  return execFileSync("unzip", args, {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
}

export function zipEntries(zipPath) {
  return unzip(["-Z1", zipPath]).split("\n").filter(Boolean);
}

/** The text of every entry matching `entry`, which may use unzip's wildcards. */
export function zipText(zipPath, entry) {
  return unzip(["-p", zipPath, entry]);
}

export function zipJson(zipPath, entry) {
  return JSON.parse(zipText(zipPath, entry));
}
