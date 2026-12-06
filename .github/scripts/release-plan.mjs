#!/usr/bin/env node
// Decides what a release run will do, from its inputs. It is told only whether
// each store secret is set, never a value.
//
//   node release-plan.mjs           the plan job: what the run was asked to do
//   node release-plan.mjs ready <chrome|firefox>
//                                   a store job, as it starts: are its secrets set?
//
// A store the run was not asked to touch is "skip"; one it was asked to touch is
// "upload" or "publish". When some of that store's secrets are not set, the plan
// says so with a warning and a reason, but the plan is not what stops the store:
// its job checks the secrets again when it starts. Whether they are set is then
// read at that moment, so after a secret is added, "Re-run failed jobs" reaches
// the store, where a result copied from the plan would still say "blocked".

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

/**
 * What was asked of a store: its state is "skip", "upload" or "publish". The
 * reason is empty unless a secret is not set, and then it names the missing ones.
 */
export function planStore(store, requested, env) {
  const action = ACTIONS[requested ?? ""];
  if (!action) {
    throw new Error(
      `Unknown ${STORES[store].label} choice "${requested}": use none, upload or publish.`,
    );
  }

  if (action === "skip") {
    return { state: "skip", reason: "" };
  }

  const { secrets } = STORES[store];
  const missing = secrets.filter((name) => env[`HAS_${name}`] !== "true");
  if (missing.length === 0) {
    return { state: action, reason: "" };
  }

  const partial =
    missing.length < secrets.length ? " (partially configured)" : "";

  return {
    state: action,
    reason: `${action} was requested, but these secrets are not set${partial}: ${missing.join(", ")}`,
  };
}

/**
 * A store's job runs this as it starts, with the secrets as they are now. It
 * stops the job, before anything is downloaded or sent, when one is not set, and
 * leaves the reason as an output for the run summary.
 */
export function checkStore(store, env) {
  if (!STORES[store]) {
    throw new Error(`Unknown store "${store}": use chrome or firefox.`);
  }

  // ACTION is the plan's state for the store: skip, upload or publish.
  const { label } = STORES[store];
  const { state, reason } = planStore(
    store,
    env.ACTION === "skip" ? "none" : env.ACTION,
    env,
  );
  if (state === "skip") {
    throw new Error(`${label} was not requested for this run.`);
  }

  setOutput("reason", reason, env);
  if (reason) {
    throw new Error(`Nothing was sent to ${label}: ${reason}.`);
  }

  console.log(`${label}: ${state}, with every secret set.`);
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

  const what =
    result.state === "upload"
      ? `upload the ${STORES[store].label} package without submitting it`
      : "upload and submit for review";

  return result.reason
    ? `${what}. Its job will stop unless the secrets are set when it starts: ${result.reason}`
    : what;
}

export function run(args, env) {
  if (args[0] === "ready") {
    checkStore(args[1], env);

    return;
  }

  const result = plan(env);
  setOutput("release_tag", result.releaseTag, env);
  setOutput("github_release", String(result.githubRelease), env);
  for (const store of ["chrome", "firefox"]) {
    setOutput(store, result[store].state, env);
    if (result[store].reason) {
      annotate(
        "warning",
        `${STORES[store].label}: ${result[store].reason}. Its job stops unless they are set when it starts.`,
      );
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
