#!/usr/bin/env node
// Checks the version of the source being packaged and names the run's artifact.
// Runs in the source directory. With RELEASE_TAG set, package.json must name the
// tag's version. The artifact name carries the run and the attempt, so a later
// job can only take what its own build produced.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { isMain, runMain, setOutput } from "./lib/actions.mjs";
import { parseReleaseTag } from "./lib/version.mjs";

export function releaseVersion({ packageVersion, releaseTag }) {
  // Store archives may have a fourth component, but new builds use X.Y.Z.
  const version = parseReleaseTag(`v${packageVersion}`);
  if (releaseTag && parseReleaseTag(releaseTag) !== version) {
    throw new Error(
      `Tag ${releaseTag} does not match package version ${version}.`,
    );
  }

  return version;
}

export function artifactName({ version, releaseTag, runId, attempt }) {
  const label = releaseTag ? "" : "-dry-run";

  return `extension-${version}-unsigned${label}-run-${runId}-${attempt}`;
}

export function run(_args, env, options = {}) {
  const exec = options.exec ?? execFileSync;
  const manifest = JSON.parse(
    options.packageJson ?? readFileSync("package.json", "utf8"),
  );
  const releaseTag = (env.RELEASE_TAG ?? "").trim();
  const version = releaseVersion({
    packageVersion: manifest.version,
    releaseTag,
  });
  const commit = String(
    exec("git", ["rev-parse", "HEAD"], { encoding: "utf8" }),
  ).trim();

  setOutput("version", version, env);
  setOutput("commit", commit, env);
  setOutput(
    "artifact",
    artifactName({
      version,
      releaseTag,
      runId: env.GITHUB_RUN_ID ?? "local",
      attempt: env.GITHUB_RUN_ATTEMPT ?? "1",
    }),
    env,
  );
  console.log(
    `Packaging version ${version} from ${commit}${releaseTag ? ` (${releaseTag})` : " (dry run)"}.`,
  );
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
