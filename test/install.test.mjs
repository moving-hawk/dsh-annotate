// Cross-platform installer/uninstaller contract tests.
//
// Every test runs against a throwaway DSH_HOME and a fake `dsh` executable in
// the workspace's ignored `.screenshots/refactor/` directory. The real ~/.dsh
// is never read or written, and no plugin is actually installed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, beforeEach, after } from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const TMP = path.join(REPO, ".screenshots", "refactor", "tmp-install-test");
const HOME_FAKE = path.join(TMP, "home");
const DSH_HOME = path.join(TMP, "dsh-home");
const BIN = path.join(TMP, "bin");
const BIN_WIN = path.join(TMP, "bin-win");
const EMPTY_BIN = path.join(TMP, "empty-bin");
const LOG = path.join(TMP, "dsh-argv.jsonl");
const INSTALL = path.join(REPO, "scripts", "install.mjs");
const UNINSTALL = path.join(REPO, "scripts", "uninstall.mjs");
const SELECT = path.join(REPO, "scripts", "select-bundle.mjs");
const SKIP_WIN = process.platform === "win32";

const installMod = await import(pathToFileURL(INSTALL).href);
const uninstallMod = await import(pathToFileURL(UNINSTALL).href);
const selectMod = await import(pathToFileURL(SELECT).href);
const {
  install,
  quoteWindowsArg,
  windowsCommandLine,
  spawnCommand,
  findDsh,
  resolveExecutable,
  commandFailure,
  parseArgs
} = installMod;
const { parseArgs: parseUninstallArgs } = uninstallMod;

function resetLog() {
  fs.writeFileSync(LOG, "");
}

function lastArgv() {
  const text = fs.readFileSync(LOG, "utf8").trim();
  if (!text) return null;
  return JSON.parse(text.split("\n").at(-1));
}

function manifestPath(profile) {
  return path.join(DSH_HOME, "profiles", profile, "package.json");
}

function writeManifest(profile, bundles = []) {
  const file = manifestPath(profile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
      file,
      JSON.stringify({ name: `profile-${profile}`, dsh: { profile: { bundles } } }, null, 2) +
          "\n");
}

function readBundles(profile) {
  return JSON.parse(fs.readFileSync(manifestPath(profile), "utf8")).dsh.profile.bundles;
}

function baseEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    "DSH_PROFILE", "DSH_BIN", "DSH_TEST_LOG", "DSH_TEST_EXIT", "DSH_HOME", "HOME",
    "USERPROFILE"
  ])
    delete env[key];
  env.DSH_HOME = DSH_HOME;
  env.HOME = HOME_FAKE;
  env.USERPROFILE = HOME_FAKE;
  env.DSH_TEST_LOG = LOG;
  env.PATH = `${BIN}${path.delimiter}${process.env.PATH || ""}`;
  return Object.assign(env, overrides);
}

function run(command, args, env, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || REPO,
    env,
    encoding: "utf8",
    timeout: 60000
  });
  return {
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    error: result.error
  };
}

function runNode(script, args, env) {
  return run(process.execPath, [script, ...args], env);
}

function writeStubFiles() {
  const stub = [
    "#!/usr/bin/env node",
    'import fs from "node:fs";',
    "const log = process.env.DSH_TEST_LOG;",
    'if (log) fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");',
    'process.exit(Number(process.env.DSH_TEST_EXIT || "0"));',
    ""
  ].join("\n");
  fs.writeFileSync(path.join(BIN, "dsh"), stub, { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, "dsh.cmd"), "rem fake", { mode: 0o644 });
  fs.writeFileSync(path.join(BIN, "dsh.exe"), "fake", { mode: 0o644 });
  fs.writeFileSync(path.join(BIN_WIN, "dsh.cmd"), "rem fake", { mode: 0o644 });
  fs.writeFileSync(path.join(BIN_WIN, "dsh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(TMP, "dsh-bin.js"), stub, { mode: 0o755 });
}

function setup() {
  fs.rmSync(TMP, { recursive: true, force: true });
  for (const dir of [HOME_FAKE, DSH_HOME, BIN, BIN_WIN, EMPTY_BIN])
    fs.mkdirSync(dir, { recursive: true });
  writeStubFiles();
  resetLog();
  writeManifest("test");
  writeManifest("web");
  writeManifest("dev");
}

const LINK = `link:${REPO}`;

setup();
beforeEach(() => {
  for (const dir of [TMP, HOME_FAKE, BIN, BIN_WIN, EMPTY_BIN])
    fs.mkdirSync(dir, { recursive: true });
  writeStubFiles();
  fs.rmSync(DSH_HOME, { recursive: true, force: true });
  fs.mkdirSync(DSH_HOME, { recursive: true });
  resetLog();
  writeManifest("test");
  writeManifest("web");
  writeManifest("dev");
});
after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

test("install --profile links the checkout and selects the bundle", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--profile", "test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", LINK]);
  assert.deepEqual(readBundles("test"), ["@moving-hawk/dsh-annotate"]);
  assert.match(r.stdout, /selected @moving-hawk\/dsh-annotate/);
  // The installer reports the checkout it linked, whatever directory it lives
  // in: asserting a literal `dsh-annotate` in that path made the test depend on
  // the clone's directory name.
  assert.ok(r.stdout.includes(`==> linking ${REPO}`),
      `expected the linked checkout path in:\n${r.stdout}`);
});

test("install is idempotent (no duplicate bundle entry)", { skip: SKIP_WIN }, () => {
  let r = runNode(INSTALL, ["--profile", "test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  r = runNode(INSTALL, ["--profile", "test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readBundles("test"), ["@moving-hawk/dsh-annotate"]);
});

test("install honors DSH_PROFILE when no --profile is given", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, [], baseEnv({ DSH_PROFILE: "test" }));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", LINK]);
  assert.deepEqual(readBundles("test"), ["@moving-hawk/dsh-annotate"]);
});

