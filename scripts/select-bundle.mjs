#!/usr/bin/env node
// Select (or deselect) the dsh-annotate bundle in a DSH profile manifest.
// The package itself is installed by `dsh plugin --profile <name> add`; this
// script only edits dsh.profile.bundles, which decides what the profile boots.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const profile = process.argv[2] || process.env.DSH_PROFILE || "web";
const remove = process.argv.includes("--remove");
const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
const file = path.join(home, "profiles", profile, "package.json");

if (!fs.existsSync(file)) {
  console.error(`profile manifest not found: ${file}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
manifest.dsh = manifest.dsh || {};
manifest.dsh.profile = manifest.dsh.profile || {};
const bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : [];
const index = bundles.indexOf("dsh-annotate");

if (remove) {
  if (index >= 0) bundles.splice(index, 1);
} else if (index < 0) {
  bundles.push("dsh-annotate");
}

manifest.dsh.profile.bundles = bundles;
fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
console.log(`${remove ? "deselected" : "selected"} dsh-annotate in ${file}`);
