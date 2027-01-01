#!/usr/bin/env node
// Creates the GitHub release for a tag, or adds what an existing one lacks. A
// release file is never replaced: if one differs from this build, the run stops
// without uploading anything. A GitHub release sends nothing to a store.
//
//   node github-release.mjs --dir <artifact directory>
//
// Reads RELEASE_TAG, VERSION, COMMIT and GITHUB_REPOSITORY; gh reads GH_TOKEN.

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  addSummary,
  annotate,
  isMain,
  runMain,
  setOutput,
} from "./lib/actions.mjs";
import {
  packageFile,
  RELEASED,
  releaseAsset,
  releaseChecksums,
} from "./lib/packages.mjs";
import { parseReleaseTag } from "./lib/version.mjs";
import { checksumLines, sha256 } from "./artifacts.mjs";

// Keep the existing store identities and download filenames. GitHub uses the
// product name from the README so a release is identifiable outside this repo.
const releaseTitle = (tag) => `Companion Intelligence Browser Extension ${tag}`;

export function releaseNotes(tag) {
  const file = (kind) => `\`${releaseAsset(tag, kind)}\``;

  return [
    releaseTitle(tag),
    "",
    "| File | Use |",
    "|---|---|",
    `| ${file("chrome")} | Chrome Web Store |`,
    `| ${file("firefox")} | Firefox Add-ons |`,
    `| ${file("sources")} | Source of the Firefox package. What the release workflow submits to Firefox Add-ons for review is this archive completed with the dependencies that need an account to download. |`,
    `| ${file("safari")} | Safari web extension for macOS (manifest version 2) |`,
    `| ${file("safari-mobile")} | Safari web extension for iOS (manifest version 3) |`,
    `| \`${releaseChecksums(tag)}\` | Checksums |`,
    "",
    "Safari has no upload step here: wrap the bundle with `xcrun safari-web-extension-converter` and submit it from Xcode, or use the Safari Web Extension Packager in App Store Connect.",
    "",
    "This release does not publish anything to a store. Store uploads and submissions are separate choices of the release workflow, and each run's summary records what happened.",
    "",
  ].join("\n");
}

/** Copies the released packages into `to` under their release names. */
export function stageAssets({ dir, version, tag, to }) {
  mkdirSync(to, { recursive: true });
  const names = RELEASED.map((kind) => {
    const name = releaseAsset(tag, kind);
    copyFileSync(
      path.join(dir, packageFile(version, kind)),
      path.join(to, name),
    );

    return name;
  });
  const sums = releaseChecksums(tag);
  writeFileSync(path.join(to, sums), checksumLines(to, names));

  return [...names, sums].map((name) => path.join(to, name));
}

function findRelease(gh, repo, tag) {
  try {
    return JSON.parse(
      gh(["release", "view", tag, "--repo", repo, "--json", "assets,isDraft"]),
    );
  } catch (error) {
    if (
      /release not found|HTTP 404/i.test(
        `${error.stderr ?? ""} ${error.message}`,
      )
    ) {
      return null;
    }

    throw error;
  }
}

export function publishRelease({ gh, repo, tag, commit, files, work }) {
  // The full ref: GitHub resolves an annotated tag to the commit it points at.
  // `commits/tags/<tag>` is read as a commit name and fails with HTTP 422.
  const tagCommit = gh([
    "api",
    `repos/${repo}/commits/refs/tags/${tag}`,
    "--jq",
    ".sha",
  ]).trim();
  if (tagCommit !== commit) {
    throw new Error(
      `Tag ${tag} points at ${tagCommit}, not at the commit that was built (${commit}).`,
    );
  }

  const existing = findRelease(gh, repo, tag);
  if (!existing) {
    const notes = path.join(work, "notes.md");
    writeFileSync(notes, releaseNotes(tag));
    gh([
      "release",
      "create",
      tag,
      ...files,
      "--repo",
      repo,
      "--verify-tag",
      "--title",
      releaseTitle(tag),
      "--notes-file",
      notes,
    ]);

    return `created with ${files.length} files`;
  }

  const present = new Set(existing.assets.map((asset) => asset.name));
  const downloads = path.join(work, "existing");
  mkdirSync(downloads, { recursive: true });
  const missing = [];
  const different = [];
  for (const file of files) {
    const name = path.basename(file);
    if (!present.has(name)) {
      missing.push(file);
      continue;
    }

    gh([
      "release",
      "download",
      tag,
      "--repo",
      repo,
      "--pattern",
      name,
      "--dir",
      downloads,
    ]);
    if (sha256(path.join(downloads, name)) !== sha256(file)) {
      different.push(name);
    }
  }

  if (different.length > 0) {
    throw new Error(
      `Release ${tag} already holds different files (${different.join(", ")}). Release files are never replaced, and nothing was uploaded. Release a new version instead.`,
    );
  }

  if (missing.length > 0) {
    gh(["release", "upload", tag, ...missing, "--repo", repo]);
  }

  if (existing.isDraft) {
    annotate("warning", `Release ${tag} is still a draft.`);
  }

  return missing.length > 0
    ? `added ${missing.length} missing files to the existing release`
    : "already holds these files; nothing was uploaded";
}

export function run(args, env, options = {}) {
  const { values } = parseArgs({ args, options: { dir: { type: "string" } } });
  const { RELEASE_TAG: tag, VERSION: version, COMMIT: commit } = env;
  const repo = env.GITHUB_REPOSITORY;
  if (!values.dir || !tag || !version || !commit || !repo) {
    throw new Error(
      "Usage: github-release.mjs --dir <dir>, with RELEASE_TAG, VERSION, COMMIT and GITHUB_REPOSITORY set.",
    );
  }

  if (parseReleaseTag(tag) !== version) {
    throw new Error(`Tag ${tag} does not match the built version ${version}.`);
  }

  const gh =
    options.gh ??
    ((argv) =>
      execFileSync("gh", argv, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      }));
  const work = mkdtempSync(path.join(os.tmpdir(), "github-release-"));
  try {
    const files = stageAssets({
      dir: values.dir,
      version,
      tag,
      to: path.join(work, "assets"),
    });
    const state = publishRelease({ gh, repo, tag, commit, files, work });
    const url = gh([
      "release",
      "view",
      tag,
      "--repo",
      repo,
      "--json",
      "url",
      "--jq",
      ".url",
    ]).trim();
    setOutput("state", state, env);
    setOutput("url", url, env);
    addSummary(`- GitHub release ${tag}: ${state}. ${url}`, env);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