test("install defaults to profile web", { skip: SKIP_WIN }, () => {
  const env = baseEnv();
  delete env.DSH_PROFILE;
  const r = runNode(INSTALL, [], env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "web", "add", LINK]);
  assert.deepEqual(readBundles("web"), ["@moving-hawk/dsh-annotate"]);
});

test("install accepts --profile=name", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--profile=dev"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "dev", "add", LINK]);
  assert.deepEqual(readBundles("dev"), ["@moving-hawk/dsh-annotate"]);
});

test("install runs a DSH_BIN JavaScript entry point through node", { skip: SKIP_WIN }, () => {
  const env = baseEnv({ DSH_BIN: path.join(TMP, "dsh-bin.js") });
  const r = runNode(INSTALL, ["--profile", "test"], env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", LINK]);
  assert.deepEqual(readBundles("test"), ["@moving-hawk/dsh-annotate"]);
});

test("install falls back to PATH when DSH_BIN is unset", { skip: SKIP_WIN }, () => {
  const env = baseEnv();
  delete env.DSH_BIN;
  const r = runNode(INSTALL, ["--profile", "test"], env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", LINK]);
});

test("install passes a path with spaces as one argv element", { skip: SKIP_WIN }, () => {
  const spaceRoot = path.join(TMP, "my project dir");
  fs.mkdirSync(spaceRoot, { recursive: true });
  const logs = [];
  install({
    root: spaceRoot,
    profile: "test",
    env: baseEnv(),
    log: (line) => logs.push(line),
    stdio: "pipe"
  });
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", `link:${spaceRoot}`]);
  assert.ok(logs.some((line) => line.includes("selected @moving-hawk/dsh-annotate")));
});

test("install passes backslashes verbatim on a shell-free spawn", { skip: SKIP_WIN }, () => {
  const slashRoot = path.join(TMP, "back\\slash dir");
  fs.mkdirSync(slashRoot, { recursive: true });
  install({ root: slashRoot, profile: "test", env: baseEnv(), log: () => {}, stdio: "pipe" });
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", `link:${slashRoot}`]);
});

test("install fails non-zero with hints when dsh exits non-zero", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--profile", "test"], baseEnv({ DSH_TEST_EXIT: "5" }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exited with status 5/);
  assert.match(r.stderr, /hint: check that dsh works/);
  assert.deepEqual(readBundles("test"), []);
});

test("install fails non-zero when the profile manifest is missing", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--profile", "no-such-profile"], baseEnv());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /profile manifest not found/);
  assert.match(r.stderr, /DSH_HOME/);
});

test("install fails non-zero when dsh is not on PATH", { skip: SKIP_WIN }, () => {
  const env = baseEnv({ PATH: EMPTY_BIN });
  delete env.DSH_BIN;
  const r = runNode(INSTALL, ["--profile", "test"], env);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /dsh executable not found/);
  assert.match(r.stderr, /DSH_BIN/);
});

test("install rejects unknown arguments with exit code 2", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--nope"], baseEnv());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown argument: --nope/);
});

test("install rejects a missing --profile value", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--profile"], baseEnv());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /requires a profile name/);
});

test("install --help prints usage without touching the profile", { skip: SKIP_WIN }, () => {
  const r = runNode(INSTALL, ["--help"], baseEnv());
  assert.equal(r.status, 0);
  assert.match(r.stdout, /npm run install:plugin -- --profile web/);
  assert.deepEqual(readBundles("test"), []);
});

