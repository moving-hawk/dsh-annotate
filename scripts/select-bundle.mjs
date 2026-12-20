#!/usr/bin/env node
// Select (or deselect) the @moving-hawk/dsh-annotate bundle in a DSH profile manifest.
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

export const BUNDLE_NAME = "@moving-hawk/dsh-annotate";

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
  const existing = manifest.dsh.profile.bundles;
  if (existing !== undefined && !Array.isArray(existing)) {
    throw new Error(
        `invalid profile manifest: dsh.profile.bundles must be an array (${file})`);
  }
  const bundles = existing || [];
  const index = bundles.indexOf(BUNDLE_NAME);

  if (remove) {
    // Idempotent removal: never rewrite (or even re-serialize) a manifest that
    // does not select this bundle.
    if (index < 0) return file;
    bundles.splice(index, 1);
  } else if (index < 0) {
    bundles.push(BUNDLE_NAME);
  } else {
    // Idempotent selection: the bundle is already active, so leave the manifest
    // bytes and inode untouched.
    return file;
  }

  manifest.dsh.profile.bundles = bundles;
  // The profile manifest is read by the running host: replace it atomically in
  // the same directory so a crash can never leave a truncated package.json.
  const body = JSON.stringify(manifest, null, 2) + "\n";
  const mode = fs.statSync(file).mode;
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, body, {mode});
    fs.renameSync(temp, file);
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      // Best-effort cleanup; the rename already removed it on success.
    }
  }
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
