// The source archive for Firefox review and the package checks. Uses the zip and
// unzip tools; yarn is stood in for.
//   node --test .github/scripts/*.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { zipEntries, zipText } from "./lib/zip.mjs";
import * as sources from "./source-archive.mjs";
import { manifestProblems, sourceProblems } from "./verify-packages.mjs";

const LOCK = `# yarn
__metadata:
  version: 8
  cacheKey: 10c0

"@scope/private@npm:^1.0.0":
  version: 1.0.0
  resolution: "@scope/private@npm:1.0.0::__archiveUrl=https%3A%2F%2Fnpm.pkg.github.com%2Fdownload%2F%40scope%2Fprivate%2F1.0.0%2Fabc"

"left-pad@npm:^1.3.0":
  version: 1.3.0
  resolution: "left-pad@npm:1.3.0"

"mirrored@npm:^2.0.0":
  version: 2.0.0
  resolution: "mirrored@npm:2.0.0::__archiveUrl=https%3A%2F%2Fexample.org%2Fmirrored.tgz"
`;
const ADDRESS = `https://${"a".repeat(32)}@o1.ingest.us.sentry.io/42`;

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "packages-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return dir;
}

function makeZip(dir, name, files) {
  const root = path.join(dir, `${name}.d`);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }

  const out = path.join(dir, name);
  execFileSync("zip", ["-q", "-r", out, "."], { cwd: root });

  return out;
}

test("source archive: finds the GitHub Packages dependencies in yarn.lock", () => {
  assert.deepEqual(sources.lockedPrivatePackages(LOCK), [
    { ident: "@scope/private", version: "1.0.0" },
  ]);
  assert.equal(sources.lockCacheKey(LOCK), "10c0");
});

test("source archive: names cached archives as a project cache without a mirror does", () => {
  assert.equal(
    sources.cacheEntryName(
      "/c/@scope-private-npm-1.0.0-0123456789-10c0.zip",
      "10c0",
    ),
    "@scope-private-npm-1.0.0-0123456789-10c0.zip",
  );
  assert.equal(
    sources.cacheEntryName(
      "/c/@scope-private-npm-1.0.0-0123456789-fedcba9876.zip",
      "10c0",
    ),
    "@scope-private-npm-1.0.0-0123456789-10c0.zip",
  );
  assert.throws(() => sources.cacheEntryName("/c/odd.tgz", "10c0"));
  assert.throws(
    () =>
      sources.cacheArchives("", [
        { ident: "@scope/private", version: "1.0.0" },
      ]),
    /No cached archive/,
  );
});

test("source archive: settings make Yarn read the archive's cache", () => {
  const yarnrc = sources.reviewerYarnrc(
    "nodeLinker: node-modules\nenableGlobalCache: true\n",
  );
  assert.match(yarnrc, /^nodeLinker: node-modules$/m);
  assert.equal(yarnrc.match(/enableGlobalCache/g).length, 1);
  assert.match(yarnrc, /^enableGlobalCache: false$/m);
  assert.match(yarnrc, /^enableMirror: false$/m);
});

test("source archive: reads the reporting address compiled into a package", () => {
  assert.deepEqual(
    sources.reportingAddresses(`init({dsn:"${ADDRESS}"}); x("${ADDRESS}")`),
    [ADDRESS],
  );
  assert.deepEqual(
    sources.reportingAddresses('fetch("https://ci.computer/a/1")'),
    [],
  );
});

function project(t) {
  const dir = scratch(t);
  const root = path.join(dir, "project");
  mkdirSync(root);
  writeFileSync(path.join(root, "yarn.lock"), LOCK);
  writeFileSync(path.join(root, ".yarnrc.yml"), "nodeLinker: node-modules\n");
  writeFileSync(path.join(root, ".gitignore"), "node_modules\n.yarn/\n");
  const cached = path.join(dir, "@scope-private-npm-1.0.0-0123456789-10c0.zip");
  writeFileSync(cached, "cached");
  const exec = (command, args, options) => {
    if (command === "yarn") {
      return `${JSON.stringify({
        value:
          "@scope/private@npm:1.0.0::__archiveUrl=https%3A%2F%2Fnpm.pkg.github.com%2Fx",
        children: { Cache: { Path: cached } },
      })}\n`;
    }

    return execFileSync(command, args, options);
  };

  return { dir, root, exec };
}

function buildArchive(t, bundle, allowed = ["@scope/private"]) {
  const { dir, root, exec } = project(t);
  const plain = makeZip(dir, "sources.zip", {
    "package.json": "{}",
    "yarn.lock": LOCK,
  });
  const firefox = makeZip(dir, "firefox.zip", {
    "background.js": bundle,
    "chunks/popup.js": "",
  });
  const out = path.join(dir, "amo.zip");
  const yarnCalls = [];
  sources.run(
    ["--project", root, "--sources", plain, "--package", firefox, "--out", out],
    {
      GITHUB_OUTPUT: path.join(dir, "output"),
      GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
    },
    {
      exec: (command, args, options) => {
        yarnCalls.push(command);

        return exec(command, args, options);
      },
      allowed,
    },
  );

  return { out, plain, yarnCalls };
}