test("uninstall deselects the bundle and removes the package", { skip: SKIP_WIN }, () => {
  writeManifest("test", ["@moving-hawk/dsh-annotate"]);
  const r = runNode(UNINSTALL, ["--profile", "test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readBundles("test"), []);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "remove", "@moving-hawk/dsh-annotate"]);
  assert.match(r.stdout, /deselected @moving-hawk\/dsh-annotate/);
  assert.match(r.stdout, /Removed\./);
});

test("uninstall treats a failing dsh remove as non-fatal", { skip: SKIP_WIN }, () => {
  writeManifest("test", ["@moving-hawk/dsh-annotate"]);
  const r = runNode(UNINSTALL, ["--profile", "test"], baseEnv({ DSH_TEST_EXIT: "9" }));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readBundles("test"), []);
  assert.match(r.stdout, /warning: `dsh plugin remove` failed/);
});

test("uninstall skips dsh when it is not on PATH (still exits 0)", { skip: SKIP_WIN }, () => {
  writeManifest("test", ["@moving-hawk/dsh-annotate"]);
  const env = baseEnv({ PATH: EMPTY_BIN });
  delete env.DSH_BIN;
  const r = runNode(UNINSTALL, ["--profile", "test"], env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readBundles("test"), []);
  assert.match(r.stdout, /dsh was not found/);
});

test("uninstall fails non-zero for a missing profile", { skip: SKIP_WIN }, () => {
  const r = runNode(UNINSTALL, ["--profile", "ghost"], baseEnv());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /profile manifest not found/);
});

test("select-bundle CLI keeps its original interface", { skip: SKIP_WIN }, () => {
  let r = runNode(SELECT, ["test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /selected @moving-hawk\/dsh-annotate in .*profiles\/test\/package\.json/);
  assert.deepEqual(readBundles("test"), ["@moving-hawk/dsh-annotate"]);
  r = runNode(SELECT, ["test", "--remove"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /deselected @moving-hawk\/dsh-annotate/);
  assert.deepEqual(readBundles("test"), []);
  r = runNode(SELECT, ["ghost"], baseEnv());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /profile manifest not found/);
});

test("select-bundle --remove is idempotent and never rewrites the manifest", { skip: SKIP_WIN }, () => {
  writeManifest("test", ["other-bundle"]);
  const file = manifestPath("test");
  // Non-canonical formatting: any re-serialization would change these bytes.
  const formatted = JSON.stringify(
      { name: "profile-test", dsh: { profile: { bundles: ["other-bundle"] } } }, null, 4) + "\n";
  fs.writeFileSync(file, formatted);
  const before = fs.readFileSync(file, "utf8");
  const ino = fs.statSync(file).ino;
  assert.equal(selectMod.selectBundle("test", { remove: true, env: baseEnv() }), file);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(fs.statSync(file).ino, ino, "a no-op removal must keep the same file");
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith(".tmp")), []);
});

test("select-bundle rejects a non-array bundles field without overwriting it", { skip: SKIP_WIN }, () => {
  const file = manifestPath("test");
  const broken = JSON.stringify(
      { name: "profile-test", dsh: { profile: { bundles: "@moving-hawk/dsh-annotate" } } }, null, 2) + "\n";
  fs.writeFileSync(file, broken);
  const ino = fs.statSync(file).ino;
  assert.throws(
      () => selectMod.selectBundle("test", { env: baseEnv() }),
      /dsh\.profile\.bundles must be an array/);
  assert.throws(
      () => selectMod.selectBundle("test", { remove: true, env: baseEnv() }),
      /dsh\.profile\.bundles must be an array/);
  assert.equal(fs.readFileSync(file, "utf8"), broken);
  assert.equal(fs.statSync(file).ino, ino);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith(".tmp")), []);
});

test("select-bundle leaves the manifest untouched when the bundle is already selected", { skip: SKIP_WIN }, () => {
  const file = manifestPath("test");
  const formatted = JSON.stringify(
      { name: "profile-test", dsh: { profile: { bundles: ["other-bundle", "@moving-hawk/dsh-annotate"] } } },
      null, 4) + "\n";
  fs.writeFileSync(file, formatted);
  const ino = fs.statSync(file).ino;
  assert.equal(selectMod.selectBundle("test", { env: baseEnv() }), file);
  assert.equal(fs.readFileSync(file, "utf8"), formatted);
  assert.equal(fs.statSync(file).ino, ino, "an already-selected bundle must keep the same file");
  assert.deepEqual(readBundles("test"), ["other-bundle", "@moving-hawk/dsh-annotate"]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith(".tmp")), []);
});

