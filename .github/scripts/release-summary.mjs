#!/usr/bin/env node
// Writes the run summary from what the jobs actually did. A store is reported
// as submitted only when its job ran and the store accepted the submission;
// everything else says NOT PUBLISHED, FAILED or CANCELLED.
//
// STORES (default "chrome,firefox") names the stores the workflow can reach.
// RELEASE_ROWS=false leaves out the GitHub release, Edge and Safari rows.

import { addSummary, isMain, runMain } from "./lib/actions.mjs";
import { STORES } from "./release-plan.mjs";

/**
 * `plan` is what was asked of the store (skip, upload or publish). `reason` is
 * set by the store's own job when it stopped for a missing secret.
 */
export function storeOutcome({ planResult, plan, reason, result, state }) {
  if (planResult !== "success") {
    return "NOT PUBLISHED: the run stopped while planning";
  }

  if (!plan || plan === "skip") {
    return "NOT PUBLISHED: not requested";
  }

  if (result === "success") {
    return plan === "publish"
      ? `SUBMITTED, awaiting store review: ${state}`
      : `NOT PUBLISHED: ${state || "uploaded without submitting"}`;
  }

  if (result === "failure") {
    return reason
      ? `NOT PUBLISHED: ${reason}`
      : `FAILED${state ? `: ${state}` : ""}. Check the job log and the store dashboard.`;
  }

  if (result === "cancelled") {
    return "CANCELLED: check the store dashboard";
  }

  return "NOT PUBLISHED: the job did not run because an earlier job did not succeed";
}

function releaseOutcome(env) {
  if (env.PLAN_RESULT !== "success") {
    return "not created: the run stopped while planning";
  }

  if (env.GITHUB_RELEASE !== "true") {
    return "not requested";
  }

  if (env.RELEASE_RESULT === "success") {
    return `${env.RELEASE_STATE} ${env.RELEASE_URL ?? ""}`.trim();
  }

  if (env.RELEASE_RESULT === "failure") {
    return "FAILED; check the job log";
  }

  return "NOT CREATED: the job did not run";
}

function packagesOutcome(env) {
  if (env.BUILD_RESULT === "success") {
    return `Version ${env.VERSION} from commit ${(env.COMMIT ?? "").slice(0, 12)}, unsigned, in artifact \`${env.ARTIFACT}\`; error reporting ${env.ERROR_REPORTING || "unknown"}.`;
  }

  return `No packages: the build ${env.BUILD_RESULT === "failure" ? "failed" : "did not run"}.`;
}

export function summary(env) {
  const stores = (env.STORES || "chrome,firefox").split(",");
  const releaseRows = env.RELEASE_ROWS !== "false";
  const rows = [];
  const submitted = [];
  if (releaseRows) {
    rows.push(["GitHub release", releaseOutcome(env)]);
  }

  for (const store of stores) {
    const prefix = store.toUpperCase();
    const outcome = storeOutcome({
      planResult: env.PLAN_RESULT,
      plan: env[`${prefix}_PLAN`],
      reason: env[`${prefix}_REASON`],
      result: env[`${prefix}_RESULT`],
      state: env[`${prefix}_STATE`],
    });
    if (outcome.startsWith("SUBMITTED")) {
      submitted.push(STORES[store].label);
    }

    rows.push([STORES[store].label, outcome]);
  }

  if (releaseRows) {
    rows.push(
      [
        "Microsoft Edge Add-ons",
        "NOT PUBLISHED: publishing is on hold; the package is in the artifact",
      ],
      ["Safari", "NOT PUBLISHED: no upload step here; see PUBLISHING.md"],
    );
  }

  return [
    "## Release summary",
    "",
    packagesOutcome(env),
    "",
    "| Target | Outcome |",
    "|---|---|",
    ...rows.map(
      ([target, outcome]) =>
        `| ${target} | ${outcome.replaceAll("|", "\\|")} |`,
    ),
    "",
    submitted.length > 0
      ? `Submitted for store review in this run: ${submitted.join(", ")}.`
      : "**Nothing was submitted to a store in this run.**",
  ].join("\n");
}

export function run(_args, env) {
  addSummary(summary(env), env);
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
