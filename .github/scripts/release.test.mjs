// Release gates, versions, the GitHub release (against a stand-in gh) and the
// run summary.
//   node --test .github/scripts/*.test.mjs

import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { collect, verify } from "./artifacts.mjs";
import {
  publishRelease,
  releaseNotes,
  stageAssets,
} from "./github-release.mjs";
import {
  BUILT,
  packageFile,
  RELEASED,
  REVIEW_SOURCES,
} from "./lib/packages.mjs";
import { checkStoreVersion, parseReleaseTag } from "./lib/version.mjs";
import { plan, run } from "./release-plan.mjs";
import { storeOutcome, summary } from "./release-summary.mjs";
import { artifactName, releaseVersion } from "./release-version.mjs";

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "release-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

const ALL_SECRETS = Object.fromEntries(
  [
    "CHROME_EXTENSION_ID",
    "CHROME_PUBLISHER_ID",
    "CHROME_CLIENT_ID",
    "CHROME_CLIENT_SECRET",
    "CHROME_REFRESH_TOKEN",
    "AMO_JWT_ISSUER",
    "AMO_JWT_SECRET",
  ].map((name) => [`HAS_${name}`, "true"]),
);

test("versions: tags must be store versions", () => {
  assert.equal(parseReleaseTag("v1.6.4"), "1.6.4");
  for (const tag of [
    "1.6.4",
    "v1.6",
    "v1.6.4-rc1",
    "v01.6.4",
    "v1.65536.0",
    "v0.0.0",
    "",
  ]) {
    assert.throws(() => parseReleaseTag(tag), tag);
  }

  assert.equal(checkStoreVersion("1.6.4.2"), "1.6.4.2");
  assert.throws(() => checkStoreVersion("1.6.4-beta"));
});

test("require bare product versions even for dry runs and label releases consistently", () => {
  for (const packageVersion of ["1.7", "1.7.1.2", "v1.7.1", "1.07.1"]) {
    assert.throws(() => releaseVersion({ packageVersion, releaseTag: "" }));
  }

  assert.match(
    releaseNotes("v1.7.1"),
    /^Companion Intelligence Browser Extension v1\.7\.1\n/,
  );
});

test("versions: a tag must match package.json; artifacts name the run and attempt", () => {
  assert.equal(
    releaseVersion({ packageVersion: "1.6.4", releaseTag: "v1.6.4" }),
    "1.6.4",
  );
  assert.equal(
    releaseVersion({ packageVersion: "1.6.4", releaseTag: "" }),
    "1.6.4",
  );
  assert.throws(
    () => releaseVersion({ packageVersion: "1.6.4", releaseTag: "v1.6.5" }),
    /does not match/,
  );
  assert.equal(
    artifactName({
      version: "1.6.4",
      releaseTag: "v1.6.4",
      runId: "9",
      attempt: "2",
    }),
    "extension-1.6.4-unsigned-run-9-2",
  );
  assert.equal(
    artifactName({
      version: "1.6.4",
      releaseTag: "",
      runId: "9",
      attempt: "1",
    }),
    "extension-1.6.4-unsigned-dry-run-run-9-1",
  );
});

test("plan: with nothing requested the run only builds", () => {
  const result = plan({ CHROME_ACTION: "none", FIREFOX_ACTION: "none" });
  assert.equal(result.githubRelease, false);
  assert.equal(result.chrome.state, "skip");
  assert.equal(result.firefox.state, "skip");
  assert.equal(
    plan({ FIREFOX_ACTION: "check", RELEASE_TAG: "v1.6.3" }).firefox.state,
    "skip",
  );
});

test("plan: anything beyond building needs a tag", () => {
  for (const env of [
    { GITHUB_RELEASE: "true" },
    { CHROME_ACTION: "upload", ...ALL_SECRETS },
    { FIREFOX_ACTION: "publish", ...ALL_SECRETS },
  ]) {
    assert.throws(() => plan(env), /needs release_tag/);
  }

  assert.throws(() => plan({ RELEASE_TAG: "main" }), /vMAJOR/);
});

