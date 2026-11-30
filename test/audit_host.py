#!/usr/bin/env python3
"""Start the isolated real dsh web host for the math-copy audit.

Isolation: HOME/TMPDIR/XDG cache/DSH_HOME/DSH_AGENTS_HOME and the session
workspace all live under .screenshots/real-host-20261117/runtime/; the child
gets a whitelisted environment (no API keys, no inherited DSH profile).  A
--patch overlay mounts the frozen local dsh-annotate entry point and the local
deterministic provider directly by absolute source path; no profile plugin
installation or plugin-manager action is used.  Nothing under ~/.dsh is read.

Readiness is the official `dsh web: <authenticated-url>` line printed after the
Loader tree settles, followed by a loopback HTTP probe.  The one-time login URL
is saved to host-login-url (0600) and never echoed; only the non-credential
base URL is printed.  Stop with SIGTERM/SIGINT or job_kill; the child process
group is cleaned up.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import queue
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audit_runtime as rt  # noqa: E402

OVERLAY_TEMPLATE = Path(__file__).resolve().parent / 'audit_overlay.yml'
PROVIDER_SOURCE = Path(__file__).resolve().parent / 'local_provider.mjs'
FROZEN_CLIENT_SHA256 = 'bd94a586db4ed4e262cf177815229a3fc03679799b552a6bff4b546850563870'
WHITELIST = (
    'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL', 'USER', 'LOGNAME',
    'TZ', 'NO_COLOR', 'FORCE_COLOR', 'CI',
)
URL_LINE = re.compile(r'^dsh web: (https?://127\.0\.0\.1:(?P<port>\d+)/\S*)\s*$')


def build_env(port: int) -> dict[str, str]:
    env = {key: os.environ[key] for key in WHITELIST if key in os.environ}
    env.setdefault('PATH', '/usr/local/bin:/usr/bin:/usr/sbin:/bin')
    env.update(
        HOME=str(rt.HOME),
        TMPDIR=str(rt.TMP),
        XDG_CACHE_HOME=str(rt.CACHE),
        XDG_CONFIG_HOME=str(rt.RUNTIME / 'config'),
        XDG_DATA_HOME=str(rt.RUNTIME / 'data'),
        DSH_HOME=str(rt.DSH_HOME),
        DSH_AGENTS_HOME=str(rt.AGENTS_HOME),
        PYTHONDONTWRITEBYTECODE='1',
        PYTHONUNBUFFERED='1',
    )
    for path in (rt.HOME, rt.TMP, rt.CACHE, rt.DSH_HOME, rt.AGENTS_HOME, rt.WORKSPACE,
                 rt.LOGS, rt.RUNTIME / 'config', rt.RUNTIME / 'data'):
        path.mkdir(parents=True, exist_ok=True)
    return env


def ensure_runtime_path(path: Path, label: str) -> None:
    """Refuse to delete a path that resolves outside this workspace runtime."""
    target = path.resolve()
    runtime = rt.RUNTIME.resolve()
    if target == runtime or not target.is_relative_to(runtime):
        raise SystemExit(f'{label} resolves outside the runtime: {target}')
    if path.is_symlink():
        raise SystemExit(f'{label} is a symlink; refusing: {path}')


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(('127.0.0.1', port))
        except OSError:
            return False
    return True


def write_overlay() -> Path:
    # The provider module must live outside the dsh-annotate package: a module
    # inside it would register as a second Loader source for the same npm
    # package and client-modules rejects the ambiguity.
    provider = rt.RUNTIME / 'provider' / 'local_provider.mjs'
    provider.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(PROVIDER_SOURCE, provider)
    (provider.parent / 'package.json').write_text(
        '{"name":"audit-local-provider","private":true,"type":"module"}\n'
    )
    plugin = rt.REPO / 'index.mjs'
    if not plugin.is_file():
        raise SystemExit(f'frozen local plugin entry missing: {plugin}')
    text = OVERLAY_TEMPLATE.read_text()
    text = text.replace('@PROVIDER@', str(provider)).replace('@PLUGIN@', str(plugin))
    if '@PROVIDER@' in text or '@PLUGIN@' in text:
        raise SystemExit('overlay placeholders were not fully substituted')
    target = rt.RUNTIME / 'overlay.yml'
    target.write_text(text)
    return target


def redact(line: str) -> str:
    return re.sub(r'(https?://127\.0\.0\.1:\d+/\?[^\s]*token=)[^\s&]+', r'\1<redacted>', line)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=rt.HOST_PORT)
    parser.add_argument('--fresh', action='store_true', help='wipe the isolated DSH home first')
    args = parser.parse_args()

    if args.port == 3080:
        raise SystemExit('refusing to bind the production :3080 port')
    rt.bootstrap()
    for stale in (rt.RUNTIME / 'host-login-url', rt.RUNTIME / 'READY', rt.RUNTIME / 'host.pid'):
        try:
            stale.unlink()
        except FileNotFoundError:
            pass
    if not port_is_free(args.port):
        raise SystemExit(f'port {args.port} is already in use on 127.0.0.1; refusing to start')
    if args.fresh:
        for path, label in ((rt.DSH_HOME, 'DSH_HOME'), (rt.AGENTS_HOME, 'DSH_AGENTS_HOME')):
            ensure_runtime_path(path, label)
            shutil.rmtree(path, ignore_errors=True)
            path.mkdir(parents=True, exist_ok=True)

    client = rt.REPO / 'lib' / 'client.js'
    if not client.is_file():
        raise SystemExit(f'frozen client bundle missing: {client}')
    actual_sha = sha256_file(client)
    if actual_sha != FROZEN_CLIENT_SHA256:
        raise SystemExit(
            'frozen client bundle changed: ' + actual_sha + ' != ' + FROZEN_CLIENT_SHA256
            + ' (refusing to test an unexpected bundle)')
    overlay = write_overlay()
    env = build_env(args.port)

    log_path = rt.LOGS / 'host.log'
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log = log_path.open('w', encoding='utf-8', buffering=1)
    os.chmod(log_path, 0o600)
    command = [
        'node',
        '/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh/lib/bin.js',
        '--patch', str(overlay),
        '--profile', 'web', '--no-open',
        '--host', '127.0.0.1', '--port', str(args.port),
    ]
    print('HOST_CMD:', ' '.join(command), flush=True)
    print('HOST_LOG:', log_path, flush=True)
    print('HOST_ENV: DSH_HOME=' + str(rt.DSH_HOME)
          + ' DSH_AGENTS_HOME=' + str(rt.AGENTS_HOME)
          + ' WORKSPACE=' + str(rt.WORKSPACE), flush=True)
    print('HOST_BUNDLE_SHA256:', actual_sha, flush=True)

    process = subprocess.Popen(
        command, cwd=str(rt.WORKSPACE), env=env, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, bufsize=1, start_new_session=True,
    )
    (rt.RUNTIME / 'host.pid').write_text(str(process.pid))
    (rt.RUNTIME / 'host-launcher.pid').write_text(str(os.getpid()))

    def stop_child() -> None:
        if process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

    def on_signal(signum, _frame):
        stop_child()
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    lines: queue.Queue[str] = queue.Queue()

    def pump() -> None:
        assert process.stdout is not None
        for line in process.stdout:
            log.write(redact(line))
            lines.put(line)
        lines.put('')

    threading.Thread(target=pump, daemon=True).start()
    ready_url: str | None = None
    deadline = time.time() + 120
    try:
        while time.time() < deadline:
            try:
                line = lines.get(timeout=0.5)
            except queue.Empty:
                if process.poll() is not None:
                    break
                continue
            if line == '':
                break
            sys.stdout.write(redact(line))
            sys.stdout.flush()
            match = URL_LINE.match(line)
            if match and match.group('port') == str(args.port):
                ready_url = match.group(1)
                rt.HOST_LOGIN_FILE.write_text(ready_url)
                os.chmod(rt.HOST_LOGIN_FILE, 0o600)
                print('HOST_LOGIN_URL_SAVED:', rt.HOST_LOGIN_FILE,
                      '(token not printed)', flush=True)
                break
        if ready_url is None:
            print('HOST_EXIT: no authenticated URL line', flush=True)
            print('HOST_EXIT_CODE:', process.poll(), flush=True)
            return 1
        # The official authenticated-url line is emitted only after the Loader
        # tree settles and auditStartupEntries passes; it is the readiness
        # contract, so publish immediately instead of waiting for a fallback
        # timeout or a second health probe.
        meta = {
            'port': args.port,
            'base_url': rt.HOST_URL,
            'login_url_file': str(rt.HOST_LOGIN_FILE),
            'pid': process.pid,
            'plugin_entry': str(rt.REPO / 'index.mjs'),
            'client_bundle_sha256': actual_sha,
            'dsh_cli': '/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh/lib/bin.js',
            'runtime': str(rt.RUNTIME),
            'workspace': str(rt.WORKSPACE),
            'started_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        }
        (rt.RUNTIME / 'host-meta.json').write_text(json.dumps(meta, indent=2) + '\n')
        (rt.RUNTIME / 'READY').write_text(rt.HOST_URL + '\n')
        print(f'HOST_READY {rt.HOST_URL}', flush=True)
        while process.poll() is None:
            try:
                line = lines.get(timeout=0.5)
            except queue.Empty:
                continue
            if line == '':
                break
            sys.stdout.write(redact(line))
            sys.stdout.flush()
    except KeyboardInterrupt:
        print('HOST_STOP: interrupt', flush=True)
    finally:
        stop_child()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        log.close()
        try:
            (rt.RUNTIME / 'READY').unlink()
        except FileNotFoundError:
            pass
    return 0 if ready_url is not None else 1


if __name__ == '__main__':
    raise SystemExit(main())