test("source archive: adds the dependency archives, settings and instructions", (t) => {
  const { out, plain } = buildArchive(t, `const dsn = "${ADDRESS}";`);
  const entries = zipEntries(out);
  for (const entry of [
    "package.json",
    ".yarnrc.yml",
    ".gitignore",
    "SOURCE-BUILD.md",
    ".env.production",
    ".yarn/cache/@scope-private-npm-1.0.0-0123456789-10c0.zip",
  ]) {
    assert.ok(entries.includes(entry), entry);
  }

  assert.equal(zipText(out, ".env.production"), `WXT_SENTRY_DSN=${ADDRESS}\n`);
  assert.match(zipText(out, ".gitignore"), /^\/SOURCE-BUILD\.md$/m);
  assert.match(zipText(out, "SOURCE-BUILD.md"), /@scope\/private 1\.0\.0/);
  assert.ok(
    !zipEntries(plain).includes(".yarnrc.yml"),
    "the plain source zip is left as it was",
  );
});

test("source archive: no environment file for a package without error reporting", (t) => {
  const { out } = buildArchive(t, "const nothing = 1;");
  assert.ok(!zipEntries(out).includes(".env.production"));
});

test("source archive: stops for a GitHub Packages dependency that is not on the list", (t) => {
  const { dir, root, exec } = project(t);
  const plain = makeZip(dir, "sources.zip", {
    "package.json": "{}",
    "yarn.lock": LOCK,
  });
  const firefox = makeZip(dir, "firefox.zip", {
    "background.js": "const nothing = 1;",
    "chunks/popup.js": "",
  });
  const out = path.join(dir, "amo.zip");
  const args = [
    "--project",
    root,
    "--sources",
    plain,
    "--package",
    firefox,
    "--out",
    out,
  ];
  const env = {
    GITHUB_OUTPUT: path.join(dir, "output"),
    GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
  };
  let calls = 0;
  const counting = (command, commandArgs, options) => {
    calls += 1;

    return exec(command, commandArgs, options);
  };

  assert.throws(
    () =>
      sources.run(args, env, { exec: counting, allowed: ["@scope/other"] }),
    /@scope\/private@1\.0\.0 from GitHub Packages.*review-archive-packages\.json/,
  );
  assert.equal(calls, 0, "nothing was read from the cache or copied");
  assert.ok(!existsSync(out));

  sources.run(args, env, { exec: counting, allowed: ["@scope/private"] });
  assert.ok(existsSync(out));
});

test("source archive: the committed list holds the packages the archive may carry", (t) => {
  const listed = sources.allowedPackages();
  assert.ok(listed.length > 0);
  assert.equal(new Set(listed).size, listed.length);
  for (const ident of listed) {
    assert.match(ident, /^@[a-z0-9-]+\/[a-z0-9._-]+$/);
  }

  const dir = scratch(t);
  const broken = path.join(dir, "list.json");
  writeFileSync(broken, JSON.stringify({ packages: "@scope/private" }));
  assert.throws(() => sources.allowedPackages(broken), /list of package names/);
});

test("package checks: manifests must be the store's own build", () => {
  const firefox = {
    manifest_version: 2,
    name: "Companion Intelligence",
    version: "1.6.4",
    permissions: ["storage"],
    browser_specific_settings: {
      gecko: {
        id: "@ci-browser-extension",
        data_collection_permissions: { required: ["browsingActivity"] },
      },
    },
  };
  assert.deepEqual(manifestProblems("firefox", firefox, "1.6.4"), []);
  assert.match(
    manifestProblems(
      "firefox",
      {
        ...firefox,
        browser_specific_settings: { gecko: { id: "@ci-browser-extension" } },
      },
      "1.6.4",
    ).join(),
    /data_collection_permissions/,
  );
  const chrome = {
    manifest_version: 3,
    name: "Companion Intelligence",
    version: "1.6.4",
    host_permissions: ["*://app.localhost/*"],
    background: { service_worker: "background.js" },
  };
  assert.match(
    manifestProblems("chrome", chrome, "1.6.4").join(),
    /local hosts/,
  );
  assert.match(
    manifestProblems(
      "chrome",
      { ...chrome, host_permissions: [] },
      "1.6.5",
    ).join(),
    /version 1\.6\.4/,
  );
  assert.match(
    manifestProblems(
      "safari",
      {
        manifest_version: 2,
        name: "Companion Memory",
        version: "1.6.4",
        background: {},
      },
      "1.6.4",
    ).join(),
    /persistent/,
  );
});

test("package checks: source archives hold sources, and the review copy its cache", () => {
  const plain = [
    "package.json",
    "yarn.lock",
    "wxt.config.ts",
    "tsconfig.json",
    "src/entrypoints/background.ts",
    "packages/shadcn/package.json",
    ".env.example",
  ];
  assert.deepEqual(
    sourceProblems("sources", plain, () => ""),
    [],
  );
  assert.match(
    sourceProblems(
      "sources",
      [...plain, "node_modules/a/index.js"],
      () => "",
    ).join(),
    /not sources/,
  );
  assert.match(
    sourceProblems("sources", [...plain, ".env.production"], () => "").join(),
    /not sources/,
  );
  assert.match(
    sourceProblems("sources", plain.slice(1), () => "").join(),
    /missing package\.json/,
  );

  const review = [
    ...plain,
    ".yarnrc.yml",
    "SOURCE-BUILD.md",
    ".env.production",
  ];
  const read = (entry) =>
    entry === "yarn.lock" ? LOCK : "enableGlobalCache: false\n";
  assert.match(
    sourceProblems("amo-sources", review, read).join(),
    /no cached archive of @scope\/private/,
  );
  assert.deepEqual(
    sourceProblems(
      "amo-sources",
      [...review, ".yarn/cache/@scope-private-npm-1.0.0-0123456789-10c0.zip"],
      read,
    ),
    [],
  );
});