test("plan: a store keeps what was asked of it, and a missing secret is a warning", () => {
  const env = {
    RELEASE_TAG: "v1.6.4",
    CHROME_ACTION: "publish",
    FIREFOX_ACTION: "upload",
  };
  const ready = plan({ ...env, ...ALL_SECRETS });
  assert.equal(ready.chrome.state, "publish");
  assert.equal(ready.chrome.reason, "");
  assert.equal(ready.firefox.state, "upload");

  // The plan does not stop a store: its job checks the secrets as it starts,
  // so a secret added after the plan is read by a re-run of that job.
  const partial = plan({
    ...env,
    ...ALL_SECRETS,
    HAS_CHROME_PUBLISHER_ID: "false",
  });
  assert.equal(partial.chrome.state, "publish");
  assert.match(
    partial.chrome.reason,
    /partially configured.*CHROME_PUBLISHER_ID/,
  );
  assert.equal(partial.firefox.reason, "");

  const none = plan(env);
  assert.equal(none.chrome.state, "publish");
  assert.doesNotMatch(none.chrome.reason, /partially/);
  assert.equal(none.firefox.state, "upload");
  assert.match(none.firefox.reason, /AMO_JWT_ISSUER, AMO_JWT_SECRET/);
});

test("ready: a store job reads its secrets as it starts", (t) => {
  const dir = scratch(t);
  const output = path.join(dir, "output");
  const env = (extra) => ({ GITHUB_OUTPUT: output, ...extra });
  const secrets = (names) =>
    Object.fromEntries(
      Object.keys(ALL_SECRETS).map((name) => [
        name,
        names.some((set) => name.endsWith(set)) ? "true" : "false",
      ]),
    );

  // The first attempt: the Chrome secrets are not set. The job stops, before
  // anything is downloaded, and leaves the reason for the run summary.
  assert.throws(
    () => run(["ready", "chrome"], env({ ACTION: "upload" })),
    /Nothing was sent to Chrome Web Store: upload was requested, but these secrets are not set: CHROME_EXTENSION_ID/,
  );
  assert.match(
    readFileSync(output, "utf8"),
    /^reason=upload was requested, but these secrets are not set/m,
  );

  // The same job after the secrets were added, with the same plan output.
  rmSync(output);
  run(["ready", "chrome"], env({ ACTION: "publish", ...ALL_SECRETS }));
  assert.equal(readFileSync(output, "utf8"), "reason=\n");

  // One store's secrets say nothing about the other's.
  assert.throws(
    () =>
      run(
        ["ready", "firefox"],
        env({
          ACTION: "publish",
          ...secrets(["CHROME_EXTENSION_ID", "CHROME_CLIENT_ID"]),
        }),
      ),
    /Nothing was sent to Firefox Add-ons.*AMO_JWT_ISSUER, AMO_JWT_SECRET/,
  );
  assert.throws(
    () => run(["ready", "firefox"], env({ ACTION: "skip", ...ALL_SECRETS })),
    /not requested/,
  );
  assert.throws(() => run(["ready", "edge"], env({})), /Unknown store/);
});

test("plan: unknown choices are refused", () => {
  assert.throws(
    () => plan({ RELEASE_TAG: "v1.6.4", CHROME_ACTION: "yes" }),
    /Unknown/,
  );
  assert.throws(() => plan({ CHROME_PUBLISH_TYPE: "now" }), /publish type/);
});

function builtPackages(dir) {
  mkdirSync(dir, { recursive: true });
  for (const kind of BUILT) {
    writeFileSync(
      path.join(dir, packageFile("1.6.4", kind)),
      `package ${kind}`,
    );
  }
}

test("artifacts: a downloaded copy must match the build's checksums", (t) => {
  const root = scratch(t);
  builtPackages(path.join(root, "output"));
  const dist = path.join(root, "dist");
  const digest = collect(
    { from: path.join(root, "output"), to: dist, version: "1.6.4" },
    { RELEASE_TAG: "v1.6.4", COMMIT: "abc", ERROR_REPORTING: "compiled in" },
  );
  assert.equal(verify({ dir: dist, digest }), BUILT.length - 1);
  assert.match(
    readFileSync(path.join(dist, "BUILD-INFO.txt"), "utf8"),
    /unsigned/,
  );
  assert.throws(
    () => verify({ dir: dist, digest: "0".repeat(64) }),
    /not the one/,
  );

  writeFileSync(path.join(dist, "extra.zip"), "x");
  assert.throws(() => verify({ dir: dist, digest }), /without a checksum/);
  rmSync(path.join(dist, "extra.zip"));

  writeFileSync(path.join(dist, packageFile("1.6.4", "firefox")), "changed");
  assert.throws(
    () => verify({ dir: dist, digest }),
    /does not match its checksum/,
  );
});

