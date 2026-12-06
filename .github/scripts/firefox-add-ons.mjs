#!/usr/bin/env node
// Firefox Add-ons (AMO) client for the release workflows.
//
//   node firefox-add-ons.mjs status                          check the API key (changes nothing)
//   node firefox-add-ons.mjs upload <firefox.zip>            upload and validate; submits no version
//   node firefox-add-ons.mjs publish <firefox.zip> <sources.zip>
//                                                            upload, then submit a listed version
//                                                            with its source archive
//
// Reads AMO_JWT_ISSUER and AMO_JWT_SECRET from the environment.
// https://mozilla.github.io/addons-server/topics/api/addons.html

import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { addSummary, isMain, runMain, setOutput } from "./lib/actions.mjs";
import { zipJson } from "./lib/zip.mjs";

export const API = "https://addons.mozilla.org/api/v5";
export const ADDON_ID = "@ci-browser-extension";
export const SECRET_NAMES = ["AMO_JWT_ISSUER", "AMO_JWT_SECRET"];

export function readConfig(env) {
  const missing = SECRET_NAMES.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Firefox Add-ons secrets not set: ${missing.join(", ")}.`);
  }

  return {
    issuer: env.AMO_JWT_ISSUER.trim(),
    secret: env.AMO_JWT_SECRET.trim(),
  };
}

/** AMO accepts a JWT that lives at most five minutes; one is made per request. */
export function createJwt(issuer, secret, nowMs = Date.now()) {
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const issuedAt = Math.floor(nowMs / 1000);
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: issuer,
    jti: randomUUID(),
    iat: issuedAt,
    exp: issuedAt + 60,
  })}`;
  const signature = createHmac("sha256", secret)
    .update(body)
    .digest("base64url");

  return `${body}.${signature}`;
}

async function readBody(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}

export function describeValidation(validation) {
  if (!validation) {
    return [];
  }

  const messages = (validation.messages ?? []).filter(
    (message) => message.type === "error" || message.type === "warning",
  );

  return [
    `AMO validation: ${validation.errors ?? 0} errors, ${validation.warnings ?? 0} warnings.`,
    ...messages
      .slice(0, 20)
      .map(
        (message) =>
          `  ${message.type}: ${message.message}${message.file ? ` (${message.file})` : ""}`,
      ),
  ];
}

export function createClient(config, options = {}) {
  const doFetch = options.fetch ?? fetch;
  const wait = options.wait ?? delay;
  const log = options.log ?? console.log;
  const pollMs = options.pollMs ?? 5000;
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const addon = encodeURIComponent(ADDON_ID);

  async function call(what, method, url, body) {
    const response = await doFetch(url, {
      method,
      headers: {
        Authorization: `JWT ${createJwt(config.issuer, config.secret)}`,
      },
      body,
    });
    const parsed = await readBody(response);
    if (!response.ok) {
      throw new Error(
        `Firefox Add-ons ${what} failed (HTTP ${response.status}): ${JSON.stringify(parsed)}`,
      );
    }

    return parsed;
  }

  function fileForm(fields) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      if (value?.bytes) {
        form.set(
          name,
          new Blob([value.bytes], { type: "application/zip" }),
          value.fileName,
        );
      } else {
        form.set(name, value);
      }
    }

    return form;
  }

  /** Upload a package to the listed channel and wait for AMO's validator. */
  async function upload(file) {
    let result = await call(
      "upload",
      "POST",
      `${API}/addons/upload/`,
      fileForm({ upload: file, channel: "listed" }),
    );
    const deadline = Date.now() + timeoutMs;
    while (!result.processed) {
      if (Date.now() > deadline) {
        throw new Error("Firefox Add-ons was still validating the upload.");
      }

      log("Firefox Add-ons is validating the upload.");
      await wait(pollMs);
      result = await call(
        "validation check",
        "GET",
        `${API}/addons/upload/${result.uuid}/`,
      );
    }

    for (const line of describeValidation(result.validation)) {
      log(line);
    }

    if (!result.valid) {
      throw new Error("Firefox Add-ons rejected the package in validation.");
    }

    return result.uuid;
  }

  /** Submit an uploaded package as a new listed version, with its sources. */
  function createVersion(uploadId, source) {
    return call(
      "version submission",
      "POST",
      `${API}/addons/addon/${addon}/versions/`,
      fileForm({ upload: uploadId, source }),
    );
  }

  /** The signed-in account, and whether it is an author of the listing. */
  async function status() {
    const profile = await call(
      "profile check",
      "GET",
      `${API}/accounts/profile/`,
    );
    const listing = await call(
      "listing lookup",
      "GET",
      `${API}/addons/addon/${addon}/?lang=en-US`,
    );
    const authors = listing.authors ?? [];

    return {
      account: profile.id,
      isAuthor: authors.some((author) => author.id === profile.id),
      authorIds: authors.map((author) => author.id),
      listedVersion: listing.current_version?.version ?? null,
    };
  }

  return { upload, createVersion, status };
}

function fileFrom(filePath) {
  return { bytes: readFileSync(filePath), fileName: path.basename(filePath) };
}

export async function run(args, env, options = {}) {
  const [command, packagePath, sourcesPath] = args;
  if (!["status", "upload", "publish"].includes(command)) {
    throw new Error(
      "Usage: firefox-add-ons.mjs status|upload|publish [firefox.zip] [sources.zip]",
    );
  }

  const client = createClient(readConfig(env), options);
  const log = options.log ?? console.log;

  if (command === "status") {
    const result = await client.status();
    if (!result.isAuthor) {
      throw new Error(
        `The API key belongs to account ${result.account}, which is not an author of ${ADDON_ID} (authors: ${result.authorIds.join(", ")}).`,
      );
    }

    const line = `The API key belongs to an author of ${ADDON_ID}; listed version ${result.listedVersion ?? "none"}.`;
    log(line);
    addSummary(`### Firefox Add-ons\n\n- ${line}`, env);

    return;
  }

  if (!packagePath || (command === "publish" && !sourcesPath)) {
    throw new Error(
      command === "publish"
        ? "The publish command needs the package and its source archive."
        : "The upload command needs the package.",
    );
  }

  const manifest = options.manifest ?? zipJson(packagePath, "manifest.json");
  const id = manifest.browser_specific_settings?.gecko?.id;
  if (id !== ADDON_ID) {
    throw new Error(
      `The package declares add-on ID ${id ?? "none"}, expected ${ADDON_ID}.`,
    );
  }

  const uploadId = await client.upload(fileFrom(packagePath));
  if (command === "upload") {
    setOutput(
      "state",
      `uploaded ${manifest.version} and passed validation; no version submitted`,
      env,
    );

    return;
  }

  const version = await client.createVersion(uploadId, fileFrom(sourcesPath));
  const fileStatus = version.file?.status ?? "unknown";
  log(`Submitted version ${version.version} (file status: ${fileStatus}).`);
  setOutput(
    "state",
    `submitted ${version.version ?? manifest.version} to the listed channel with its source archive (file status: ${fileStatus})`,
    env,
  );
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
