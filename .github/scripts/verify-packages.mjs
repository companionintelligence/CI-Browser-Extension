#!/usr/bin/env node
// Checks the packages in a build's output directory before anything uses them:
// each manifest is the build for its store at the expected version, and the
// source archives hold sources only.
//
//   node verify-packages.mjs --dir <.output> --version <x.y.z> [--only a,b]

import path from "node:path";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

import { annotate, isMain, runMain } from "./lib/actions.mjs";
import { BUILT, packageFile } from "./lib/packages.mjs";
import { zipEntries, zipJson, zipText } from "./lib/zip.mjs";
import { ADDON_ID } from "./firefox-add-ons.mjs";
import { lockedPrivatePackages } from "./source-archive.mjs";

const LOCAL_HOST = /localhost|127\.0\.0\.1|\[::1\]/;

const SOURCE_FILES = [
  "package.json",
  "yarn.lock",
  "wxt.config.ts",
  "tsconfig.json",
  "src/entrypoints/background.ts",
  "packages/shadcn/package.json",
];

const EXPECTED = {
  chrome: { entry: "manifest.json", mv: 3, name: "Companion Intelligence" },
  edge: { entry: "manifest.json", mv: 3, name: "Companion Intelligence" },
  firefox: { entry: "manifest.json", mv: 2, name: "Companion Intelligence" },
  safari: { entry: "manifest.json", mv: 2, name: "Companion Memory" },
  "safari-mobile": {
    entry: "safari-mv3/manifest.json",
    mv: 3,
    name: "Companion Memory",
  },
};

export function manifestProblems(kind, manifest, version) {
  const expected = EXPECTED[kind];
  const problems = [];
  if (manifest.manifest_version !== expected.mv) {
    problems.push(
      `manifest version ${manifest.manifest_version}, expected ${expected.mv}`,
    );
  }

  if (manifest.name !== expected.name) {
    problems.push(`named "${manifest.name}", expected "${expected.name}"`);
  }

  if (manifest.version !== version) {
    problems.push(`version ${manifest.version}, expected ${version}`);
  }

  // Hosts granted at install. Optional hosts are asked for later, by a person.
  const required = [
    ...(manifest.host_permissions ?? []),
    ...(manifest.manifest_version === 2 ? (manifest.permissions ?? []) : []),
  ];
  const local = required.filter((permission) => LOCAL_HOST.test(permission));
  if (local.length > 0) {
    problems.push(`asks for local hosts at install: ${local.join(", ")}`);
  }

  if (kind === "chrome" || kind === "edge") {
    if (!manifest.background?.service_worker) {
      problems.push("has no background service worker");
    }
  }

  if (kind === "firefox") {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (gecko?.id !== ADDON_ID) {
      problems.push(`add-on ID ${gecko?.id ?? "none"}, expected ${ADDON_ID}`);
    }

    const declared = gecko?.data_collection_permissions?.required;
    if (!Array.isArray(declared) || declared.length === 0) {
      problems.push("declares no data_collection_permissions.required");
    }
  }

  if (kind === "safari" && manifest.background?.persistent !== false) {
    problems.push("background is not marked persistent: false");
  }

  return problems;
}

export function sourceProblems(kind, entries, readEntry) {
  const problems = [];
  const present = new Set(entries);
  const required =
    kind === "amo-sources"
      ? [...SOURCE_FILES, ".yarnrc.yml", "SOURCE-BUILD.md"]
      : SOURCE_FILES;
  for (const file of required) {
    if (!present.has(file)) {
      problems.push(`is missing ${file}`);
    }
  }

  const unwanted = entries.filter(
    (entry) =>
      /(?:^|\/)node_modules\//.test(entry) ||
      /^(?:\.output|coverage)\//.test(entry) ||
      (/(?:^|\/)\.env(?:\.|$)/.test(entry) &&
        !/(?:^|\/)\.env\.example$/.test(entry) &&
        !(kind === "amo-sources" && entry === ".env.production")),
  );
  if (unwanted.length > 0) {
    problems.push(
      `holds files that are not sources: ${unwanted.slice(0, 5).join(", ")}${unwanted.length > 5 ? ` and ${unwanted.length - 5} more` : ""}`,
    );
  }

  if (kind === "amo-sources" && present.has(".yarnrc.yml")) {
    if (!/^enableGlobalCache: false$/m.test(readEntry(".yarnrc.yml"))) {
      problems.push("does not point Yarn at the archive's own cache");
    }

    if (present.has("yarn.lock")) {
      for (const { ident, version } of lockedPrivatePackages(
        readEntry("yarn.lock"),
      )) {
        const prefix = `.yarn/cache/${ident.replace("/", "-")}-npm-${version}-`;
        if (!entries.some((entry) => entry.startsWith(prefix))) {
          problems.push(`has no cached archive of ${ident} ${version}`);
        }
      }
    }
  }

  return problems;
}

export function verifyPackages(dir, version, kinds) {
  return kinds.map((kind) => {
    const file = path.join(dir, packageFile(version, kind));
    if (!existsSync(file)) {
      return { kind, file, problems: ["was not produced"] };
    }

    const problems = EXPECTED[kind]
      ? manifestProblems(kind, zipJson(file, EXPECTED[kind].entry), version)
      : sourceProblems(kind, zipEntries(file), (entry) => zipText(file, entry));

    return { kind, file, problems };
  });
}

export function run(args) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      version: { type: "string" },
      only: { type: "string" },
    },
  });
  if (!values.dir || !values.version) {
    throw new Error(
      "Usage: verify-packages.mjs --dir <dir> --version <x.y.z> [--only kinds]",
    );
  }

  const kinds = values.only ? values.only.split(",") : BUILT;
  const unknown = kinds.filter((kind) => !BUILT.includes(kind));
  if (unknown.length > 0) {
    throw new Error(`Unknown package kind: ${unknown.join(", ")}.`);
  }

  const results = verifyPackages(values.dir, values.version, kinds);
  let failed = 0;
  for (const { kind, file, problems } of results) {
    if (problems.length === 0) {
      console.log(`ok   ${path.basename(file)}`);
    } else {
      failed += 1;
      for (const problem of problems) {
        annotate("error", `The ${kind} package ${problem}.`);
      }
    }
  }

  if (failed > 0) {
    throw new Error(`${failed} of ${results.length} packages failed checks.`);
  }
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