test("artifacts: the Firefox review archive joins the artifact only when the run sends to Firefox", (t) => {
  const root = scratch(t);
  builtPackages(path.join(root, "output"));
  const review = packageFile("1.6.4", REVIEW_SOURCES);
  const collected = (plan, only) => {
    const dist = path.join(
      root,
      `dist-${plan === undefined ? "unset" : plan || "empty"}-${only ? "only" : "all"}`,
    );
    const digest = collect(
      { from: path.join(root, "output"), to: dist, version: "1.6.4", only },
      { RELEASE_TAG: "v1.6.4", COMMIT: "abc", FIREFOX_PLAN: plan },
    );
    const files = readdirSync(dist);
    assert.equal(
      verify({ dir: dist, digest }),
      files.filter((name) => name.endsWith(".zip")).length,
    );
    assert.equal(
      /^Packages: .*amo-sources/m.test(
        readFileSync(path.join(dist, "BUILD-INFO.txt"), "utf8"),
      ),
      files.includes(review),
    );

    return files.includes(review);
  };

  for (const plan of [undefined, "", "skip", "check"]) {
    assert.equal(collected(plan), false, `plan ${plan}`);
  }

  for (const plan of ["upload", "publish"]) {
    assert.equal(collected(plan), true, `plan ${plan}`);
  }

  // A caller that names the archive does not get it in a run that sends nowhere.
  const only = `firefox,sources,${REVIEW_SOURCES}`;
  assert.equal(collected("skip", only), false);
  assert.equal(collected("publish", only), true);
});

/**
 * What GitHub answers for the commit of a tag. Only the full ref resolves an
 * annotated tag to its commit; `commits/tags/<tag>` is read as a commit name
 * and fails with HTTP 422 ("No commit found for SHA"), which is what a real gh
 * reports. Any other path is a failure here, so a test cannot pass against an
 * endpoint GitHub does not have.
 */
function tagLookup(args, tagCommit, repo = "o/r", tag = "v1.6.4") {
  const [, endpoint, ...rest] = args;
  if (
    endpoint === `repos/${repo}/commits/refs/tags/${tag}` &&
    rest.join(" ") === "--jq .sha"
  ) {
    return `${tagCommit}\n`;
  }

  throw Object.assign(new Error("exit 1"), {
    stderr: `gh: No commit found for SHA: ${endpoint} (HTTP 422)\n`,
  });
}

/** A stand-in gh holding one release (or none) in memory. */
function fakeGh({ release, tagCommit = "abc", assetSource }) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const [group, command] = args;
    if (group === "api") {
      return tagLookup(args, tagCommit);
    }

    if (command === "view") {
      if (!release) {
        throw Object.assign(new Error("exit 1"), {
          stderr: "release not found\n",
        });
      }

      return JSON.stringify(release);
    }

    if (command === "download") {
      const name = args[args.indexOf("--pattern") + 1];
      const to = args[args.indexOf("--dir") + 1];
      assetSource(name, path.join(to, name));
    }

    return "";
  };

  return {
    gh,
    calls,
    commands: () => calls.map((c) => c.slice(0, 2).join(" ")),
  };
}

function stagedRelease(t) {
  const root = scratch(t);
  builtPackages(path.join(root, "output"));
  const files = stageAssets({
    dir: path.join(root, "output"),
    version: "1.6.4",
    tag: "v1.6.4",
    to: path.join(root, "assets"),
  });

  return {
    root,
    files,
    args: { repo: "o/r", tag: "v1.6.4", commit: "abc", files, work: root },
  };
}

test("github release: attaches the released packages and a checksum list", (t) => {
  const { files, args } = stagedRelease(t);
  assert.deepEqual(
    files.map((file) => path.basename(file)),
    [
      ...RELEASED.map((kind) => `ci-browser-extension-v1.6.4-${kind}.zip`),
      "ci-browser-extension-v1.6.4-SHA256SUMS.txt",
    ],
  );
  const stub = fakeGh({});
  assert.match(
    publishRelease({ ...args, gh: stub.gh }),
    /created with 6 files/,
  );
  const create = stub.calls.find((c) => c[1] === "create");
  assert.ok(create.includes("--verify-tag"));
  assert.ok(!create.join(" ").includes("edge.zip"));
});

test("github release: stops if the tag moved after the build", (t) => {
  const { args } = stagedRelease(t);
  const stub = fakeGh({ tagCommit: "def" });
  assert.throws(
    () => publishRelease({ ...args, gh: stub.gh }),
    /points at def/,
  );
  assert.equal(stub.calls.length, 1);
});

test("github release: finds the commit of an annotated tag by its full ref", (t) => {
  const { args } = stagedRelease(t);
  const stub = fakeGh({});
  publishRelease({ ...args, gh: stub.gh });
  // GitHub answers `commits/tags/<tag>` with HTTP 422 for an annotated tag, and
  // every release tag of this repository is annotated.
  assert.deepEqual(stub.calls[0], [
    "api",
    "repos/o/r/commits/refs/tags/v1.6.4",
    "--jq",
    ".sha",
  ]);
  assert.throws(
    () =>
      tagLookup(
        ["api", "repos/o/r/commits/tags/v1.6.4", "--jq", ".sha"],
        "abc",
      ),
    (error) => /No commit found for SHA/.test(error.stderr),
  );
});

