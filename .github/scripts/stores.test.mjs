// Store clients against a stand-in fetch: nothing leaves the machine.
//   node --test .github/scripts/*.test.mjs

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as chrome from "./chrome-web-store.mjs";
import * as firefox from "./firefox-add-ons.mjs";

const CHROME_ENV = {
  CHROME_EXTENSION_ID: "abcdefghijklmnopabcdefghijklmnop",
  CHROME_PUBLISHER_ID: "publisher-1",
  CHROME_CLIENT_ID: "client",
  CHROME_CLIENT_SECRET: "client-secret",
  CHROME_REFRESH_TOKEN: "refresh",
};
const AMO_ENV = { AMO_JWT_ISSUER: "user:1:2", AMO_JWT_SECRET: "amo-secret" };
const ITEM = "publishers/publisher-1/items/abcdefghijklmnopabcdefghijklmnop";

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "stores-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** Answers requests in order and records them. */
function fakeFetch(responses) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, ...init });
    const next = responses.shift();
    assert.ok(next, `unexpected request: ${url}`);
    const [body, status = 200] = next;

    return new Response(JSON.stringify(body), { status });
  };

  return { fetch, calls, responses };
}

const quiet = { log: () => {}, wait: async () => {} };

function outputs(file) {
  return readFileSync(file, "utf8");
}

function chromeRun(t, command, responses, extraEnv = {}) {
  const dir = scratch(t);
  const zip = path.join(dir, "chrome.zip");
  writeFileSync(zip, "package");
  const output = path.join(dir, "output");
  writeFileSync(output, "");
  const stub = fakeFetch(responses);
  const done = chrome.run(
    [command, zip],
    { ...CHROME_ENV, ...extraEnv, GITHUB_OUTPUT: output },
    { ...quiet, fetch: stub.fetch, manifestVersion: "1.6.4" },
  );

  return { done, stub, output };
}

test("chrome: names the secrets that are missing and checks their shape", () => {
  assert.throws(
    () => chrome.readConfig({ ...CHROME_ENV, CHROME_PUBLISHER_ID: "" }),
    /CHROME_PUBLISHER_ID/,
  );
  assert.throws(
    () => chrome.readConfig({ ...CHROME_ENV, CHROME_EXTENSION_ID: "nope" }),
    /32-letter/,
  );
});

test("chrome: upload uses API V2, waits for processing and submits nothing", async (t) => {
  const { done, stub, output } = chromeRun(t, "upload", [
    [{ access_token: "token" }],
    [{ uploadState: "IN_PROGRESS" }],
    [{ lastAsyncUploadState: "SUCCEEDED" }],
  ]);
  await done;
  const [token, upload, poll] = stub.calls;
  assert.equal(token.url, chrome.TOKEN_URL);
  assert.equal(token.body.get("grant_type"), "refresh_token");
  assert.equal(upload.url, `${chrome.API}/upload/v2/${ITEM}:upload`);
  assert.equal(upload.method, "POST");
  assert.equal(upload.headers.Authorization, "Bearer token");
  assert.equal(poll.url, `${chrome.API}/v2/${ITEM}:fetchStatus`);
  assert.equal(stub.calls.length, 3);
  assert.match(
    outputs(output),
    /state=uploaded 1\.6\.4 as a draft; not submitted/,
  );
});

