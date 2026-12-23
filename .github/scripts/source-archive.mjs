#!/usr/bin/env node
// Completes WXT's source zip so that someone without an account here can
// rebuild the Firefox package from it, which Firefox Add-ons review does.
//
//   node source-archive.mjs --project <dir> --sources <sources.zip>
//                           --package <firefox.zip> --out <amo-sources.zip>
//
// Run it where the project's dependencies are installed. It stops, before it
// copies anything, if yarn.lock resolves a package from GitHub Packages that is
// not listed in review-archive-packages.json: the archive may carry only
// packages that have been checked to be public. The copy gains:
//   .yarn/cache/     the archives of dependencies from GitHub Packages, which
//                    cannot be downloaded without an account
//   .yarnrc.yml      the project's settings, with Yarn reading that cache
//   .gitignore       so tooling skips what it skips in a checkout
//   .env.production  only when the package was built with error reporting: the
//                    public address compiled into it
//   SOURCE-BUILD.md  how to build the package

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { addSummary, isMain, runMain, setOutput } from "./lib/actions.mjs";
import { zipText } from "./lib/zip.mjs";

const REGISTRY = "npm.pkg.github.com";

const ALLOWED_FILE = fileURLToPath(
  new URL("./review-archive-packages.json", import.meta.url),
);

/** The packages from GitHub Packages that the archive may carry. */
export function allowedPackages(file = ALLOWED_FILE) {
  const { packages } = JSON.parse(readFileSync(file, "utf8"));
  if (
    !Array.isArray(packages) ||
    packages.some((name) => typeof name !== "string" || !name)
  ) {
    throw new Error(
      `${path.basename(file)} must hold a "packages" list of package names.`,
    );
  }

  return packages;
}

/** Stops for a package from GitHub Packages that is not on the list. */
export function checkAllowed(packages, allowed) {
  const unlisted = packages.filter(({ ident }) => !allowed.includes(ident));
  if (unlisted.length > 0) {
    throw new Error(
      `yarn.lock resolves ${unlisted.map(({ ident, version }) => `${ident}@${version}`).join(", ")} from GitHub Packages. The review archive carries a package from there only when it is listed in .github/scripts/review-archive-packages.json, which is for packages that have been checked to be public.`,
    );
  }
}

// A Sentry DSN as it appears in a built bundle: a public key, a host and a
// project number.
const REPORTING_ADDRESS =
  /https?:\/\/[0-9a-f]{32}(?::[0-9a-f]{32})?@[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9_-]+)*\/\d+/g;

/** The packages yarn.lock downloads from GitHub Packages. */
export function lockedPrivatePackages(lockText) {
  const resolutions =
    /^ {2}resolution: "((?:@[^/"]+\/)?[^@"]+)@npm:([^:"]+)::__archiveUrl=([^"&]+)[^"]*"$/gm;
  const packages = [];
  for (const [, ident, version, url] of lockText.matchAll(resolutions)) {
    if (decodeURIComponent(url).startsWith(`https://${REGISTRY}/`)) {
      packages.push({ ident, version });
    }
  }

  return packages;
}

export function lockCacheKey(lockText) {
  const match = /^__metadata:\n(?: {2}.*\n)*? {2}cacheKey: (\S+)$/m.exec(
    lockText,
  );
  if (!match) {
    throw new Error("yarn.lock records no cacheKey.");
  }

  return match[1];
}

/** Their archives, from `yarn info -A -R --cache --json` (a package per line). */
export function cacheArchives(infoText, wanted) {
  const found = new Map();
  for (const line of infoText.split("\n").filter((text) => text.trim())) {
    const { value, children } = JSON.parse(line);
    for (const { ident, version } of wanted) {
      if (
        value.startsWith(`${ident}@npm:${version}::`) &&
        children?.Cache?.Path
      ) {
        found.set(`${ident}@${version}`, children.Cache.Path);
      }
    }
  }

  const missing = wanted
    .map(({ ident, version }) => `${ident}@${version}`)
    .filter((name) => !found.has(name));
  if (missing.length > 0) {
    throw new Error(
      `No cached archive for ${missing.join(", ")}. Install the dependencies first.`,
    );
  }

  return [...found.values()];
}

/**
 * The name a project cache without a mirror expects: <slug>-<cacheKey>.zip.
 * A project cache with a mirror names the same archive <slug>-<checksum>.zip.
 */
export function cacheEntryName(archivePath, cacheKey) {
  const base = path.basename(archivePath);
  if (base.endsWith(`-${cacheKey}.zip`)) {
    return base;
  }

  const renamed = base.replace(/-[0-9a-f]{10}\.zip$/, `-${cacheKey}.zip`);
  if (renamed === base) {
    throw new Error(`Unexpected cache archive name: ${base}`);
  }

  return renamed;
}

