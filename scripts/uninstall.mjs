#!/usr/bin/env node
// Cross-platform uninstaller for the dsh-annotate DSH plugin.
//
//   node scripts/uninstall.mjs [--profile <name>]
//   npm run uninstall:plugin -- --profile <name>
//
// It first deselects the bundle in the profile manifest (fatal when the profile
// itself is missing), then asks dsh to remove the package. The second step is
// best-effort: the package entry may already be gone, or dsh may not be on
// PATH, and that must not block the cleanup of the profile manifest. Annotation
// records live in the browser's localStorage and are not touched here.
//
// Exit codes: 0 removed (or the package was already gone), 1 deselect failure,
// 2 usage error.
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  commandFailure,
  findDsh,
  helpText,
  InstallError,
  parseArgs,
  spawnDsh,
  validateProfile
} from "./install.mjs";
import { BUNDLE_NAME, selectBundle } from "./select-bundle.mjs";

const DEFAULT_PROFILE = "web";

export { parseArgs, validateProfile };

function failureMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Deselect the bundle and best-effort remove the package from the profile.
 * Throws InstallError when the profile manifest cannot be updated.
 */
export function uninstall(options = {}) {
  const env = options.env || process.env;
  const profile = options.profile || env.DSH_PROFILE || DEFAULT_PROFILE;
  const log = options.log || ((line) => console.log(line));
  const stdio = options.stdio || "inherit";
  validateProfile(profile);

  log(`==> deselecting bundle ${BUNDLE_NAME}`);
  let manifest;
  try {
    manifest = selectBundle(profile, {remove: true, env});
  } catch (error) {
    throw new InstallError(
        `${failureMessage(error)}\n` +
        "Nothing was removed. Check --profile / DSH_PROFILE and DSH_HOME; " +
        "a missing profile means there is nothing installed for it.");
  }
  log(`deselected ${BUNDLE_NAME} in ${manifest}`);

  let shim = "";
  try {
    shim = options.dshPath || findDsh(env);
  } catch (error) {
    log(`warning: ${failureMessage(error)}`);
  }
  if (!shim) {
    log("warning: dsh was not found (set DSH_BIN if it is not on PATH); " +
        `skipped \`dsh plugin remove ${BUNDLE_NAME}\`.`);
  } else {
    const args = ["plugin", "--profile", profile, "remove", BUNDLE_NAME];
    const result = spawnDsh(shim, args, {env, stdio, platform: options.platform});
    const failure = commandFailure(shim, result);
    if (failure)
      log(`warning: \`dsh plugin remove\` failed (${failure}); the bundle is deselected anyway.`);
  }

  log("Removed. Restart dsh web if the plugin is still mounted.");
  return {profile, manifest};
}

/** CLI entry point; returns the process exit code. */
export function main(argv = process.argv.slice(2), env = process.env) {
  let parsed;
  try {
    parsed = parseArgs(argv, env);
  } catch (error) {
    console.error(`dsh-annotate uninstall: ${failureMessage(error)}`);
    return 2;
  }
  if (parsed.help) {
    console.log(helpText("uninstall"));
    return 0;
  }
  try {
    uninstall({profile: parsed.profile, env});
    return 0;
  } catch (error) {
    console.error(`dsh-annotate uninstall failed: ${failureMessage(error)}`);
    return 1;
  }
}

const invokedDirectly = process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();
