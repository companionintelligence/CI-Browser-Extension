#!/usr/bin/env node
// Decides what a release run will do, from its inputs and from which store
// secrets exist. It is told only whether each secret is set, never a value.
//
// A store the run was not asked to touch is "skip". A store it was asked to
// touch is "upload" or "publish" when every secret is set, and "blocked"
// otherwise: the packages are still built, and that store's job fails.

import {
  addSummary,
  annotate,
  isMain,
  runMain,
  setOutput,
} from "./lib/actions.mjs";
import {
  SECRET_NAMES as CHROME_SECRETS,
  PUBLISH_TYPES,
} from "./chrome-web-store.mjs";
import { SECRET_NAMES as FIREFOX_SECRETS } from "./firefox-add-ons.mjs";
import { parseReleaseTag } from "./lib/version.mjs";

export const STORES = {
  chrome: { label: "Chrome Web Store", secrets: CHROME_SECRETS },
  firefox: { label: "Firefox Add-ons", secrets: FIREFOX_SECRETS },
};

const ACTIONS = {
  "": "skip",
  none: "skip",
  check: "skip",
  upload: "upload",
  publish: "publish",
};

export function planStore(store, requested, env) {
  const action = ACTIONS[requested ?? ""];
  if (!action) {
    throw new Error(
      `Unknown ${STORES[store].label} choice "${requested}": use none, upload or publish.`,
    );
  }

  if (action === "skip") {
    return { state: "skip", reason: "not requested" };
  }

  const { secrets } = STORES[store];
  const missing = secrets.filter((name) => env[`HAS_${name}`] !== "true");
  if (missing.length === 0) {
    return { state: action, reason: "" };
  }

  const partial =
    missing.length < secrets.length ? " (partially configured)" : "";

  return {
    state: "blocked",
    reason: `${action} was requested, but these secrets are not set${partial}: ${missing.join(", ")}`,
  };
}

export function plan(env) {
  const releaseTag = (env.RELEASE_TAG ?? "").trim();
  if (releaseTag) {
    parseReleaseTag(releaseTag);
  }

  const githubRelease = env.GITHUB_RELEASE === "true";
  const publishType = env.CHROME_PUBLISH_TYPE || "default";
  if (!PUBLISH_TYPES[publishType]) {
    throw new Error(`Unknown Chrome publish type "${publishType}".`);
  }

  const chrome = planStore("chrome", env.CHROME_ACTION, env);
  const firefox = planStore("firefox", env.FIREFOX_ACTION, env);

  if (
    !releaseTag &&
    (githubRelease || chrome.state !== "skip" || firefox.state !== "skip")
  ) {
    throw new Error(
      "A GitHub release, store upload or store publication needs release_tag. Leave every choice off to build packages from the selected branch.",
    );
  }

  return { releaseTag, githubRelease, chrome, firefox };
}

function describe(store, result) {
  if (result.state === "skip") {
    return "not requested: nothing is sent to this store";
  }

  if (result.state === "blocked") {
    return `blocked: ${result.reason}`;
  }

  return result.state === "upload"
    ? `upload the ${STORES[store].label} package without submitting it`
    : "upload and submit for review";
}

export function run(_args, env) {
  const result = plan(env);
  setOutput("release_tag", result.releaseTag, env);
  setOutput("github_release", String(result.githubRelease), env);
  for (const store of ["chrome", "firefox"]) {
    setOutput(store, result[store].state, env);
    setOutput(`${store}_reason`, result[store].reason, env);
    if (result[store].state === "blocked") {
      annotate("warning", `${STORES[store].label}: ${result[store].reason}.`);
    }
  }

  addSummary(
    [
      "## Plan",
      "",
      `- Source: ${result.releaseTag ? `tag \`${result.releaseTag}\`` : "the selected branch (dry run)"}`,
      `- GitHub release: ${result.githubRelease ? "create it and attach the packages" : "not requested"}`,
      `- Chrome Web Store: ${describe("chrome", result.chrome)}`,
      `- Firefox Add-ons: ${describe("firefox", result.firefox)}`,
    ].join("\n"),
    env,
  );
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
