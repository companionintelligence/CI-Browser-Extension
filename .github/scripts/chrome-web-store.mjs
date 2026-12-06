#!/usr/bin/env node
// Chrome Web Store API V2 client for the release workflows.
//
//   node chrome-web-store.mjs status                 read the item's state (changes nothing)
//   node chrome-web-store.mjs upload <package.zip>   upload a new draft package; submits nothing
//   node chrome-web-store.mjs publish <package.zip>  upload, then submit it for review
//
// Reads CHROME_CLIENT_ID, CHROME_CLIENT_SECRET, CHROME_REFRESH_TOKEN,
// CHROME_PUBLISHER_ID and CHROME_EXTENSION_ID from the environment.
// CHROME_PUBLISH_TYPE is "default" (publish as soon as it is approved) or
// "staged" (hold the approved version until someone publishes it).
// https://developer.chrome.com/docs/webstore/using-api

import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import {
  addSummary,
  isMain,
  mask,
  runMain,
  setOutput,
} from "./lib/actions.mjs";
import { zipJson } from "./lib/zip.mjs";

export const API = "https://chromewebstore.googleapis.com";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

export const SECRET_NAMES = [
  "CHROME_EXTENSION_ID",
  "CHROME_PUBLISHER_ID",
  "CHROME_CLIENT_ID",
  "CHROME_CLIENT_SECRET",
  "CHROME_REFRESH_TOKEN",
];

// The reference pages spell the upload states both with and without the prefix.
const UPLOAD_PENDING = new Set(["IN_PROGRESS", "UPLOAD_IN_PROGRESS"]);
const UPLOAD_DONE = new Set(["SUCCEEDED", "UPLOAD_SUCCEEDED"]);

// States a submission can be in and still count as accepted by the store.
const SUBMITTED = new Set([
  "PENDING_REVIEW",
  "STAGED",
  "PUBLISHED",
  "PUBLISHED_TO_TESTERS",
]);

export const PUBLISH_TYPES = {
  default: "DEFAULT_PUBLISH",
  staged: "STAGED_PUBLISH",
};

export function readConfig(env) {
  const missing = SECRET_NAMES.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Chrome Web Store secrets not set: ${missing.join(", ")}.`);
  }

  const config = {
    extensionId: env.CHROME_EXTENSION_ID.trim(),
    publisherId: env.CHROME_PUBLISHER_ID.trim(),
    clientId: env.CHROME_CLIENT_ID.trim(),
    clientSecret: env.CHROME_CLIENT_SECRET.trim(),
    refreshToken: env.CHROME_REFRESH_TOKEN.trim(),
  };

  if (!/^[a-p]{32}$/.test(config.extensionId)) {
    throw new Error(
      "CHROME_EXTENSION_ID is not a 32-letter Chrome item ID (letters a to p).",
    );
  }

  if (!/^[A-Za-z0-9_-]+$/.test(config.publisherId)) {
    throw new Error(
      "CHROME_PUBLISHER_ID must be the publisher ID shown in the Developer Dashboard.",
    );
  }

  return config;
}

async function readBody(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}

function describeFailure(body) {
  const message =
    body?.error?.message ?? body?.error_description ?? body?.error ?? body?.raw;
  const details = body?.error?.details
    ? ` ${JSON.stringify(body.error.details)}`
    : "";

  return `${typeof message === "string" ? message : JSON.stringify(message)}${details}`;
}

export function createClient(config, options = {}) {
  const doFetch = options.fetch ?? fetch;
  const wait = options.wait ?? delay;
  const log = options.log ?? console.log;
  const pollMs = options.pollMs ?? 5000;
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const item = `publishers/${config.publisherId}/items/${config.extensionId}`;
  let accessToken = null;

  async function token() {
    if (accessToken) {
      return accessToken;
    }

    const response = await doFetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const body = await readBody(response);
    if (!response.ok || !body.access_token) {
      throw new Error(
        `Google rejected the Chrome OAuth credentials (HTTP ${response.status}): ${describeFailure(body)}`,
      );
    }

    accessToken = body.access_token;
    mask(accessToken);

    return accessToken;
  }

  async function call(what, method, url, init = {}) {
    const response = await doFetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${await token()}`,
        ...init.headers,
      },
      body: init.body,
    });
    const body = await readBody(response);
    if (!response.ok) {
      throw new Error(
        `Chrome Web Store ${what} failed (HTTP ${response.status}): ${describeFailure(body)}`,
      );
    }

    return body;
  }

  function fetchStatus() {
    return call("status check", "GET", `${API}/v2/${item}:fetchStatus`);
  }

  /** Upload a package as the item's draft and wait until the store has read it. */
  async function upload(bytes, expectedVersion) {
    const result = await call(
      "upload",
      "POST",
      `${API}/upload/v2/${item}:upload`,
      { headers: { "Content-Type": "application/zip" }, body: bytes },
    );
    let state = result.uploadState;
    let version = result.crxVersion;
    const deadline = Date.now() + timeoutMs;
    while (UPLOAD_PENDING.has(state)) {
      if (Date.now() > deadline) {
        throw new Error("Chrome Web Store was still processing the upload.");
      }

      log("Chrome Web Store is processing the upload.");
      await wait(pollMs);
      const status = await fetchStatus();
      state = status.lastAsyncUploadState;
    }

    if (!UPLOAD_DONE.has(state)) {
      throw new Error(
        `Chrome Web Store did not accept the package (upload state ${state ?? "missing"}).`,
      );
    }

    version ??= expectedVersion;
    if (expectedVersion && version !== expectedVersion) {
      throw new Error(
        `Chrome Web Store read version ${version} from the package, expected ${expectedVersion}.`,
      );
    }

    return { version };
  }

  /** Submit the uploaded draft for review. */
  async function publish(publishType) {
    const result = await call("publish", "POST", `${API}/v2/${item}:publish`, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publishType }),
    });
    for (const warning of result.warningInfo?.warnings ?? []) {
      log(
        `Chrome Web Store warning: ${warning.reason}: ${warning.description}`,
      );
    }

    if (!SUBMITTED.has(result.state)) {
      throw new Error(
        `Chrome Web Store did not take the submission (state ${result.state ?? "missing"}).`,
      );
    }

    return { state: result.state };
  }

  return { fetchStatus, upload, publish };
}