test("chrome: publish submits with the chosen publish type", async (t) => {
  const { done, stub, output } = chromeRun(
    t,
    "publish",
    [
      [{ access_token: "token" }],
      [{ uploadState: "SUCCEEDED", crxVersion: "1.6.4" }],
      [{ state: "PENDING_REVIEW" }],
    ],
    { CHROME_PUBLISH_TYPE: "staged" },
  );
  await done;
  const publish = stub.calls[2];
  assert.equal(publish.url, `${chrome.API}/v2/${ITEM}:publish`);
  assert.deepEqual(JSON.parse(publish.body), { publishType: "STAGED_PUBLISH" });
  assert.match(
    outputs(output),
    /state=submitted 1\.6\.4: PENDING_REVIEW \(staged/,
  );
});

test("chrome: a rejected submission fails and says the draft was uploaded", async (t) => {
  const { done, output } = chromeRun(t, "publish", [
    [{ access_token: "token" }],
    [{ uploadState: "SUCCEEDED", crxVersion: "1.6.4" }],
    [{ error: { message: "not allowed" } }, 403],
  ]);
  await assert.rejects(done, /HTTP 403.*not allowed/);
  assert.match(
    outputs(output),
    /state=uploaded 1\.6\.4 as a draft; submission failed/,
  );
});

test("chrome: refuses a package the store read as another version", async (t) => {
  const { done } = chromeRun(t, "upload", [
    [{ access_token: "token" }],
    [{ uploadState: "SUCCEEDED", crxVersion: "1.6.3" }],
  ]);
  await assert.rejects(done, /read version 1\.6\.3/);
});

test("chrome: a failed upload is not treated as uploaded", async (t) => {
  const { done, output } = chromeRun(t, "publish", [
    [{ access_token: "token" }],
    [{ uploadState: "FAILED" }],
  ]);
  await assert.rejects(done, /upload state FAILED/);
  assert.doesNotMatch(outputs(output), /state=/);
});

test("firefox: signs a short-lived token with the API secret", () => {
  const token = firefox.createJwt("issuer", "secret", 1_700_000_000_000);
  const [header, payload, signature] = token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  assert.equal(claims.iss, "issuer");
  assert.equal(claims.exp - claims.iat, 60);
  assert.equal(
    signature,
    createHmac("sha256", "secret")
      .update(`${header}.${payload}`)
      .digest("base64url"),
  );
});

function firefoxRun(t, command, responses, { id = firefox.ADDON_ID } = {}) {
  const dir = scratch(t);
  const files = ["firefox.zip", "sources.zip"].map((name) => {
    const file = path.join(dir, name);
    writeFileSync(file, name);

    return file;
  });
  const output = path.join(dir, "output");
  writeFileSync(output, "");
  const stub = fakeFetch(responses);
  const done = firefox.run(
    [command, ...files],
    { ...AMO_ENV, GITHUB_OUTPUT: output },
    {
      ...quiet,
      fetch: stub.fetch,
      manifest: {
        version: "1.6.4",
        browser_specific_settings: { gecko: { id } },
      },
    },
  );

  return { done, stub, output };
}

test("firefox: upload validates and submits no version", async (t) => {
  const { done, stub, output } = firefoxRun(t, "upload", [
    [{ uuid: "u1", processed: false }, 201],
    [{ uuid: "u1", processed: true, valid: true }],
  ]);
  await done;
  assert.equal(stub.calls[0].url, `${firefox.API}/addons/upload/`);
  assert.equal(stub.calls[0].body.get("channel"), "listed");
  assert.match(stub.calls[0].headers.Authorization, /^JWT /);
  assert.equal(stub.calls[1].url, `${firefox.API}/addons/upload/u1/`);
  assert.equal(stub.calls.length, 2);
  assert.match(outputs(output), /no version submitted/);
});

test("firefox: publish submits the version with its source archive", async (t) => {
  const { done, stub, output } = firefoxRun(t, "publish", [
    [{ uuid: "u1", processed: true, valid: true }, 201],
    [{ version: "1.6.4", file: { status: "unreviewed" } }, 201],
  ]);
  await done;
  const create = stub.calls[1];
  assert.equal(
    create.url,
    `${firefox.API}/addons/addon/%40ci-browser-extension/versions/`,
  );
  assert.equal(create.body.get("upload"), "u1");
  assert.equal(create.body.get("source").name, "sources.zip");
  assert.match(
    outputs(output),
    /submitted 1\.6\.4 to the listed channel with its source archive/,
  );
});

test("firefox: an invalid package is not submitted", async (t) => {
  const { done, stub } = firefoxRun(t, "publish", [
    [
      {
        uuid: "u1",
        processed: true,
        valid: false,
        validation: { errors: 1, messages: [] },
      },
      201,
    ],
  ]);
  await assert.rejects(done, /rejected the package/);
  assert.equal(stub.calls.length, 1);
});

test("firefox: another add-on's package is refused before any request", async (t) => {
  const { done, stub } = firefoxRun(t, "publish", [], { id: "someone@else" });
  await assert.rejects(done, /expected @ci-browser-extension/);
  assert.equal(stub.calls.length, 0);
});

test("firefox: the credential check requires an author of the listing", async () => {
  const ok = fakeFetch([[{ id: 7 }], [{ authors: [{ id: 7 }] }]]);
  await firefox.run(["status"], AMO_ENV, { ...quiet, fetch: ok.fetch });
  const other = fakeFetch([[{ id: 8 }], [{ authors: [{ id: 7 }] }]]);
  await assert.rejects(
    firefox.run(["status"], AMO_ENV, { ...quiet, fetch: other.fetch }),
    /not an author/,
  );
});
