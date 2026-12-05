// Small helpers for scripts that run inside GitHub Actions. Outside Actions they
// only print, so the same scripts run on a developer machine and in tests.

import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Workflow commands read `%`, CR and LF as syntax, so message data escapes them. */
function escapeData(value) {
  return String(value)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

export function setOutput(name, value, env = process.env) {
  const text = String(value ?? "");
  if (!env.GITHUB_OUTPUT) {
    console.log(`${name}=${text}`);

    return;
  }

  if (text.includes("\n")) {
    const delimiter = `EOF_${name}_${Date.now()}`;
    appendFileSync(
      env.GITHUB_OUTPUT,
      `${name}<<${delimiter}\n${text}\n${delimiter}\n`,
    );

    return;
  }

  appendFileSync(env.GITHUB_OUTPUT, `${name}=${text}\n`);
}

export function addSummary(markdown, env = process.env) {
  if (!env.GITHUB_STEP_SUMMARY) {
    console.log(markdown);

    return;
  }

  appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

/** Keep a value (a token, say) out of every later log line of the job. */
export function mask(value, env = process.env) {
  if (value && env.GITHUB_ACTIONS === "true") {
    console.log(`::add-mask::${escapeData(value)}`);
  }
}

export function annotate(level, message) {
  console.log(`::${level}::${escapeData(message)}`);
}

/** True when the module at `url` is the script node was started with. */
export function isMain(url) {
  return (
    Boolean(process.argv[1]) &&
    fileURLToPath(url) === path.resolve(process.argv[1])
  );
}

/** Run a command-line entry point, turning a thrown error into a failed step. */
export async function runMain(main) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    annotate("error", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
