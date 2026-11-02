#!/usr/bin/env node
// Select (or deselect) the dsh-annotate bundle in a DSH profile manifest.
// The package itself is installed by `dsh plugin --profile <name> add`; this
// script only edits dsh.profile.bundles, which decides what the profile boots.
//
// The logic is exported so scripts/install.mjs and scripts/uninstall.mjs can
// call it in-process; running this file directly keeps the original CLI shape:
//
//   node scripts/select-bundle.mjs <profile> [--remove]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUNDLE_NAME = "dsh-annotate";

/** Absolute path of one profile's manifest, honoring DSH_HOME. */
export function profileManifestPath(profile, env = process.env) {
  const home = env.DSH_HOME || path.join(os.homedir(), ".dsh");
  return path.join(home, "profiles", profile, "package.json");
}

/**
 * Add or remove the bundle entry in a profile manifest.
 * Returns the manifest path (also printed by the CLI). Throws when the profile
 * manifest does not exist, so a bad --profile/DSH_HOME fails loudly.
 */
export function selectBundle(profile = process.env.DSH_PROFILE || "web", options = {}) {
  const remove = options.remove === true;
  const file = options.file || profileManifestPath(profile, options.env || process.env);
  if (!fs.existsSync(file)) throw new Error(`profile manifest not found: ${file}`);

  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.dsh = manifest.dsh || {};
  manifest.dsh.profile = manifest.dsh.profile || {};
  const bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : [];
  const index = bundles.indexOf(BUNDLE_NAME);

  if (remove) {
    if (index >= 0) bundles.splice(index, 1);
  } else if (index < 0) {
    bundles.push(BUNDLE_NAME);
  }

  manifest.dsh.profile.bundles = bundles;
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
  return file;
}

function main(argv) {
  const remove = argv.includes("--remove");
  const profile = argv.filter((value) => value !== "--remove")[0] ||
      process.env.DSH_PROFILE || "web";
  try {
    const file = selectBundle(profile, {remove});
    console.log(`${remove ? "deselected" : "selected"} ${BUNDLE_NAME} in ${file}`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const invokedDirectly = process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