function revisionText(revision) {
  if (!revision) {
    return "none";
  }

  const versions = (revision.distributionChannels ?? [])
    .map((channel) => channel.crxVersion)
    .filter(Boolean);

  return `${revision.state ?? "unknown state"}${versions.length > 0 ? ` (${versions.join(", ")})` : ""}`;
}

export function describeStatus(status) {
  const lines = [
    `Published: ${revisionText(status.publishedItemRevisionStatus)}`,
    `Submitted: ${revisionText(status.submittedItemRevisionStatus)}`,
  ];
  if (status.takenDown) {
    lines.push("The item is taken down for a policy violation.");
  }

  if (status.warned) {
    lines.push("The item has an open policy warning.");
  }

  return lines;
}

export async function run(args, env, options = {}) {
  const [command, zipPath] = args;
  if (!["status", "upload", "publish"].includes(command)) {
    throw new Error(
      "Usage: chrome-web-store.mjs status|upload|publish [package.zip]",
    );
  }

  const publishType =
    PUBLISH_TYPES[env.CHROME_PUBLISH_TYPE?.trim() || "default"];
  if (command === "publish" && !publishType) {
    throw new Error('CHROME_PUBLISH_TYPE must be "default" or "staged".');
  }

  const client = createClient(readConfig(env), options);
  const log = options.log ?? console.log;

  if (command === "status") {
    const lines = describeStatus(await client.fetchStatus());
    for (const line of lines) {
      log(line);
    }

    addSummary(
      ["### Chrome Web Store item", "", ...lines.map((l) => `- ${l}`)].join(
        "\n",
      ),
      env,
    );

    return;
  }

  if (!zipPath) {
    throw new Error(`The ${command} command needs a package.`);
  }

  const expected =
    options.manifestVersion ?? zipJson(zipPath, "manifest.json").version;
  const { version } = await client.upload(readFileSync(zipPath), expected);
  log(`Uploaded version ${version} as the draft package.`);

  if (command === "upload") {
    setOutput(
      "state",
      `uploaded ${version} as a draft; not submitted for review`,
      env,
    );

    return;
  }

  // The upload stands even if the submission fails, so say so first.
  setOutput("state", `uploaded ${version} as a draft; submission failed`, env);
  const { state } = await client.publish(publishType);
  log(`Submitted version ${version}: ${state}.`);
  setOutput(
    "state",
    `submitted ${version}: ${state}${publishType === "STAGED_PUBLISH" ? " (staged: publish it in the dashboard after approval)" : ""}`,
    env,
  );
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
