#!/usr/bin/env node
// Collects the packages of a build into one directory with checksums, and checks
// a downloaded copy against the checksums the build reported.
//
//   node artifacts.mjs collect --from <.output> --to <dir> --version <x.y.z> [--only a,b]
//   node artifacts.mjs verify --dir <dir> --digest <sha256 of SHA256SUMS>
//
// collect reads RELEASE_TAG, COMMIT and ERROR_REPORTING for BUILD-INFO.txt, and
// FIREFOX_PLAN (upload or publish) to know whether the run sends to Firefox
// Add-ons: only then does the review source archive join the collected packages.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { isMain, runMain, setOutput } from "./lib/actions.mjs";
import { BUILT, packageFile, REVIEW_SOURCES } from "./lib/packages.mjs";

export const SUMS = "SHA256SUMS";

/**
 * The review archive holds copies of dependencies that need an account to
 * download, and the artifact of a run in a public repository can be downloaded
 * by any signed-in GitHub account. So the archive is attached to a run only when
 * the run sends it to Firefox Add-ons; every other run builds it, to prove the
 * package rebuilds from it, and leaves it out.
 */
export function sendsToFirefox(env) {
  return env.FIREFOX_PLAN === "upload" || env.FIREFOX_PLAN === "publish";
}

export function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function checksumLines(dir, names) {
  return [...names]
    .sort()
    .map((name) => `${sha256(path.join(dir, name))}  ${name}\n`)
    .join("");
}

export function buildInfo({ version, releaseTag, commit, reporting, kinds }) {
  return [
    `Companion Intelligence browser extension ${version}`,
    `Source: ${releaseTag ? `tag ${releaseTag}` : "selected branch (dry run)"}, commit ${commit || "unknown"}`,
    `Packages: ${kinds.join(", ")}`,
    `Error reporting: ${reporting || "unknown"}`,
    "Signing: unsigned. The Chrome Web Store, Firefox Add-ons and the App Store sign what they accept.",
    ...(kinds.includes("edge")
      ? ["Microsoft Edge: the package is built; publishing is on hold."]
      : []),
    "",
  ].join("\n");
}

export function collect({ from, to, version, only }, env) {
  mkdirSync(to, { recursive: true });
  const kinds = (only ? only.split(",") : BUILT).filter(
    (kind) => kind !== REVIEW_SOURCES || sendsToFirefox(env),
  );
  const names = kinds.map((kind) => packageFile(version, kind));
  for (const name of names) {
    copyFileSync(path.join(from, name), path.join(to, name));
  }

  writeFileSync(path.join(to, SUMS), checksumLines(to, names));
  writeFileSync(
    path.join(to, "BUILD-INFO.txt"),
    buildInfo({
      version,
      releaseTag: env.RELEASE_TAG,
      commit: env.COMMIT,
      reporting: env.ERROR_REPORTING,
      kinds,
    }),
  );

  return sha256(path.join(to, SUMS));
}

export function verify({ dir, digest }) {
  const sums = path.join(dir, SUMS);
  if (sha256(sums) !== digest) {
    throw new Error("The checksum list is not the one the build reported.");
  }

  const listed = readFileSync(sums, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const match = /^([0-9a-f]{64}) {2}([^/]+)$/.exec(line);
      if (!match) {
        throw new Error(`Unreadable checksum line: ${line}`);
      }

      return { digest: match[1], name: match[2] };
    });
  for (const file of listed) {
    if (sha256(path.join(dir, file.name)) !== file.digest) {
      throw new Error(`${file.name} does not match its checksum.`);
    }
  }

  const names = new Set(listed.map((file) => file.name));
  const extra = readdirSync(dir).filter(
    (name) => name.endsWith(".zip") && !names.has(name),
  );
  if (extra.length > 0) {
    throw new Error(`Packages without a checksum: ${extra.join(", ")}.`);
  }

  return listed.length;
}

export function run(args, env) {
  const [command, ...rest] = args;
  const { values } = parseArgs({
    args: rest,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      version: { type: "string" },
      only: { type: "string" },
      dir: { type: "string" },
      digest: { type: "string" },
    },
  });
  if (command === "collect" && values.from && values.to && values.version) {
    setOutput("sums_sha256", collect(values, env), env);

    return;
  }

  if (command === "verify" && values.dir && values.digest) {
    console.log(`${verify(values)} files match the build's checksums.`);

    return;
  }

  throw new Error(
    "Usage: artifacts.mjs collect --from <dir> --to <dir> --version <v> | verify --dir <dir> --digest <sha256>",
  );
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