export function reviewerYarnrc(projectYarnrc) {
  const kept = projectYarnrc
    .split("\n")
    .filter((line) => !/^(?:enableGlobalCache|enableMirror)\s*:/.test(line))
    .join("\n")
    .trimEnd();

  return `${kept}\n\n# Dependencies that need an account to download are in .yarn/cache.\nenableGlobalCache: false\nenableMirror: false\n`;
}

export function reviewerGitignore(projectGitignore) {
  return `${projectGitignore.trimEnd()}\n\n# Added to the source archive\n/SOURCE-BUILD.md\n/.env.production\n`;
}

export function reportingAddresses(bundleText) {
  return [...new Set(bundleText.match(REPORTING_ADDRESS) ?? [])];
}

export function buildInstructions({ packages, withReporting }) {
  const lines = [
    "# Building the Firefox package from this source archive",
    "",
    "Needs Node.js 26 with Corepack 0.36.0, which selects the Yarn version named in package.json.",
    "",
    "    npm install --global corepack@0.36.0",
    "    corepack enable",
    "    yarn install --immutable",
    "    yarn build:firefox",
    "",
    "The built extension is in .output/firefox-mv2 and matches the files in the package.",
    "",
  ];
  if (packages.length > 0) {
    lines.push(
      `These dependencies are published to GitHub Packages, which needs an account to download from, so their archives are in .yarn/cache and Yarn installs them from there: ${packages.map(({ ident, version }) => `${ident} ${version}`).join(", ")}. Every other dependency comes from the public npm registry.`,
      "",
    );
  }

  if (withReporting) {
    lines.push(
      "The package was built with error reporting. .env.production holds the address compiled into it, which is public: it ships inside the extension.",
      "",
    );
  }

  return lines.join("\n");
}

export function run(args, env, options = {}) {
  const { values } = parseArgs({
    args,
    options: {
      project: { type: "string" },
      sources: { type: "string" },
      package: { type: "string" },
      out: { type: "string" },
    },
  });
  const { project, sources, out } = values;
  const packageZip = values.package;
  if (!project || !sources || !packageZip || !out) {
    throw new Error(
      "Usage: source-archive.mjs --project <dir> --sources <zip> --package <firefox.zip> --out <zip>",
    );
  }

  const exec = options.exec ?? execFileSync;
  const readProject = (name) => readFileSync(path.join(project, name), "utf8");
  const lock = readProject("yarn.lock");
  const packages = lockedPrivatePackages(lock);
  checkAllowed(packages, options.allowed ?? allowedPackages());
  const archives =
    packages.length > 0
      ? cacheArchives(
          exec("yarn", ["info", "-A", "-R", "--cache", "--json"], {
            cwd: project,
            encoding: "utf8",
            maxBuffer: 256 * 1024 * 1024,
          }),
          packages,
        )
      : [];

  const addresses = reportingAddresses(zipText(packageZip, "*.js"));
  if (addresses.length > 1) {
    throw new Error(
      `The package holds ${addresses.length} different error reporting addresses; expected at most one.`,
    );
  }

  const staging = mkdtempSync(path.join(os.tmpdir(), "source-archive-"));
  try {
    const added = [".yarnrc.yml", ".gitignore", "SOURCE-BUILD.md"];
    writeFileSync(
      path.join(staging, ".yarnrc.yml"),
      reviewerYarnrc(readProject(".yarnrc.yml")),
    );
    writeFileSync(
      path.join(staging, ".gitignore"),
      reviewerGitignore(readProject(".gitignore")),
    );
    writeFileSync(
      path.join(staging, "SOURCE-BUILD.md"),
      buildInstructions({ packages, withReporting: addresses.length === 1 }),
    );
    if (addresses.length === 1) {
      writeFileSync(
        path.join(staging, ".env.production"),
        `WXT_SENTRY_DSN=${addresses[0]}\n`,
      );
      added.push(".env.production");
    }

    if (archives.length > 0) {
      const cache = path.join(staging, ".yarn", "cache");
      mkdirSync(cache, { recursive: true });
      const cacheKey = lockCacheKey(lock);
      for (const archive of archives) {
        copyFileSync(
          archive,
          path.join(cache, cacheEntryName(archive, cacheKey)),
        );
      }

      added.push(".yarn");
    }

    copyFileSync(sources, out);
    exec("zip", ["-q", "-r", "-X", path.resolve(out), ...added], {
      cwd: staging,
    });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  const reporting = addresses.length === 1 ? "compiled in" : "not compiled in";
  setOutput("error_reporting", reporting, env);
  addSummary(
    `- Source archive for Firefox review: ${packages.length} dependency archives included; error reporting ${reporting}.`,
    env,
  );
}

if (isMain(import.meta.url)) {
  await runMain(run);
}