test("select-bundle replaces the manifest atomically and keeps its mode", { skip: SKIP_WIN }, () => {
  writeManifest("test", []);
  const file = manifestPath("test");
  fs.chmodSync(file, 0o600);
  const ino = fs.statSync(file).ino;
  assert.equal(selectMod.selectBundle("test", { env: baseEnv() }), file);
  assert.deepEqual(readBundles("test"), ["@moving-hawk/dsh-annotate"]);
  assert.notEqual(fs.statSync(file).ino, ino, "the manifest is replaced, not rewritten in place");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith(".tmp")), []);
});

test("npm run install:plugin / uninstall:plugin are wired", { skip: SKIP_WIN }, () => {
  let r = run("npm", ["run", "install:plugin", "--", "--help"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage: node scripts\/install\.mjs/);
  r = run("npm", ["run", "uninstall:plugin", "--", "--help"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage: node scripts\/uninstall\.mjs/);
  r = run("npm", ["run", "install:plugin", "--", "--profile", "test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "add", LINK]);
  r = run("npm", ["run", "uninstall:plugin", "--", "--profile", "test"], baseEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastArgv(), ["plugin", "--profile", "test", "remove", "@moving-hawk/dsh-annotate"],
      r.stdout + r.stderr);
  assert.deepEqual(readBundles("test"), []);
});

test("package.json keeps lifecycle names free and version untouched", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.scripts["install:plugin"], "node scripts/install.mjs");
  assert.equal(pkg.scripts["uninstall:plugin"], "node scripts/uninstall.mjs");
  assert.ok(!("install" in pkg.scripts), "must not shadow npm lifecycle install");
  assert.ok(!("uninstall" in pkg.scripts), "must not shadow npm lifecycle uninstall");
  assert.match(pkg.version, /^0\.18\.\d+$/, "version is owned by another task");
});

test("Windows argv quoting and shell rejection are unit-tested", () => {
  assert.equal(quoteWindowsArg("C:\\Program Files\\x"), '"C:\\Program Files\\x"');
  assert.throws(() => quoteWindowsArg("100%"), /%VAR%/);
  assert.throws(() => quoteWindowsArg('a"b'), /double quote/);
  assert.equal(
      windowsCommandLine(
          "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd",
          ["plugin", "--profile", "my profile", "add", "link:D:\\My Projects\\dsh-annotate"]),
      '"C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd" "plugin" "--profile" ' +
          '"my profile" "add" "link:D:\\My Projects\\dsh-annotate"');
  assert.deepEqual(
      spawnCommand("/x/dsh.cmd", ["plugin", "add", "link:/a b"], "win32"),
      { file: '"/x/dsh.cmd" "plugin" "add" "link:/a b"', args: [], shell: true });
  assert.deepEqual(
      spawnCommand("C:\\npm\\dsh.exe", ["plugin"], "win32"),
      { file: "C:\\npm\\dsh.exe", args: ["plugin"], shell: false });
  assert.deepEqual(
      spawnCommand("/usr/bin/dsh", ["plugin", "link:/a b"], "linux"),
      { file: "/usr/bin/dsh", args: ["plugin", "link:/a b"], shell: false });
  assert.deepEqual(
      spawnCommand("/x/dsh/bin.js", ["plugin"], "win32"),
      { file: process.execPath, args: ["/x/dsh/bin.js", "plugin"], shell: false });
  const win = findDsh({ PATH: `"${BIN_WIN}"` }, "win32");
  assert.equal(win, path.join(BIN_WIN, "dsh.cmd"), "prefers .cmd over bare dsh on Windows");
  assert.equal(resolveExecutable(path.join(BIN, "dsh"), baseEnv()), path.join(BIN, "dsh"));
  assert.throws(() => findDsh({ DSH_BIN: path.join(TMP, "missing") }), /DSH_BIN is set/);
  assert.equal(commandFailure("dsh", { status: 0 }), "");
  assert.match(commandFailure("dsh", { status: 7 }), /status 7/);
  assert.equal(parseArgs([], { DSH_PROFILE: "dev" }).profile, "dev");
  assert.equal(parseArgs(["--profile=p1"], {}).profile, "p1");
  assert.equal(parseArgs([], {}).profile, "web");
  assert.throws(() => parseArgs(["--profile="], {}), /requires a profile name/);
  assert.throws(() => parseArgs(["bad"], {}), /unknown argument/);
  assert.equal(parseUninstallArgs([], { DSH_PROFILE: "dev" }).profile, "dev");
  assert.equal(parseUninstallArgs(["--profile=p1"], {}).profile, "p1");
});

test("no DSH profile appeared under the fake HOME (real home untouched)", () => {
  assert.ok(
      !fs.existsSync(path.join(HOME_FAKE, ".dsh")),
      "installer must only write DSH_HOME, never ~/.dsh");
});
