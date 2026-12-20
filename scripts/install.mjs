#!/usr/bin/env node
// Cross-platform installer for the dsh-annotate DSH plugin.
//
//   node scripts/install.mjs [--profile <name>]
//   npm run install:plugin -- --profile <name>
//
// It links this checkout into one DSH profile and selects the bundle in that
// profile's manifest. `dsh` is found through DSH_BIN or PATH (on Windows the
// npm shims dsh.cmd/dsh.exe/dsh.bat are recognized); arguments are passed to
// the dsh executable as an array, never through a shell, so paths with spaces
// and Windows backslashes survive intact. The only place a shell is required
// is a Windows .cmd/.bat shim, where cmd.exe cannot be avoided; that command
// line is quoted here and rejects the characters cmd would reinterpret.
//
// Exit codes: 0 success, 1 install/deselect failure, 2 usage error.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BUNDLE_NAME, selectBundle } from "./select-bundle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_PROFILE = "web";
const WINDOWS_SHIM_NAMES = ["dsh.exe", "dsh.cmd", "dsh.bat", "dsh"];

export class InstallError extends Error {
  constructor(message) {
    super(message);
    this.name = "InstallError";
  }
}

function failureMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function isExecutableFile(file, platform = process.platform) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function pathEntries(env) {
  return String(env.PATH || env.Path || env.path || "")
      .split(path.delimiter)
      .filter(Boolean)
      .map((entry) => entry.replace(/^"(.*)"$/, "$1"));
}

function searchPath(name, env, platform) {
  const names = platform === "win32" && !path.extname(name) ?
      [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] :
      [name];
  const entries = pathEntries(env);
  for (const entry of entries) {
    for (const candidateName of names) {
      const candidate = path.join(entry, candidateName);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return "";
}

/** Resolve one executable from an explicit path or a bare command name. */
export function resolveExecutable(value, env = process.env, platform = process.platform) {
  const text = String(value || "").trim();
  if (!text) return "";
  const looksLikePath = text.includes("/") || text.includes("\\") || path.isAbsolute(text);
  if (looksLikePath) {
    const resolved = path.resolve(text);
    return isExecutableFile(resolved, platform) ? resolved : "";
  }
  return searchPath(text, env, platform);
}

/**
 * Locate the dsh executable: DSH_BIN first, then dsh on PATH. Windows looks
 * for the npm shim names in .exe/.cmd/.bat order before a bare `dsh`.
 * Returns "" when nothing is found; callers turn that into a clear error.
 */
export function findDsh(env = process.env, platform = process.platform) {
  if (env.DSH_BIN && env.DSH_BIN.trim()) {
    const explicit = resolveExecutable(env.DSH_BIN, env, platform);
    if (!explicit)
      throw new InstallError(
          `DSH_BIN is set to "${env.DSH_BIN}" but no executable was found there. ` +
          "Point it at the dsh executable (on Windows: dsh.cmd, dsh.exe, or dsh.bat).");
    return explicit;
  }
  const entries = pathEntries(env);
  const names = platform === "win32" ? WINDOWS_SHIM_NAMES : ["dsh"];
  for (const entry of entries) {
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return "";
}

export function validateProfile(profile) {
  if (!profile) {
    throw new InstallError("profile name is empty (use --profile <name> or DSH_PROFILE)");
  }
  if (profile === "." || profile === ".." || /[\\/\0\r\n]/.test(profile)) {
    throw new InstallError(`invalid profile name: ${JSON.stringify(profile)}`);
  }
}

/**
 * Parse installer arguments. Profile precedence: --profile (or --profile=name),
 * then DSH_PROFILE, then "web".
 */
export function parseArgs(argv, env = process.env) {
  let profile = env.DSH_PROFILE || DEFAULT_PROFILE;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--profile" || arg === "-p") {
      const value = argv[index + 1];
      if (!value || value.startsWith("-"))
        throw new InstallError(`${arg} requires a profile name`);
      profile = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--profile=")) {
      const value = arg.slice("--profile=".length);
      if (!value) throw new InstallError("--profile requires a profile name");
      profile = value;
      continue;
    }
    throw new InstallError(`unknown argument: ${arg} (try --help)`);
  }
  if (!help) validateProfile(profile);
  return {profile, help};
}

/**
 * Quote one argument for a cmd.exe command line. Every argument is wrapped in
 * double quotes; cmd expands %VAR% even inside quotes and a literal quote
 * cannot be represented in a Windows file name, so both are rejected loudly
 * instead of being passed through and silently mangled.
 */
export function quoteWindowsArg(value) {
  const text = String(value);
  if (text.includes('"'))
    throw new InstallError(`cannot pass a double quote to Windows cmd: ${text}`);
  if (text.includes("%"))
    throw new InstallError(
        `Windows cmd expands %VAR% inside arguments; move the checkout or profile ` +
        `to a path without "%" (argument: ${text})`);
  return `"${text}"`;
}

/** Build the fully quoted command line used for a Windows .cmd/.bat shim. */
export function windowsCommandLine(shim, args) {
  return [shim, ...args].map(quoteWindowsArg).join(" ");
}

/**
 * Decide how to invoke the dsh executable.
 *
 * Array arguments are used everywhere a shell is not required. A Windows
 * .cmd/.bat shim has to go through cmd.exe (CreateProcess cannot run batch
 * files); Node's shell:true would just join argv with spaces, so the whole
 * quoted command line is built by windowsCommandLine() instead. A JavaScript
 * entry point is not executable by itself on Windows, so it runs under the
 * current node binary.
 *
 * Exported for tests: the decision is pure and platform-injectable.
 */
export function spawnCommand(shim, args, platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(shim))
    return {file: windowsCommandLine(shim, args), args: [], shell: true};
  if (/\.(c|m)?js$/i.test(shim))
    return {file: process.execPath, args: [shim, ...args], shell: false};
  return {file: shim, args, shell: false};
}