test("github release: a failed tag lookup creates and uploads nothing", (t) => {
  const { args } = stagedRelease(t);
  const gh = (a) => {
    if (a[0] === "api") {
      throw Object.assign(new Error("exit 1"), {
        stderr: "gh: No commit found for SHA: tags/v1.6.4 (HTTP 422)\n",
      });
    }

    throw new Error(`unexpected gh ${a.slice(0, 2).join(" ")}`);
  };

  assert.throws(() => publishRelease({ ...args, gh }), /exit 1/);
});

test("github release: adds only what an existing release lacks", (t) => {
  const { files, args } = stagedRelease(t);
  const present = files
    .slice(0, 2)
    .map((file) => ({ name: path.basename(file) }));
  const stub = fakeGh({
    release: { assets: present, isDraft: false },
    assetSource: (name, to) =>
      copyFileSync(
        files.find((f) => f.endsWith(name)),
        to,
      ),
  });
  assert.match(
    publishRelease({ ...args, gh: stub.gh }),
    /added 4 missing files/,
  );
  const upload = stub.calls.find((c) => c[1] === "upload");
  assert.equal(
    upload.filter((a) => a.endsWith(".zip") || a.endsWith(".txt")).length,
    4,
  );
  assert.ok(!upload.includes("--clobber"));
});

test("github release: never replaces a file that differs", (t) => {
  const { files, args } = stagedRelease(t);
  const stub = fakeGh({
    release: { assets: [{ name: path.basename(files[0]) }], isDraft: false },
    assetSource: (_name, to) => writeFileSync(to, "an older build"),
  });
  assert.throws(
    () => publishRelease({ ...args, gh: stub.gh }),
    /never replaced/,
  );
  assert.ok(!stub.commands().includes("release upload"));
});

test("github release: other lookup errors are not read as a missing release", (t) => {
  const { args } = stagedRelease(t);
  const gh = (a) => {
    if (a[0] === "api") {
      return tagLookup(a, "abc");
    }

    throw Object.assign(new Error("exit 1"), { stderr: "HTTP 502\n" });
  };

  assert.throws(() => publishRelease({ ...args, gh }));
});

test("summary: only a successful submission reads as submitted", () => {
  const base = {
    planResult: "success",
    reason: "",
    state: "submitted 1.6.4: PENDING_REVIEW",
  };
  assert.match(
    storeOutcome({ ...base, plan: "publish", result: "success" }),
    /^SUBMITTED, awaiting store review/,
  );
  for (const [planned, result] of [
    ["skip", "skipped"],
    ["upload", "success"],
    ["publish", "skipped"],
    ["publish", ""],
  ]) {
    assert.match(
      storeOutcome({ ...base, plan: planned, result }),
      /^NOT PUBLISHED/,
      `${planned}/${result}`,
    );
  }

  assert.match(
    storeOutcome({ ...base, plan: "publish", result: "failure" }),
    /^FAILED/,
  );
  // A store job that stopped for a missing secret says so, in its own words.
  const reason =
    "publish was requested, but these secrets are not set: AMO_JWT_SECRET";
  assert.equal(
    storeOutcome({ ...base, reason, plan: "publish", result: "failure" }),
    `NOT PUBLISHED: ${reason}`,
  );
  assert.match(
    storeOutcome({ ...base, reason, plan: "publish", result: "success" }),
    /^SUBMITTED/,
  );
  assert.match(
    storeOutcome({ ...base, plan: "publish", result: "cancelled" }),
    /^CANCELLED/,
  );
  assert.match(
    storeOutcome({ ...base, planResult: "failure", plan: "", result: "" }),
    /^NOT PUBLISHED/,
  );
});

test("summary: a build-only run says nothing was submitted", () => {
  const text = summary({
    PLAN_RESULT: "success",
    BUILD_RESULT: "success",
    VERSION: "1.6.4",
    COMMIT: "0123456789abcdef",
    CHROME_PLAN: "skip",
    FIREFOX_PLAN: "skip",
  });
  assert.match(text, /\| Chrome Web Store \| NOT PUBLISHED: not requested \|/);
  assert.match(text, /\| Firefox Add-ons \| NOT PUBLISHED: not requested \|/);
  assert.match(text, /Nothing was submitted to a store/);
  assert.match(text, /\| Safari \| NOT PUBLISHED/);
});