/** Run the dsh executable; see spawnCommand() for the platform rules. */
export function spawnDsh(shim, args, options = {}) {
  const spec = spawnCommand(shim, args, options.platform || process.platform);
  return spawnSync(spec.file, spec.args, {
    stdio: options.stdio || "inherit",
    env: options.env || process.env,
    windowsHide: true,
    shell: spec.shell
  });
}

/** Human-readable reason a spawnSync result failed, or "" when it succeeded. */
export function commandFailure(shim, result) {
  if (!result) return `${shim}: no result`;
  if (result.error) return `${shim}: ${result.error.message}`;
  if (result.signal) return `${shim}: terminated by ${result.signal}`;
  if (result.status !== 0) return `${shim}: exited with status ${result.status}`;
  return "";
}

function dshHint(profile, env) {
  const home = env.DSH_HOME || path.join(
      env.HOME || env.USERPROFILE || "~", ".dsh");
  return [
    "hint: check that dsh works and that the profile exists:",
    `  dsh plugin --profile ${profile} list`,
    `DSH_HOME is ${home}; DSH_PROFILE is ${env.DSH_PROFILE || "(unset)"}.`,
    "Set DSH_BIN to the dsh executable if it is not on PATH."
  ].join("\n");
}

function notFoundMessage(env) {
  const searched = pathEntries(env).join(path.delimiter) || "(PATH is empty)";
  return [
    "dsh executable not found.",
    "  - install dsh and make sure it is on PATH, or",
    "  - set DSH_BIN to the dsh executable",
    "    (Windows: dsh.cmd, dsh.exe, or dsh.bat; macOS/Linux: dsh).",
    `  searched PATH: ${searched}`
  ].join("\n");
}

/**
 * Link this checkout into the profile and select its bundle.
 * Throws InstallError with a user-facing message on failure.
 */
export function install(options = {}) {
  const env = options.env || process.env;
  const root = path.resolve(options.root || ROOT);
  const profile = options.profile || env.DSH_PROFILE || DEFAULT_PROFILE;
  const log = options.log || ((line) => console.log(line));
  const stdio = options.stdio || "inherit";
  validateProfile(profile);

  const shim = options.dshPath || findDsh(env);
  if (!shim) throw new InstallError(notFoundMessage(env));

  const args = ["plugin", "--profile", profile, "add", `link:${root}`];
  log(`==> linking ${root} into profile ${profile}`);
  const result = spawnDsh(shim, args, {env, stdio, platform: options.platform});
  const failure = commandFailure(shim, result);
  if (failure)
    throw new InstallError(`\`dsh plugin add\` failed (${failure}).\n${dshHint(profile, env)}`);

  log(`==> selecting bundle ${BUNDLE_NAME}`);
  let manifest;
  try {
    manifest = selectBundle(profile, {env});
  } catch (error) {
    throw new InstallError(
        `the package was linked, but selecting the bundle failed: ${failureMessage(error)}\n` +
        dshHint(profile, env));
  }
  log(`selected ${BUNDLE_NAME} in ${manifest}`);
  log("");
  log("Done. Refresh the existing Web UI, then:");
  log("  1. select prose, a formula, or code in an assistant reply");
  log("  2. choose '追问', '笔记', or '复制'");
  log("If the plugin does not appear, restart: dsh web");
  return {profile, root, dsh: shim, manifest};
}

export function helpText(command) {
  const name = command === "uninstall" ? "uninstall" : "install";
  const action = command === "uninstall"
    ? `Deselect the ${BUNDLE_NAME} bundle and remove the package from a DSH profile.`
    : "Link this checkout into a DSH profile and select its bundle.";
  return [
    `Usage: node scripts/${name}.mjs [options]`,
    "",
    action,
    "",
    "Options:",
    "  -p, --profile <name>  target DSH profile (default: $DSH_PROFILE or \"web\")",
    "  -h, --help            show this help",
    "",
    "Environment:",
    "  DSH_PROFILE        default profile name",
    "  DSH_HOME           DSH home directory (default: ~/.dsh)",
    "  DSH_BIN            dsh executable, overrides the PATH lookup",
    "",
    "Examples:",
    `  npm run ${name}:plugin -- --profile web`,
    `  node scripts/${name}.mjs --profile web`,
    `  DSH_PROFILE=dev node scripts/${name}.mjs`
  ].join("\n");
}

/** CLI entry point; returns the process exit code. */
export function main(argv = process.argv.slice(2), env = process.env) {
  let parsed;
  try {
    parsed = parseArgs(argv, env);
  } catch (error) {
    console.error(`dsh-annotate install: ${failureMessage(error)}`);
    return 2;
  }
  if (parsed.help) {
    console.log(helpText("install"));
    return 0;
  }
  try {
    install({profile: parsed.profile, env});
    return 0;
  } catch (error) {
    console.error(`dsh-annotate install failed: ${failureMessage(error)}`);
    return 1;
  }
}

const invokedDirectly = process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();
